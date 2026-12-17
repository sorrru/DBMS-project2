import { catalogCreditAliases, catalogCredits } from "./catalog-credits.js";
import { creditName } from "./catalog-clean.js";
import { transaction } from "./db.js";

export async function importMovies(pool, movies, creditSnapshot = {}) {
  await transaction(pool, (db) => importCatalog(db, movies, creditSnapshot));
}

export async function importCatalog(db, movies, creditSnapshot = {}) {
  const aliases = catalogCreditAliases(movies);
  // Serialize imports so simultaneous first imports cannot create two works for one source.
  await db.query("LOCK TABLE work_sources IN SHARE ROW EXCLUSIVE MODE");
  for (const movie of movies) {
    const {
      rows: [source],
    } = await db.query(
      "SELECT work_id FROM work_sources WHERE source_url = $1",
      [movie.sourceUrl],
    );
    const facts = [movie.title, movie.releaseYear, movie.synopsis];
    const result = source
      ? await db.query(
          "UPDATE works SET title = $1, release_year = $2, synopsis = $3 WHERE id = $4 RETURNING id",
          [...facts, source.work_id],
        )
      : await db.query(
          "INSERT INTO works (title, release_year, synopsis) VALUES ($1, $2, $3) RETURNING id",
          facts,
        );
    const { id: workId } = result.rows[0];
    await db.query(
      `INSERT INTO work_sources
           (work_id, source_url, synopsis_origin, source_rating, source_rating_count, collected_on)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (work_id) DO UPDATE SET
           synopsis_origin = EXCLUDED.synopsis_origin, source_rating = EXCLUDED.source_rating,
           source_rating_count = EXCLUDED.source_rating_count, collected_on = EXCLUDED.collected_on`,
      [
        workId,
        movie.sourceUrl,
        movie.synopsisOrigin,
        movie.sourceRating,
        movie.sourceRatingCount,
        movie.collectedOn,
      ],
    );

    const { credits, replaced } = catalogCredits(
      movie,
      creditSnapshot,
      aliases,
    );
    // Reconcile only legacy name keys whose cleaned identity and role are in this import.
    const incoming = [...credits];
    const legacy = await db.query(
      `SELECT p.person_key, p.name, wc.role FROM people p
         JOIN work_credits wc ON wc.person_id = p.id
         WHERE wc.work_id = $1 AND p.person_key = 'credit:' || p.name
           AND p.name LIKE '%...'`,
      [workId],
    );
    for (const old of legacy.rows) {
      if (
        incoming.some(
          (c) => c.role === old.role && c.name === creditName(old.name),
        )
      )
        replaced.push({ personKey: old.person_key, role: old.role });
    }
    // Replace old name-based links when the catalog provides a shared identity.
    for (const credit of replaced) {
      await db.query(
        `DELETE FROM work_credits wc USING people p
           WHERE wc.work_id = $1 AND wc.person_id = p.id
             AND p.person_key = $2 AND wc.role = $3`,
        [workId, credit.personKey, credit.role],
      );
    }
    for (const credit of incoming) {
      const {
        rows: [person],
      } = await db.query(
        `INSERT INTO people (person_key, name) VALUES ($1, $2)
           ON CONFLICT (person_key) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [credit.personKey, credit.name],
      );
      await db.query(
        `INSERT INTO work_credits (work_id, person_id, role) VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
        [workId, person.id, credit.role],
      );
    }

    await db.query("DELETE FROM work_tags WHERE work_id = $1", [workId]);
    for (const tag of movie.tags) {
      await db.query(
        "INSERT INTO tags (name) VALUES ($1) ON CONFLICT DO NOTHING",
        [tag],
      );
      await db.query(
        "INSERT INTO work_tags (work_id, tag_id) SELECT $1, id FROM tags WHERE name = $2",
        [workId, tag],
      );
    }

    for (const quote of movie.reviews) {
      await db.query(
        `INSERT INTO imported_quotes (work_id, source_key, source_url, source_kind, body, stars)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (source_key) DO UPDATE SET body = EXCLUDED.body,
             stars = COALESCE(EXCLUDED.stars, imported_quotes.stars),
             source_url = EXCLUDED.source_url, updated_at = now()
           WHERE imported_quotes.body IS DISTINCT FROM EXCLUDED.body
              OR (EXCLUDED.stars IS NOT NULL AND imported_quotes.stars IS DISTINCT FROM EXCLUDED.stars)
              OR imported_quotes.source_url IS DISTINCT FROM EXCLUDED.source_url`,
        [
          workId,
          quote.sourceKey,
          quote.sourceUrl,
          quote.kind,
          quote.body,
          quote.stars ?? null,
        ],
      );
    }
  }
}
