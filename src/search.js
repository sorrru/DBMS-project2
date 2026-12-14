import { cleanText, escapeLike, positiveId } from "./http.js";
import { matchPersonNames } from "./person-name-search.js";

const pageSize = 24;

// The anchored pattern permits one insertion, deletion, or substitution in a full name.
// Building it from alphanumeric text keeps search input literal.
const searchSql = `
  WITH keyword AS (
    SELECT regexp_replace(lower($1), '[^[:alnum:]]', '', 'g') AS compact
  ), search_terms AS (
    SELECT compact, (
      SELECT '^(' || string_agg(
        left(compact, i - 1) || '.?' || substr(compact, i + 1) || '|' ||
        left(compact, i - 1) || '.' || substr(compact, i), '|'
      ) || ')$'
      FROM generate_series(1, char_length(compact) + 1) AS positions(i)
      WHERE char_length(compact) BETWEEN 6 AND 32
    ) AS one_edit
    FROM keyword
  ), names AS (
    SELECT 'person' AS type, p.id, label
    FROM people p CROSS JOIN LATERAL (VALUES
      (p.name),
      (substring(p.name FROM '^([^ ]*[一-龯][^ ]*) [A-Za-z]')),
      (substring(p.name FROM '^[^ ]*[一-龯][^ ]* ([A-Za-z].*)$'))
    ) aliases(label)
    WHERE label IS NOT NULL
    UNION ALL
    SELECT 'collection', id, name FROM collections
    UNION ALL
    SELECT 'work', id, title FROM works
  ), normalized_names AS (
    SELECT type, id, label,
      regexp_replace(lower(label), '[^[:alnum:]]', '', 'g') AS compact
    FROM names
  ), scored_names AS (
    SELECT n.type, n.id, n.compact,
      CASE WHEN lower(n.label) = lower($1) OR (q.compact <> '' AND n.compact = q.compact) THEN 0
           WHEN n.label ILIKE $2 || '%' OR (q.compact <> '' AND starts_with(n.compact, q.compact)) THEN 1
           WHEN n.label ILIKE '%' || $2 || '%' OR (q.compact <> '' AND strpos(n.compact, q.compact) > 0) THEN 2
           WHEN n.compact ~ q.one_edit THEN 5 END AS rank
    FROM normalized_names n CROSS JOIN search_terms q
  ), phonetic_matches AS (
    SELECT 'person' AS type, id, rank FROM jsonb_to_recordset($6::jsonb) AS hit(id int, rank int)
  ), direct_matches AS (
    SELECT type, id, min(rank) AS rank FROM (
      SELECT type, id, rank FROM scored_names WHERE rank IS NOT NULL
      UNION ALL
      SELECT type, id, rank FROM phonetic_matches
    ) hits GROUP BY type, id
  ), person_names_for_collections AS (
    SELECT DISTINCT n.compact
    FROM normalized_names n JOIN direct_matches m ON m.type = n.type AND m.id = n.id
    WHERE n.type = 'person' AND char_length(n.compact) >= 3
      AND (m.rank IN (0, 3, 4, 5) OR EXISTS (SELECT 1 FROM phonetic_matches p WHERE p.id = n.id))
  ), matching_people AS (
    SELECT p.id, p.name, m.rank
    FROM direct_matches m JOIN people p ON p.id = m.id WHERE m.type = 'person'
  ), credit_matches AS (
    SELECT wc.work_id,
      min(6 + p.rank * 3 + CASE wc.role
        WHEN 'director' THEN 0 WHEN 'screenwriter' THEN 1 ELSE 2 END) AS rank,
      jsonb_agg(jsonb_build_object('name', p.name, 'role', wc.role)
        ORDER BY p.rank, wc.role, p.id) AS credits
    FROM matching_people p JOIN work_credits wc ON wc.person_id = p.id
    GROUP BY wc.work_id
  ), matches AS (
    SELECT id, name AS title, rank, 0 AS type_order,
      jsonb_build_object('id', id, 'type', 'person', 'title', name) AS item
    FROM matching_people
    UNION ALL
    SELECT c.id, c.name, COALESCE(m.rank, 5), 2,
      jsonb_build_object('id', c.id, 'type', 'collection', 'title', c.name,
        'description', c.description, 'nickname', u.nickname)
    FROM collections c JOIN users u ON u.id = c.owner_id
    LEFT JOIN direct_matches m ON m.type = 'collection' AND m.id = c.id
    WHERE m.id IS NOT NULL OR EXISTS (
      SELECT 1 FROM person_names_for_collections p
      WHERE strpos(regexp_replace(lower(c.name), '[^[:alnum:]]', '', 'g'), p.compact) > 0
    )
    UNION ALL
    SELECT w.id, w.title,
      COALESCE(m.rank, cm.rank), 1,
      jsonb_build_object('id', w.id, 'type', 'work', 'title', w.title,
        'release_year', w.release_year, 'matching_credits', COALESCE(cm.credits, '[]'::jsonb))
    FROM works w LEFT JOIN credit_matches cm ON cm.work_id = w.id
    LEFT JOIN direct_matches m ON m.type = 'work' AND m.id = w.id
    WHERE (m.id IS NOT NULL OR cm.work_id IS NOT NULL)
      AND ($3::int IS NULL OR EXISTS (
        SELECT 1 FROM work_tags wt WHERE wt.work_id = w.id AND wt.tag_id = $3
      ))
  ), counts AS (
    SELECT count(*)::int AS total, ((count(*) + $4::int - 1) / $4)::int AS total_pages
    FROM matches
  ), pagination AS (
    SELECT total, total_pages, LEAST($5::int, GREATEST(total_pages, 1)) AS page
    FROM counts
  )
  SELECT total, page, total_pages AS "totalPages", $4::int AS "pageSize",
    (SELECT COALESCE(jsonb_agg(result.item ORDER BY result.rank, result.type_order,
        result.title, result.id), '[]'::jsonb)
     FROM (
       SELECT * FROM matches ORDER BY rank, type_order, title, id
       LIMIT $4 OFFSET ((SELECT page FROM pagination) - 1) * $4
     ) result) AS items
  FROM pagination`;

export function configureSearch(router, pool) {
  router.get("/search", async (req, res) => {
    const query = cleanText(req.query.q, "关键词", 100);
    const tag = req.query.tag === undefined ? null : positiveId(req.query.tag);
    const page = req.query.page === undefined ? 1 : positiveId(req.query.page);
    const phoneticMatches = await matchPersonNames(pool, query);
    const {
      rows: [results],
    } = await pool.query(searchSql, [
      query, escapeLike(query), tag, pageSize, page, JSON.stringify(phoneticMatches),
    ]);
    res.json(results);
  });
}
