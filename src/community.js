import { requireUser } from "./auth.js";
import { cleanText, HttpError, positiveId, requireRow } from "./http.js";

function groupWorkRecords(records) {
  const works = new Map();
  function entry(row) {
    if (!works.has(row.work_id)) {
      works.set(row.work_id, {
        work_id: row.work_id,
        title: row.title,
        status: null,
        rating: null,
        reviews: [],
        watch_logs: [],
      });
    }
    return works.get(row.work_id);
  }
  for (const row of records.statuses) entry(row).status = row.status;
  for (const row of records.ratings) entry(row).rating = row;
  for (const row of records.reviews) entry(row).reviews.push(row);
  for (const row of records.watch_logs) entry(row).watch_logs.push(row);
  return Array.from(works.values()).sort(
    (a, b) =>
      (b.watch_logs[0]?.watched_on ?? "").localeCompare(
        a.watch_logs[0]?.watched_on ?? "",
      ) ||
      a.title.localeCompare(b.title, "zh-CN") ||
      a.work_id - b.work_id,
  );
}

export function configureCommunity(router, pool) {
  router.get("/users", async (req, res) => {
    if (req.query.id === undefined) {
      const user = req.user;
      res.json(
        user
          ? [{ id: user.id, username: user.username, nickname: user.nickname }]
          : [],
      );
      return;
    }
    const id = positiveId(req.query.id);
    const { rows } = await pool.query(
      "SELECT id, username, nickname FROM users WHERE id = $1",
      [id],
    );
    res.json(rows);
  });

  router.get("/me", requireUser, async (req, res) => {
    const {
      rows: [records],
    } = await pool.query(
      `SELECT
        ARRAY(SELECT to_jsonb(s) FROM (
          SELECT w.id AS work_id, w.title, ws.status FROM work_statuses ws
          JOIN works w ON w.id = ws.work_id WHERE ws.user_id = $1 ORDER BY w.title
        ) s) AS statuses,
        ARRAY(SELECT to_jsonb(t) FROM (
          SELECT w.id AS work_id, w.title, r.stars::integer, r.watch_log_id FROM ratings r
          JOIN works w ON w.id = r.work_id WHERE r.user_id = $1 ORDER BY w.title
        ) t) AS ratings,
        ARRAY(SELECT to_jsonb(t) FROM (
          SELECT r.id, w.id AS work_id, w.title, r.body, r.watch_log_id FROM reviews r
          JOIN works w ON w.id = r.work_id WHERE r.user_id = $1 ORDER BY r.created_at DESC, r.id DESC
        ) t) AS reviews,
        ARRAY(SELECT to_jsonb(c) FROM collections c WHERE owner_id = $1
          ORDER BY created_at DESC, id DESC) AS collections,
        ARRAY(SELECT to_jsonb(t) FROM (
          SELECT wl.id, wl.work_id, w.title, wl.watched_on::text, wl.is_rewatch, wl.stars,
                 CASE WHEN r.id IS NOT NULL THEN jsonb_build_object('id', r.id, 'body', r.body) END AS review
          FROM watch_logs wl JOIN works w ON w.id = wl.work_id
          LEFT JOIN reviews r ON r.watch_log_id = wl.id
          WHERE wl.user_id = $1 ORDER BY wl.watched_on DESC, wl.id DESC
        ) t) AS watch_logs`,
      [req.user.id],
    );
    res.json({
      user: req.user,
      ...records,
      work_records: groupWorkRecords(records),
    });
  });

  router.get("/me/collections/:workId", requireUser, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT c.id, c.name, cw.recommendation
       FROM collections c LEFT JOIN collection_works cw
         ON cw.collection_id = c.id AND cw.work_id = $2
       WHERE c.owner_id = $1 ORDER BY c.id DESC`,
      [req.user.id, positiveId(req.params.workId)],
    );
    res.json(rows);
  });

  router.get("/collections", async (_req, res) => {
    const { rows } = await pool.query(
      `SELECT c.*, u.nickname FROM collections c JOIN users u ON c.owner_id = u.id
       ORDER BY c.created_at DESC, c.id DESC`,
    );
    res.json(rows);
  });

  router.get("/collections/:id", async (req, res) => {
    const collection = await requireRow(
      pool.query(
        `SELECT c.*, u.nickname,
        ARRAY(SELECT to_jsonb(t) FROM (
          SELECT w.id AS work_id, w.title, cw.recommendation, cw.added_at
          FROM collection_works cw JOIN works w ON w.id = cw.work_id
          WHERE cw.collection_id = c.id ORDER BY cw.added_at DESC, w.id
        ) t) AS works
       FROM collections c JOIN users u ON c.owner_id = u.id WHERE c.id = $1`,
        [positiveId(req.params.id)],
      ),
      "片单不存在",
    );
    res.json(collection);
  });

  router.post("/collections", requireUser, async (req, res) => {
    const name = cleanText(req.body?.name, "片单名称", 100);
    const description = cleanText(req.body?.description ?? "", "简介", 500, 0);
    const collection = await requireRow(
      pool.query(
        `WITH created AS (
           INSERT INTO collections (owner_id, name, description) VALUES ($1, $2, $3) RETURNING *
         ), added AS (
           INSERT INTO collection_works (collection_id, work_id, recommendation)
           SELECT id, $4::integer, $5 FROM created WHERE $4 IS NOT NULL
         ) SELECT * FROM created`,
        [
          req.user.id,
          name,
          description,
          req.body.work_id == null
            ? null
            : positiveId(String(req.body.work_id)),
          cleanText(req.body.recommendation ?? "", "推荐语", 500, 0),
        ],
      ),
    );
    res.status(201).json(collection);
  });

  router.delete("/collections/:id", requireUser, async (req, res) => {
    await requireRow(
      pool.query(
        "DELETE FROM collections WHERE id = $1 AND owner_id = $2 RETURNING id",
        [positiveId(req.params.id), req.user.id],
      ),
      "片单不存在或无操作权限",
    );
    res.sendStatus(204);
  });

  router.put(
    "/collections/:id/works/:workId",
    requireUser,
    async (req, res) => {
      await requireRow(
        pool.query(
          `WITH owned AS (
             SELECT id FROM collections WHERE id = $1 AND owner_id = $2
           ), added AS (
             INSERT INTO collection_works (collection_id, work_id, recommendation)
             SELECT id, $3, $4 FROM owned
             ON CONFLICT (collection_id, work_id) DO NOTHING
           ) SELECT id FROM owned`,
          [
            positiveId(req.params.id),
            req.user.id,
            positiveId(req.params.workId),
            cleanText(req.body?.recommendation ?? "", "推荐语", 500, 0),
          ],
        ),
        "片单不存在或无操作权限",
      );
      res.sendStatus(204);
    },
  );

  router.patch(
    "/collections/:id/works/:workId",
    requireUser,
    async (req, res) => {
      await requireRow(
        pool.query(
          `UPDATE collection_works cw SET recommendation = $4 FROM collections c
       WHERE c.id = cw.collection_id AND c.id = $1 AND c.owner_id = $2
         AND cw.work_id = $3 RETURNING cw.work_id`,
          [
            positiveId(req.params.id),
            req.user.id,
            positiveId(req.params.workId),
            cleanText(req.body?.recommendation, "推荐语", 500, 0),
          ],
        ),
        "条目不存在或无操作权限",
      );
      res.sendStatus(204);
    },
  );

  router.delete(
    "/collections/:id/works/:workId",
    requireUser,
    async (req, res) => {
      await requireRow(
        pool.query(
          `DELETE FROM collection_works cw USING collections c
       WHERE cw.collection_id = c.id AND c.id = $1 AND c.owner_id = $2 AND cw.work_id = $3
       RETURNING cw.work_id`,
          [
            positiveId(req.params.id),
            req.user.id,
            positiveId(req.params.workId),
          ],
        ),
        "片单条目不存在或无操作权限",
      );
      res.sendStatus(204);
    },
  );

  router.post("/reviews/:id/likes", requireUser, async (req, res) => {
    const reviewId = positiveId(req.params.id);
    await pool.query(
      "INSERT INTO review_likes (review_id, user_id) VALUES ($1, $2)",
      [reviewId, req.user.id],
    );
    res.sendStatus(204);
  });

  router.delete("/reviews/:id/likes", requireUser, async (req, res) => {
    await pool.query(
      "DELETE FROM review_likes WHERE review_id = $1 AND user_id = $2",
      [positiveId(req.params.id), req.user.id],
    );
    res.sendStatus(204);
  });

  router.post("/imported-quotes/:id/likes", requireUser, async (req, res) => {
    await pool.query(
      "INSERT INTO imported_quote_likes (quote_id, user_id) VALUES ($1, $2)",
      [positiveId(req.params.id), req.user.id],
    );
    res.sendStatus(204);
  });

  router.delete("/imported-quotes/:id/likes", requireUser, async (req, res) => {
    await pool.query(
      "DELETE FROM imported_quote_likes WHERE quote_id = $1 AND user_id = $2",
      [positiveId(req.params.id), req.user.id],
    );
    res.sendStatus(204);
  });

  router.post("/users/:id/follow", requireUser, async (req, res) => {
    const target = positiveId(req.params.id);
    if (target === req.user.id) throw new HttpError(400, "不能关注自己");
    await pool.query(
      "INSERT INTO follows (follower_id, followed_id) VALUES ($1, $2)",
      [req.user.id, target],
    );
    res.sendStatus(204);
  });

  router.delete("/users/:id/follow", requireUser, async (req, res) => {
    await pool.query(
      "DELETE FROM follows WHERE follower_id = $1 AND followed_id = $2",
      [req.user.id, positiveId(req.params.id)],
    );
    res.sendStatus(204);
  });

  router.get("/me/connections", requireUser, async (req, res) => {
    const {
      rows: [connections],
    } = await pool.query(
      `SELECT
        ARRAY(SELECT to_jsonb(t) FROM (
          SELECT u.id, u.username, u.nickname FROM follows f JOIN users u ON u.id = f.followed_id
          WHERE f.follower_id = $1 ORDER BY u.username
        ) t) AS following,
        ARRAY(SELECT to_jsonb(t) FROM (
          SELECT u.id, u.username, u.nickname FROM follows f JOIN users u ON u.id = f.follower_id
          WHERE f.followed_id = $1 ORDER BY u.username
        ) t) AS followers`,
      [req.user.id],
    );
    res.json(connections);
  });

  router.get("/me/feed", requireUser, async (req, res) => {
    const { rows } = await pool.query(
      `SELECT events.*, w.title, u.nickname
       FROM (
         SELECT 'rating' AS kind, r.work_id, r.user_id, r.stars::integer, NULL::text AS body,
           r.created_at, NULL::integer AS review_id
         FROM follows f JOIN ratings r ON r.user_id = f.followed_id WHERE f.follower_id = $1
         UNION ALL
         SELECT 'review', r.work_id, r.user_id, NULL, r.body, r.created_at, r.id
         FROM follows f JOIN reviews r ON r.user_id = f.followed_id WHERE f.follower_id = $1
       ) events
       JOIN works w ON w.id = events.work_id JOIN users u ON u.id = events.user_id
       ORDER BY events.created_at DESC, events.kind, events.user_id, events.work_id, events.review_id
       LIMIT 100`,
      [req.user.id],
    );
    res.json(rows);
  });
}
