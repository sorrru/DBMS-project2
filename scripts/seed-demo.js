import { hashPassword, passwordMatches } from "../src/auth.js";
import { createPool, transaction } from "../src/db.js";

const demoAccounts = [
  ["course_demo_lin", "课程演示 · 小林"],
  ["course_demo_zhou", "课程演示 · 小周"],
];
const demoPassword = "local-demo-2026";
const movieUrls = [1292052, 1291546, 1292720].map(
  (id) => `https://movie.douban.com/subject/${id}/`,
);

async function addViewing(db, { user, work, day, stars, body }) {
  const {
    rows: [{ id: watchLog }],
  } = await db.query(
    `INSERT INTO watch_logs (user_id, work_id, watched_on, stars)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [user, work, day, stars],
  );
  await db.query(
    "INSERT INTO work_statuses (user_id, work_id, status) VALUES ($1, $2, 'watched')",
    [user, work],
  );
  await db.query(
    "INSERT INTO ratings (user_id, work_id, stars, watch_log_id) VALUES ($1, $2, $3, $4)",
    [user, work, stars, watchLog],
  );
  const {
    rows: [review],
  } = await db.query(
    `INSERT INTO reviews (user_id, work_id, body, watch_log_id)
     VALUES ($1, $2, $3, $4) RETURNING id`,
    [user, work, body, watchLog],
  );
  return review.id;
}

async function seedDemo(db) {
  // Serialize retries, and keep all demo rows in the same transaction.
  await db.query("SELECT pg_advisory_xact_lock(hashtext('douban:course-demo'))");
  const { rows: existing } = await db.query(
    "SELECT username, nickname, password_hash FROM users WHERE username = ANY($1)",
    [demoAccounts.map(([username]) => username)],
  );
  if (existing.length) {
    const matches = await Promise.all(
      demoAccounts.map(async ([username, nickname]) => {
        const account = existing.find((row) => row.username === username);
        return (
          account?.nickname === nickname &&
          (await passwordMatches(demoPassword, account.password_hash))
        );
      }),
    );
    if (!matches.every(Boolean)) {
      throw new Error("演示用户名已被占用或演示账号已改动，导入未执行");
    }
    return false;
  }

  const { rows: sources } = await db.query(
    "SELECT source_url, work_id FROM work_sources WHERE source_url = ANY($1)",
    [movieUrls],
  );
  if (sources.length !== movieUrls.length) {
    throw new Error("缺少演示电影，请先运行 npm run db:import");
  }
  const [shawshank, farewell, forrest] = movieUrls.map(
    (url) => sources.find((row) => row.source_url === url).work_id,
  );
  const userIds = [];
  for (const [username, nickname] of demoAccounts) {
    const {
      rows: [{ id }],
    } = await db.query(
      "INSERT INTO users (username, nickname, password_hash) VALUES ($1, $2, $3) RETURNING id",
      [username, nickname, await hashPassword(demoPassword)],
    );
    userIds.push(id);
  }
  const [lin, zhou] = userIds;
  await addViewing(db, {
    user: lin,
    work: shawshank,
    day: "2026-12-01",
    stars: 5,
    body: "演示短评：最喜欢安迪在屋顶分享啤酒的一幕。",
  });
  const zhouReview = await addViewing(db, {
    user: zhou,
    work: shawshank,
    day: "2026-12-04",
    stars: 4,
    body: "演示短评：结尾把前面的细节都串了起来。",
  });
  await addViewing(db, {
    user: zhou,
    work: farewell,
    day: "2026-12-05",
    stars: 5,
    body: "演示短评：舞台上的表演和人物命运紧紧相连。",
  });
  await addViewing(db, {
    user: lin,
    work: forrest,
    day: "2026-12-06",
    stars: 3,
    body: "演示短评：用个人视角串起不同时代的故事。",
  });
  await db.query("INSERT INTO follows (follower_id, followed_id) VALUES ($1, $2)", [
    lin, zhou,
  ]);
  await db.query("INSERT INTO review_likes (review_id, user_id) VALUES ($1, $2)", [
    zhouReview, lin,
  ]);
  const {
    rows: [{ id: collection }],
  } = await db.query(
    "INSERT INTO collections (owner_id, name, description) VALUES ($1, $2, $3) RETURNING id",
    [lin, "课程演示片单", "两部适合演示评分和短评的电影"],
  );
  await db.query(
    `INSERT INTO collection_works (collection_id, work_id, recommendation)
     VALUES ($1, $2, '对比不同账号的评分'), ($1, $3, '从片单点开作品查看短评')`,
    [collection, shawshank, farewell],
  );
  return true;
}

const pool = createPool();
try {
  const inserted = await transaction(pool, seedDemo);
  console.log(inserted ? "已导入课程演示数据" : "演示账号已存在，跳过导入");
} finally {
  await pool.end();
}
