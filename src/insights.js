import { positiveId, requireRow } from "./http.js";
import { requireUser } from "./auth.js";

// Aggregate at the appropriate grain before joining tags and credits.
const statistics = `
  WITH logs AS (
    SELECT * FROM watch_logs WHERE user_id = $1
  ), seen AS (
    SELECT work_id FROM work_statuses WHERE user_id = $1 AND status = 'watched'
    UNION SELECT work_id FROM logs
  ), scores AS (
    SELECT stars FROM ratings WHERE user_id = $1
  ), favorites AS (
    SELECT wc.role, p.id, p.name, count(*) AS films,
      row_number() OVER (PARTITION BY wc.role ORDER BY count(*) DESC, p.id) AS position
    FROM seen JOIN work_credits wc USING (work_id) JOIN people p ON p.id = wc.person_id
    WHERE wc.role IN ('actor','director') GROUP BY wc.role, p.id
  )
  SELECT (SELECT count(*)::int FROM seen) AS films,
    (SELECT count(*)::int FROM logs) AS visits,
    (SELECT count(*)::int FROM logs WHERE is_rewatch) AS rewatches,
    (SELECT round(avg(stars),2)::float8 FROM scores) AS average,
    ARRAY(SELECT count(s.stars)::int FROM generate_series(1,5) n
          LEFT JOIN scores s ON s.stars = n GROUP BY n ORDER BY n) AS distribution,
    ARRAY(SELECT jsonb_build_object('period', to_char(watched_on,'YYYY-MM'), 'visits', count(*))
          FROM logs GROUP BY to_char(watched_on,'YYYY-MM') ORDER BY to_char(watched_on,'YYYY-MM') DESC) AS months,
    ARRAY(SELECT jsonb_build_object('period', to_char(watched_on,'YYYY'), 'visits', count(*))
          FROM logs GROUP BY to_char(watched_on,'YYYY') ORDER BY to_char(watched_on,'YYYY') DESC) AS years,
    ARRAY(SELECT jsonb_build_object('id',id,'name', name,'films',films,'role',role)
          FROM favorites WHERE position <= 3 ORDER BY role,position) AS people,
    ARRAY(SELECT jsonb_build_object('name',t.name,'films',count(*))
          FROM seen JOIN work_tags USING (work_id) JOIN tags t ON t.id = tag_id
          GROUP BY t.id ORDER BY count(*) DESC,t.id LIMIT 5) AS tags`;

const recommendations = `
  WITH liked AS (
    SELECT work_id FROM ratings WHERE user_id = $1 AND stars >= 4
  ), genres AS (
    SELECT DISTINCT tag_id FROM liked JOIN work_tags USING (work_id)
  ), directors AS (
    SELECT DISTINCT person_id FROM liked JOIN work_credits USING (work_id) WHERE role = 'director'
  ), shared_tags AS (
    SELECT wt.work_id, array_agg(t.name ORDER BY t.name) AS names
    FROM work_tags wt JOIN genres USING (tag_id) JOIN tags t ON t.id=wt.tag_id GROUP BY wt.work_id
  ), shared_directors AS (
    SELECT wc.work_id, array_agg(p.name ORDER BY p.name) AS names
    FROM work_credits wc JOIN directors USING (person_id) JOIN people p ON p.id=wc.person_id
    WHERE wc.role='director' GROUP BY wc.work_id
  ), neighbors AS (
    SELECT peer.user_id FROM ratings mine JOIN ratings peer USING (work_id)
    WHERE mine.user_id=$1 AND peer.user_id<>$1
    GROUP BY peer.user_id
    HAVING count(*)>=5 AND avg(abs(mine.stars-peer.stars))<=1
      AND corr(mine.stars,peer.stars)>=0.5
  ), endorsements AS (
    SELECT work_id,count(*)::int AS supporters
    FROM neighbors JOIN ratings USING (user_id) WHERE stars>=4 GROUP BY work_id
  ), candidates AS (
    SELECT w.id, w.title, rs.average_rating, rs.rating_count,
      COALESCE(st.names,'{}') AS tags, COALESCE(sd.names,'{}') AS directors,
      COALESCE(e.supporters,0) AS supporters
    FROM works w JOIN work_rating_stats rs ON rs.work_id = w.id
    LEFT JOIN shared_tags st ON st.work_id=w.id
    LEFT JOIN shared_directors sd ON sd.work_id=w.id
    LEFT JOIN endorsements e ON e.work_id=w.id
    WHERE NOT EXISTS (SELECT FROM work_statuses WHERE user_id = $1 AND work_id = w.id AND status = 'watched')
      AND NOT EXISTS (SELECT FROM watch_logs WHERE user_id = $1 AND work_id = w.id)
      AND NOT EXISTS (SELECT FROM ratings WHERE user_id = $1 AND work_id = w.id)
  )
  SELECT * FROM candidates
  WHERE supporters > 0 OR cardinality(directors) > 0 OR cardinality(tags) > 0 OR average_rating >= 4
  ORDER BY supporters DESC, (cardinality(directors) > 0) DESC, cardinality(tags) DESC,
           average_rating DESC NULLS LAST, rating_count DESC, id LIMIT 6`;

export function configureInsights(router, pool) {
  router.get("/users/:id/profile", async (req, res) => {
    const profile = await requireRow(
      pool.query(
        `
      SELECT u.id,u.nickname,
        (SELECT count(*)::int FROM follows WHERE followed_id=u.id) followers,
        (SELECT count(*)::int FROM follows WHERE follower_id=u.id) following,
        (SELECT count(*)::int FROM ratings WHERE user_id=u.id) rated,
        (SELECT count(*)::int FROM ratings a JOIN ratings b USING(work_id)
          WHERE a.user_id=u.id AND b.user_id=$2 AND u.id<>$2) common,
        ARRAY(SELECT t.name FROM ratings r JOIN work_tags wt USING(work_id)
          JOIN tags t ON t.id=wt.tag_id WHERE r.user_id=u.id AND r.stars>=4
          GROUP BY t.id ORDER BY count(*) DESC,t.id LIMIT 3) genres,
        ARRAY(SELECT jsonb_build_object('id',w.id,'title',w.title,'stars',r.stars)
          FROM ratings r JOIN works w ON w.id=r.work_id WHERE user_id=u.id
          ORDER BY r.updated_at DESC,w.id LIMIT 5) ratings,
        ARRAY(SELECT jsonb_build_object('id',w.id,'title',w.title,'body',r.body)
          FROM reviews r JOIN works w ON w.id=r.work_id WHERE user_id=u.id
          ORDER BY r.updated_at DESC,r.id DESC LIMIT 5) reviews,
        ARRAY(SELECT jsonb_build_object('id',id,'name',name) FROM collections
          WHERE owner_id=u.id ORDER BY id DESC) collections
      FROM users u WHERE u.id=$1`,
        [positiveId(req.params.id), req.user?.id ?? null],
      ),
      "用户不存在",
    );
    res.json(profile);
  });
  router.get("/me/statistics", requireUser, async (req, res) => {
    const { rows } = await pool.query(statistics, [req.user.id]);
    res.json(rows[0]);
  });
  router.get("/me/recommendations", requireUser, async (req, res) => {
    const { rows } = await pool.query(recommendations, [req.user.id]);
    res.json(rows);
  });
}
