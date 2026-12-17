import { requireUser } from "./auth.js";
import { lockWorkRecord, transaction } from "./db.js";
import { cleanText, escapeLike, HttpError, positiveId, requireRow } from "./http.js";

const facts = `
  w.id, w.title, w.release_year, w.synopsis, ws.synopsis_origin, ws.source_url,
  ws.source_rating::float8, ws.source_rating_count, ws.collected_on::text,
  s.average_rating, s.rating_count, s.star_counts,
  (SELECT string_agg(p.name, ' / ' ORDER BY p.id)
   FROM work_credits wc JOIN people p ON p.id = wc.person_id
   WHERE wc.work_id = w.id AND wc.role = 'director') AS director,
  ARRAY(
    SELECT jsonb_build_object('person_id', p.id, 'name', p.name, 'role', wc.role)
    FROM work_credits wc JOIN people p ON p.id = wc.person_id
    WHERE wc.work_id = w.id ORDER BY wc.role DESC, p.id
  ) AS credits,
  ARRAY(
    SELECT t.name FROM work_tags wt JOIN tags t ON t.id = wt.tag_id
    WHERE wt.work_id = w.id ORDER BY t.name
  ) AS tags`;

const catalog = `FROM works w LEFT JOIN work_sources ws ON ws.work_id = w.id
                 JOIN work_rating_stats s ON s.work_id = w.id`;
const catalogFilter = `WHERE ($1 = '' OR w.title ILIKE '%' || $1 || '%')
                         AND ($2::integer IS NULL OR EXISTS (
                           SELECT 1 FROM work_tags wt WHERE wt.work_id = w.id AND wt.tag_id = $2
                         ))`;
const worksPageSize = 24;

function stars(body) {
  const value = body?.stars;
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw new HttpError(400, "评分须为 1–5 星整数");
  }
  return value;
}

export function saveWorkStatus(db, userId, workId, status) {
  return db.query(
    `INSERT INTO work_statuses (user_id, work_id, status) VALUES ($1, $2, $3)
     ON CONFLICT (user_id, work_id) DO UPDATE SET status = EXCLUDED.status`,
    [userId, workId, status],
  );
}

