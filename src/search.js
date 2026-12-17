import { cleanText, escapeLike, positiveId, HttpError } from "./http.js";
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
    WHERE label IS NOT NULL AND EXISTS (SELECT FROM work_credits wc WHERE wc.person_id = p.id)
    UNION ALL
    SELECT 'collection', id, name FROM collections
    UNION ALL
    SELECT 'work', id, title FROM works
  ), normalized_names AS (
    SELECT type, id, label,
      regexp_replace(lower(label), '[^[:alnum:]]', '', 'g') AS compact
    FROM names WHERE $1 <> ''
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
  ), person_names_for_collections AS MATERIALIZED (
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
  ), raw_matches AS (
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
    WHERE ($1 = '' OR m.id IS NOT NULL OR cm.work_id IS NOT NULL)
      AND ($3::int IS NULL OR EXISTS (
        SELECT 1 FROM work_tags wt WHERE wt.work_id = w.id AND wt.tag_id = $3
      ))
  ), matches AS (
    SELECT r.title,r.id,r.type_order,r.rank,
      CASE $11 WHEN 'new' THEN w.release_year WHEN 'old' THEN -w.release_year
        WHEN 'douban' THEN ws.source_rating WHEN 'site' THEN st.average_rating
        WHEN 'popular' THEN st.rating_count END AS priority,
      CASE WHEN w.id IS NULL THEN r.item ELSE r.item || jsonb_build_object(
        'source_rating',ws.source_rating,'average_rating',st.average_rating,
        'rating_count',st.rating_count,'tags',ARRAY(SELECT t.name FROM work_tags wt
          JOIN tags t ON t.id=wt.tag_id WHERE wt.work_id=w.id ORDER BY t.name)) END AS item
    FROM raw_matches r LEFT JOIN works w ON r.type_order=1 AND w.id=r.id
    LEFT JOIN work_sources ws ON ws.work_id=w.id
    LEFT JOIN work_rating_stats st ON st.work_id=w.id
    WHERE NOT $12::boolean OR (
      w.release_year BETWEEN $7 AND $8 AND ws.source_rating >= $9
      AND NOT EXISTS (SELECT FROM unnest($10::int[]) wanted
        WHERE NOT EXISTS (SELECT FROM work_tags wt WHERE wt.work_id=w.id AND wt.tag_id=wanted))
    )
  ), counts AS (
    SELECT count(*)::int AS total, ((count(*) + $4::int - 1) / $4)::int AS total_pages
    FROM matches
  ), pagination AS (
    SELECT total, total_pages, LEAST($5::int, GREATEST(total_pages, 1)) AS page
    FROM counts
  )
  SELECT total, page, total_pages AS "totalPages", $4::int AS "pageSize",
    (SELECT COALESCE(jsonb_agg(result.item ORDER BY result.priority DESC NULLS LAST, result.rank, result.type_order,
        result.title, result.id), '[]'::jsonb)
     FROM (
       SELECT * FROM matches ORDER BY priority DESC NULLS LAST, rank, type_order, title, id
       LIMIT $4 OFFSET ((SELECT page FROM pagination) - 1) * $4
     ) result) AS items
  FROM pagination`;

export function configureSearch(router, pool) {
  router.get("/search", async (req, res) => {
    const { from, to, min, genres, sort = "relevance" } = req.query;
    const filtered = [from, to, min, genres, req.query.sort].some(
      (v) => v !== undefined,
    );
    const query =
      filtered && req.query.q === undefined
        ? ""
        : cleanText(req.query.q, "关键词", 100);
    const start = from === undefined ? 1800 : positiveId(from);
    const end = to === undefined ? 2200 : positiveId(to);
    if (start < 1800 || end > 2200 || start > end)
      throw new HttpError(400, "请检查起止年份");
    if (
      min !== undefined &&
      (typeof min !== "string" ||
        !/^(?:[0-9](?:[.][0-9])?|10(?:[.]0)?)$/.test(min))
    )
      throw new HttpError(400, "豆瓣评分需在 0 到 10 之间");
    if (
      !["relevance", "new", "old", "site", "douban", "popular"].includes(sort)
    )
      throw new HttpError(400, "排序方式无效");
    const ids =
      genres === undefined
        ? []
        : cleanText(genres, "类型", 400).split(",").map(positiveId);
    const tag = req.query.tag === undefined ? null : positiveId(req.query.tag);
    const page = req.query.page === undefined ? 1 : positiveId(req.query.page);
    const phoneticMatches = await matchPersonNames(pool, query);
    const {
      rows: [results],
    } = await pool.query(searchSql, [
      query,
      escapeLike(query),
      tag,
      pageSize,
      page,
      JSON.stringify(phoneticMatches),
      start,
      end,
      min ?? 0,
      ids,
      sort,
      filtered,
    ]);
    res.json(results);
  });
}
