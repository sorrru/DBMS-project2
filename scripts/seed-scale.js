import { readFile } from "node:fs/promises";
import { createPool, transaction } from "../src/db.js";
import { importCatalog } from "../src/import-movies.js";
import { hashPassword, passwordMatches } from "../src/auth.js";

const read = async (name) =>
  JSON.parse(
    await readFile(new URL("../data/" + name + ".json", import.meta.url)),
  );
const movies = [...(await read("movies")), ...(await read("extended"))];
const snapshot = await read("credit-snapshot");
const password = "local-scale-2026";
const pool = createPool();

try {
  await transaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('douban:scale'))");
    const existing = await db.query(
      "SELECT * FROM users WHERE username ~ '^sim_movie_[0-9]{3}$' ORDER BY username",
    );
    if (existing.rowCount) {
      if (
        existing.rowCount !== 100 ||
        existing.rows.some(
          (u, i) =>
            u.username !== username(i) || !u.nickname.startsWith("模拟 · "),
        ) ||
        !(await passwordMatches(password, existing.rows[0].password_hash))
      )
        throw new Error("模拟账号与已有账号冲突，未写入数据");
      console.log("模拟账号已存在，跳过整批写入");
      return;
    }
    if (new Set(movies.map((m) => m.sourceUrl)).size !== 1000)
      throw new Error("电影来源有重复或缺失");
    await importCatalog(db, movies, snapshot);
    const genres = [
      "科幻",
      "爱情",
      "悬疑",
      "动画",
      "犯罪",
      "冒险",
      "喜剧",
      "动作",
      "惊悚",
      "奇幻",
    ];
    const users = [];
    for (let i = 0; i < 100; i++) {
      const genre = genres[i % 10];
      const {
        rows: [user],
      } = await db.query(
        "INSERT INTO users(username,nickname,password_hash) VALUES ($1,$2,$3) RETURNING id",
        [
          username(i),
          "模拟 · " + genre + "迷 " + (i + 1),
          await hashPassword(password),
        ],
      );
      users.push({ i, uid: user.id, genre });
    }
    await db.query(
      `CREATE TEMP TABLE audience ON COMMIT DROP AS
      SELECT * FROM jsonb_to_recordset($1) AS u(i int,uid int,genre text)`,
      [JSON.stringify(users)],
    );
    await db.query(
      `CREATE TEMP TABLE catalog ON COMMIT DROP AS
      SELECT ws.work_id wid, ord::int - 1 AS n, ws.source_rating score, array_agg(t.name ORDER BY t.name) tags
      FROM unnest($1::text[]) WITH ORDINALITY src(url,ord)
      JOIN work_sources ws ON ws.source_url=src.url JOIN work_tags wt USING(work_id)
      JOIN tags t ON t.id=wt.tag_id GROUP BY ws.work_id,ord,ws.source_rating`,
      [movies.map((w) => w.sourceUrl)],
    );
    // Two disjoint rounds guarantee two example reviews per film.
    await db.query(`CREATE TEMP TABLE samples ON COMMIT DROP AS
     WITH pool AS (
       SELECT a.*,c.*, genre=ANY(tags) favorite,
         i IN (n%100,(n+37)%100) core,
         md5(i||':'||n) salt
       FROM audience a CROSS JOIN catalog c
     ), ranked AS (
       SELECT *, row_number() OVER(PARTITION BY uid ORDER BY core DESC,favorite DESC,salt) pos
       FROM pool
     )
     SELECT *, greatest(1,least(5,round(score/2 - 0.8 + favorite::int
       + (get_byte(decode(salt,'hex'),0)%3-1))))::smallint stars,
       date '2026-12-16' - (pos::int*6+i%6) sample_day
     FROM ranked WHERE pos<=50`);
    await db.query(
      `INSERT INTO work_statuses SELECT uid,wid,'watched' FROM samples`,
    );
    await db.query(`INSERT INTO watch_logs(user_id,work_id,watched_on,stars)
        SELECT uid,wid,sample_day,stars FROM samples`);
    await db.query(`INSERT INTO ratings(user_id,work_id,stars,watch_log_id,created_at,updated_at)
        SELECT uid,wid,s.stars,l.id,sample_day,sample_day FROM samples s JOIN watch_logs l ON l.user_id=uid AND l.work_id=wid`);
    await db.query(`INSERT INTO reviews(user_id,work_id,watch_log_id,body,created_at,updated_at)
       SELECT uid,wid,l.id,'【模拟短评】'||tags[1+(i%cardinality(tags))]||
         (ARRAY['部分没打动我。','题材有意思，节奏有点拖。','元素还不错，适合周末看。','部分很精彩，值得一看。','部分尤其喜欢，想再看一次。'])[s.stars],
         sample_day,sample_day FROM samples s JOIN watch_logs l ON l.user_id=uid AND l.work_id=wid WHERE core`);
    await db.query(`INSERT INTO follows(follower_id,followed_id)
       SELECT a.uid,b.uid FROM audience a CROSS JOIN unnest(ARRAY[1,10,20]) d JOIN audience b ON true WHERE b.i=(a.i+d)%100`);
    await db.query(`WITH lists AS (
      INSERT INTO collections(owner_id,name,description)
      SELECT uid,'模拟片单 · '||genre||'精选 '||(i+1),'课程演示数据' FROM audience WHERE i<50 RETURNING id,owner_id
    ) INSERT INTO collection_works(collection_id,work_id)
      SELECT id,wid FROM lists CROSS JOIN LATERAL
      (SELECT wid FROM samples WHERE uid=owner_id AND favorite ORDER BY stars DESC,pos LIMIT 5) top`);
    console.log(
      "已导入 1000 部电影、100 个模拟账号、5000 份观影评分、2000 条模拟短评、300 条关注和 50 个片单",
    );
  });
} finally {
  await pool.end();
}
function username(i) {
  return "sim_movie_" + String(i + 1).padStart(3, "0");
}