export function configureWorks(router, pool) {
  router.get("/tags", async (_req, res) => {
    const result = await pool.query("SELECT id, name FROM tags ORDER BY name");
    res.json(result.rows);
  });

  router.get("/works", async (req, res) => {
    const query = escapeLike(cleanText(req.query.q ?? "", "关键词", 100, 0));
    const tag = req.query.tag === undefined ? null : positiveId(req.query.tag);
    if (req.query.page !== undefined) {
      const requestedPage = positiveId(req.query.page);
      const {
        rows: [result],
      } = await pool.query(
        `WITH matches AS (
           SELECT w.id, w.title FROM works w ${catalogFilter}
         ), counts AS (
           SELECT count(*)::int AS total FROM matches
         ), bounds AS (
           SELECT total, (total + $3::int - 1) / $3 AS total_pages FROM counts
         ), pagination AS (
           SELECT total, total_pages, LEAST($4::int, GREATEST(total_pages, 1)) AS page
           FROM bounds
         ), page_ids AS (
           SELECT id FROM matches ORDER BY title, id
           LIMIT $3 OFFSET ((SELECT page FROM pagination) - 1) * $3
         )
         SELECT pagination.total, pagination.page, pagination.total_pages AS "totalPages",
                $3::int AS "pageSize", (
           SELECT COALESCE(json_agg(item ORDER BY item.title, item.id), '[]'::json)
           FROM (SELECT ${facts} ${catalog} JOIN page_ids ON page_ids.id = w.id) item
         ) AS items
         FROM pagination`,
        [query, tag, worksPageSize, requestedPage],
      );
      res.json(result);
      return;
    }
    const result = await pool.query(
      `SELECT ${facts} ${catalog} ${catalogFilter} ORDER BY w.title, w.id`,
      [query, tag],
    );
    res.json(result.rows);
  });

  router.get("/ranking", async (_req, res) => {
    const result = await pool.query(
      `SELECT ${facts} ${catalog}
       WHERE s.rating_count > 0
       ORDER BY s.exact_average_rating DESC, s.rating_count DESC, w.id`,
    );
    res.json(result.rows);
  });

  router.get("/people/:id", async (req, res) => {
    const person = await requireRow(
      pool.query(
        `SELECT p.id, p.name, ARRAY(
           SELECT jsonb_build_object('id', w.id, 'title', w.title,
             'release_year', w.release_year, 'roles', array_agg(wc.role ORDER BY wc.role))
           FROM work_credits wc JOIN works w ON w.id = wc.work_id
           WHERE wc.person_id = p.id
           GROUP BY w.id
           ORDER BY w.release_year DESC NULLS LAST, w.title, w.id
         ) AS works
         FROM people p WHERE p.id = $1`,
        [positiveId(req.params.id)],
      ),
      "人物不存在",
    );
    res.json(person);
  });

  router.get("/works/:id", async (req, res) => {
    const params = [positiveId(req.params.id), req.user?.id ?? null];
    const work = await requireRow(
      pool.query(
        `SELECT ${facts},
         (SELECT status FROM work_statuses WHERE work_id = w.id AND user_id = $2) AS my_status,
         (SELECT stars::integer FROM ratings WHERE work_id = w.id AND user_id = $2) AS my_stars,
         (SELECT watch_log_id FROM ratings WHERE work_id = w.id AND user_id = $2) AS my_rating_watch_log_id
       ${catalog} WHERE w.id = $1`,
        params,
      ),
      "作品不存在",
    );
    const [reviews, quotes] = await Promise.all([
      pool.query(
        `SELECT r.id, r.user_id, u.nickname, r.body, r.created_at, r.watch_log_id,
           CASE WHEN r.watch_log_id IS NULL THEN rt.stars ELSE wl.stars END AS stars,
           (SELECT count(*)::int FROM review_likes l WHERE l.review_id = r.id) AS like_count,
           EXISTS (SELECT 1 FROM review_likes l WHERE l.review_id = r.id AND l.user_id = $2) AS liked
         FROM reviews r JOIN users u ON u.id = r.user_id
         LEFT JOIN watch_logs wl ON wl.id = r.watch_log_id
         LEFT JOIN ratings rt ON r.watch_log_id IS NULL AND rt.user_id=r.user_id AND rt.work_id=r.work_id
         WHERE r.work_id = $1
         ORDER BY r.created_at DESC, r.id DESC`,
        params,
      ),
      pool.query(
        `SELECT q.id, q.body, q.stars, q.source_kind, q.source_url, q.created_at,
           (SELECT count(*)::int FROM imported_quote_likes l WHERE l.quote_id = q.id) AS like_count,
           EXISTS (SELECT 1 FROM imported_quote_likes l WHERE l.quote_id = q.id AND l.user_id = $2) AS liked
         FROM imported_quotes q WHERE q.work_id = $1
         ORDER BY q.created_at DESC, q.id DESC`,
        params,
      ),
    ]);
    res.json({ ...work, reviews: reviews.rows, imported_quotes: quotes.rows });
  });

  router.put("/works/:id/status", requireUser, async (req, res) => {
    const status = req.body?.status;
    if (!["want", "watching", "watched"].includes(status))
      throw new HttpError(400, "作品状态无效");
    await saveWorkStatus(pool, req.user.id, positiveId(req.params.id), status);
    res.sendStatus(204);
  });

  router.delete("/works/:id/status", requireUser, async (req, res) => {
    const key = [req.user.id, positiveId(req.params.id)];
    await transaction(pool, async (db) => {
      await lockWorkRecord(db, ...key);
      await db.query(
        "DELETE FROM watch_logs WHERE user_id = $1 AND work_id = $2",
        key,
      );
      await db.query(
        "DELETE FROM ratings WHERE user_id = $1 AND work_id = $2",
        key,
      );
      await db.query(
        "DELETE FROM reviews WHERE user_id = $1 AND work_id = $2",
        key,
      );
      await db.query(
        "DELETE FROM work_statuses WHERE user_id = $1 AND work_id = $2",
        key,
      );
    });
    res.sendStatus(204);
  });

  router.post("/works/:id/rating", requireUser, async (req, res) => {
    await pool.query(
      "INSERT INTO ratings (user_id, work_id, stars) VALUES ($1, $2, $3)",
      [req.user.id, positiveId(req.params.id), stars(req.body)],
    );
    res.status(201).json({ stars: req.body.stars });
  });

  router.patch("/works/:id/rating", requireUser, async (req, res) => {
    const value = stars(req.body);
    await requireRow(
      pool.query(
        `UPDATE ratings SET stars = $3, watch_log_id = NULL, updated_at = now()
       WHERE user_id = $1 AND work_id = $2 RETURNING work_id`,
        [req.user.id, positiveId(req.params.id), value],
      ),
      "尚未评分",
    );
    res.json({ stars: value });
  });

  router.delete("/works/:id/rating", requireUser, async (req, res) => {
    await requireRow(
      pool.query(
        "DELETE FROM ratings WHERE user_id = $1 AND work_id = $2 RETURNING work_id",
        [req.user.id, positiveId(req.params.id)],
      ),
      "尚未评分",
    );
    res.sendStatus(204);
  });

  router.post("/works/:id/reviews", requireUser, async (req, res) => {
    const review = await requireRow(
      pool.query(
        "INSERT INTO reviews (user_id, work_id, body) VALUES ($1, $2, $3) RETURNING id, body",
        [
          req.user.id,
          positiveId(req.params.id),
          cleanText(req.body?.body, "短评", 500),
        ],
      ),
    );
    res.status(201).json(review);
  });

  router.patch("/reviews/:id", requireUser, async (req, res) => {
    const review = await requireRow(
      pool.query(
        `UPDATE reviews SET body = $3, updated_at = now()
       WHERE id = $1 AND user_id = $2 RETURNING id, body`,
        [
          positiveId(req.params.id),
          req.user.id,
          cleanText(req.body?.body, "短评", 500),
        ],
      ),
    );
    res.json(review);
  });

  router.delete("/reviews/:id", requireUser, async (req, res) => {
    await requireRow(
      pool.query(
        "DELETE FROM reviews WHERE id = $1 AND user_id = $2 RETURNING id",
        [positiveId(req.params.id), req.user.id],
      ),
    );
    res.sendStatus(204);
  });
}
