import { requireUser } from "./auth.js";
import { lockWorkRecord, transaction } from "./db.js";
import { cleanText, HttpError, positiveId, requireRow } from "./http.js";
import { saveWorkStatus } from "./works.js";

function watchEntry(body) {
  const watchedOn = body?.watched_on;
  const isRewatch = body?.is_rewatch === undefined ? false : body.is_rewatch;
  const date =
    typeof watchedOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(watchedOn)
      ? new Date(`${watchedOn}T00:00:00.000Z`)
      : null;
  if (
    !date ||
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== watchedOn ||
    watchedOn.startsWith("0000-") ||
    typeof isRewatch !== "boolean"
  ) {
    throw new HttpError(400, "观影日期或重看标记无效");
  }

  const stars = body.stars;
  if (stars != null && (!Number.isInteger(stars) || stars < 1 || stars > 5)) {
    throw new HttpError(400, "评分须为 1–5 星整数");
  }
  const review =
    body.review == null
      ? body.review
      : cleanText(body.review, "短评", 500, 0) || null;
  return { watchedOn, isRewatch, stars, review };
}

const fields = "id, work_id, user_id, watched_on::text, is_rewatch, stars";

async function lockWatchRecord(db, key) {
  const entry = await requireRow(
    db.query(
      "SELECT work_id FROM watch_logs WHERE id = $1 AND user_id = $2",
      key,
    ),
    "观影记录不存在",
  );
  await lockWorkRecord(db, key[1], entry.work_id);
}

async function saveRating(db, entry) {
  const params = [entry.user_id, entry.work_id, entry.id];
  if (entry.stars === null) {
    await db.query(
      "DELETE FROM ratings WHERE user_id = $1 AND work_id = $2 AND watch_log_id = $3",
      params,
    );
    return;
  }
  await db.query(
    `INSERT INTO ratings (user_id, work_id, watch_log_id, stars)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, work_id) DO UPDATE SET
       stars = EXCLUDED.stars, watch_log_id = EXCLUDED.watch_log_id, updated_at = now()`,
    [...params, entry.stars],
  );
}

async function saveReview(db, entry, review) {
  if (review === undefined) {
    const {
      rows: [existing],
    } = await db.query("SELECT id, body FROM reviews WHERE watch_log_id = $1", [
      entry.id,
    ]);
    return existing ?? null;
  }
  if (review === null) {
    await db.query("DELETE FROM reviews WHERE watch_log_id = $1", [entry.id]);
    return null;
  }
  return requireRow(
    db.query(
      `INSERT INTO reviews (watch_log_id, user_id, work_id, body) VALUES ($1, $2, $3, $4)
     ON CONFLICT (watch_log_id) DO UPDATE SET
       body = EXCLUDED.body,
       updated_at = CASE WHEN reviews.body = EXCLUDED.body THEN reviews.updated_at ELSE now() END
     RETURNING id, body`,
      [entry.id, entry.user_id, entry.work_id, review],
    ),
  );
}

export function configureWatchLogs(router, pool) {
  router.post("/works/:id/watch-logs", requireUser, async (req, res) => {
    const data = watchEntry(req.body);
    const workId = positiveId(req.params.id);
    const result = await transaction(pool, async (db) => {
      await lockWorkRecord(db, req.user.id, workId);
      const entry = await requireRow(
        db.query(
          `INSERT INTO watch_logs (user_id, work_id, watched_on, is_rewatch, stars)
         VALUES ($1, $2, $3, $4, $5) RETURNING ${fields}`,
          [
            req.user.id,
            workId,
            data.watchedOn,
            data.isRewatch,
            data.stars ?? null,
          ],
        ),
      );
      await saveWorkStatus(db, entry.user_id, entry.work_id, "watched");
      if (entry.stars !== null) await saveRating(db, entry);
      const review =
        data.review == null ? null : await saveReview(db, entry, data.review);
      return { ...entry, review };
    });
    res.status(201).json(result);
  });

  router.patch("/watch-logs/:id", requireUser, async (req, res) => {
    const data = watchEntry(req.body);
    const key = [positiveId(req.params.id), req.user.id];
    const result = await transaction(pool, async (db) => {
      await lockWatchRecord(db, key);
      const previous = await requireRow(
        db.query(
          "SELECT stars FROM watch_logs WHERE id = $1 AND user_id = $2 FOR UPDATE",
          key,
        ),
        "观影记录不存在",
      );
      const stars = data.stars === undefined ? previous.stars : data.stars;
      const entry = await requireRow(
        db.query(
          `UPDATE watch_logs SET watched_on = $3, is_rewatch = $4, stars = $5
         WHERE id = $1 AND user_id = $2 RETURNING ${fields}`,
          [...key, data.watchedOn, data.isRewatch, stars],
        ),
      );
      if (stars !== previous.stars) await saveRating(db, entry);
      return { ...entry, review: await saveReview(db, entry, data.review) };
    });
    res.json(result);
  });

  router.delete("/watch-logs/:id", requireUser, async (req, res) => {
    const key = [positiveId(req.params.id), req.user.id];
    await transaction(pool, async (db) => {
      await lockWatchRecord(db, key);
      await requireRow(
        db.query(
          "DELETE FROM watch_logs WHERE id = $1 AND user_id = $2 RETURNING id",
          key,
        ),
        "观影记录不存在",
      );
    });
    res.sendStatus(204);
  });
}
