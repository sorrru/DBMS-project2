import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { after, before, test } from "node:test";
import { createApp } from "../src/app.js";
import { createPool } from "../src/db.js";
import { importMovies } from "../src/import-movies.js";

const connection = process.env.TEST_DATABASE_URL;
if (!connection || !new URL(connection).pathname.endsWith("_test")) {
  throw new Error(
    "TEST_DATABASE_URL 必须指向名称以 _test 结尾的 PostgreSQL 测试库",
  );
}

const schema = `test_${randomBytes(6).toString("hex")}`;
const admin = createPool(connection);
const testConnection = new URL(connection);
testConnection.searchParams.set("options", `-c search_path=${schema},public`);
const pool = createPool(testConnection.href);
const movies = JSON.parse(
  await readFile(new URL("../data/movies.json", import.meta.url)),
);
const creditSnapshot = JSON.parse(
  await readFile(new URL("../data/credit-snapshot.json", import.meta.url)),
);
let server;
let origin;
let alice;
let bob;
let work;
let otherWork;
let review;
const password = "sample-password-83";

async function request(
  path,
  { method = "GET", cookie, body, status = 200, headers: extra = {} } = {},
) {
  const headers = { ...extra };
  if (cookie) headers.Cookie = cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = response.status === 204 ? null : await response.json();
  assert.equal(
    response.status,
    status,
    `${method} ${path}: ${JSON.stringify(payload)}`,
  );
  return {
    payload,
    cookie: response.headers.get("set-cookie")?.split(";", 1)[0],
  };
}

async function register(username) {
  const { payload } = await request("/auth/register", {
    method: "POST",
    status: 201,
    body: { username, password, nickname: username },
  });
  assert.equal(payload.password_hash, undefined);
  const { cookie } = await request("/auth/login", {
    method: "POST",
    body: { username, password },
  });
  assert.ok(cookie);
  return { id: payload.id, cookie };
}

const asAlice = (path, options = {}) =>
  request(path, { ...options, cookie: alice.cookie });
const asBob = (path, options = {}) =>
  request(path, { ...options, cookie: bob.cookie });

before(async () => {
  await admin.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await admin.query(`CREATE SCHEMA ${schema}`);
  await pool.query(
    await readFile(new URL("../schema.sql", import.meta.url), "utf8"),
  );
  await importMovies(pool, movies, creditSnapshot);
  await importMovies(pool, movies, creditSnapshot);
  server = createApp(pool).listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = `http://127.0.0.1:${server.address().port}`;
  const { payload } = await request("/works");
  [work, otherWork] = payload;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await pool.end();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.end();
});

test("空库建表与重复导入，作品、来源短文、标签关联可查且不重复", async () => {
  const {
    rows: [counts],
  } = await pool.query(
    `SELECT
       (SELECT count(*)::int FROM works) AS works,
       (SELECT count(DISTINCT work_id)::int FROM imported_quotes WHERE source_kind = 'short_comment') AS works_with_short_comments,
       (SELECT count(*)::int FROM imported_quotes) AS reviews,
       (SELECT count(*)::int FROM work_tags) AS work_tags`,
  );
  assert.deepEqual(counts, {
    works: movies.length,
    works_with_short_comments: movies.length,
    reviews: movies.reduce((total, movie) => total + movie.reviews.length, 0),
    work_tags: movies.reduce((total, movie) => total + movie.tags.length, 0),
  });
  assert.equal(movies.length, 200);
  const { payload } = await request(`/works/${work.id}`);
  assert.equal(payload.rating_count, 0);
  assert.equal(payload.average_rating, null);
  assert.deepEqual(payload.star_counts, [0, 0, 0, 0, 0]);
  assert.ok(payload.source_rating > 0);
  const importedWork = movies.find(
    (movie) => movie.sourceUrl === payload.source_url,
  );
  assert.equal(payload.collected_on, importedWork.collectedOn);
  assert.equal(payload.synopsis_origin, importedWork.synopsisOrigin);
  assert.ok(
    payload.imported_quotes.some(
      (review) => review.source_kind === "short_comment",
    ),
  );
  assert.deepEqual(payload.reviews, []);
  assert.ok(payload.credits.some((credit) => credit.role === "actor"));
});

test("游客搜索与标签筛选，静态演示页面可访问", async () => {
  const { payload: matches } = await request(
    "/works?q=" + encodeURIComponent(work.title),
  );
  assert.deepEqual(
    matches.map((row) => row.id),
    [work.id],
  );
  const { payload: tags } = await request("/tags");
  const tag = tags.find((row) => work.tags.includes(row.name));
  const { payload: filtered } = await request(`/works?tag=${tag.id}`);
  assert.ok(filtered.some((row) => row.id === work.id));
  assert.ok(filtered.every((row) => row.tags.includes(tag.name)));
  assert.deepEqual((await request("/works?q=%25")).payload, []);
  const html = await (await fetch(origin)).text();
  assert.match(html, /<title>mailboxd<\/title>/);
  assert.match(html, /<h1>mailboxd<\/h1>/);
  assert.equal((await fetch(`${origin}/app.js`)).status, 200);
});

test("注册、登录、退出并验证会话和状态权限", async () => {
  alice = await register("alice");
  bob = await register("bob");
  await request("/auth/register", {
    method: "POST",
    status: 409,
    body: { username: "ALICE", password, nickname: "重复" },
  });
  await request("/auth/login", {
    method: "POST",
    status: 401,
    body: { username: "alice", password: "incorrect-83" },
  });
  await request("/me", { status: 401 });
  const result = await asAlice("/auth/session");
  assert.equal(result.payload.username, "alice");
  await asAlice(`/works/${work.id}/status`, {
    method: "PUT",
    body: { status: "want" },
    status: 204,
  });
  assert.equal((await asAlice("/me")).payload.statuses[0].status, "want");
  assert.equal((await asBob("/me")).payload.statuses.length, 0);
  const temp = await register("temp_user");
  await request("/auth/logout", {
    method: "POST",
    cookie: temp.cookie,
    status: 204,
  });
  assert.equal(
    (await request("/auth/session", { cookie: temp.cookie })).payload,
    null,
  );
  await asAlice(`/works/${work.id}/status`, {
    method: "DELETE",
    status: 403,
    headers: { Origin: "https://example.test" },
  });
});

test("评分的发表、修改和删除即时反映在统计与榜单", async () => {
  const path = `/works/${work.id}/rating`;
  await asAlice(path, { method: "POST", body: { stars: 5 }, status: 201 });
  await asAlice(path, { method: "POST", body: { stars: 5 }, status: 409 });
  await asBob(path, { method: "POST", body: { stars: 3 }, status: 201 });
  await asBob(`/works/${otherWork.id}/rating`, {
    method: "POST",
    body: { stars: 3 },
    status: 201,
  });
  const check = async (average, count, distribution) => {
    const { payload } = await request(`/works/${work.id}`);
    assert.deepEqual(
      [payload.average_rating, payload.rating_count, payload.star_counts],
      [average, count, distribution],
    );
  };
  await check(4, 2, [0, 0, 1, 0, 1]);
  assert.equal((await request("/ranking")).payload[0].id, work.id);
  await asAlice(path, { method: "PATCH", body: { stars: 2 } });
  await check(2.5, 2, [0, 1, 1, 0, 0]);
  assert.equal((await request("/ranking")).payload[0].id, otherWork.id);
  await asBob(path, { method: "DELETE", status: 204 });
  await check(2, 1, [0, 1, 0, 0, 0]);
  await asAlice(path, { method: "PATCH", body: { stars: 6 }, status: 400 });
});

test("短评增改删、所有权、点赞计数和级联删除", async () => {
  const path = `/works/${work.id}/reviews`;
  review = (
    await asAlice(path, {
      method: "POST",
      status: 201,
      body: { body: "第一条短评" },
    })
  ).payload;
  const target = `/reviews/${review.id}`;
  await asBob(target, { method: "PATCH", body: { body: "越权" }, status: 404 });
  await asAlice(target, { method: "PATCH", body: { body: "已修改" } });
  assert.equal((await asAlice("/me")).payload.reviews[0].body, "已修改");
  await asAlice(`${target}/likes`, { method: "POST", status: 400 });
  await asBob(`${target}/likes`, { method: "POST", status: 204 });
  await asBob(`${target}/likes`, { method: "POST", status: 409 });
  const likes = async () =>
    (await asBob(`/works/${work.id}`)).payload.reviews.find(
      (row) => row.id === review.id,
    );
  assert.deepEqual(
    [(await likes()).like_count, (await likes()).liked],
    [1, true],
  );
  await asBob(`${target}/likes`, { method: "DELETE", status: 204 });
  assert.deepEqual(
    [(await likes()).like_count, (await likes()).liked],
    [0, false],
  );
  await asBob(`${target}/likes`, { method: "POST", status: 204 });
});

test("片单创建、推荐语、公众查看、权限及条目删除", async () => {
  const { payload: list } = await asAlice("/collections", {
    method: "POST",
    status: 201,
    body: { name: "周末电影", description: "两部电影" },
  });
  const path = `/collections/${list.id}`;
  await asAlice(`${path}/works/${work.id}`, {
    method: "PUT",
    status: 204,
    body: { recommendation: "周六" },
  });
  await asAlice(`${path}/works/${otherWork.id}`, {
    method: "PUT",
    status: 204,
  });
  await asBob(`${path}/works/${work.id}`, { method: "DELETE", status: 404 });
  assert.equal((await request(path)).payload.works.length, 2);
  assert.equal(
    (await request(path)).payload.works.find((item) => item.work_id === work.id)
      .recommendation,
    "周六",
  );
  assert.equal((await asAlice("/me")).payload.collections[0].id, list.id);
  await asAlice(`${path}/works/${work.id}`, { method: "DELETE", status: 204 });
  await asAlice(path, { method: "DELETE", status: 204 });
  await request(path, { status: 404 });
  assert.equal(
    (
      await pool.query(
        "SELECT * FROM collection_works WHERE collection_id = $1",
        [list.id],
      )
    ).rowCount,
    0,
  );
});

test("用户页默认仅显示本人，按 ID 精确搜索返回公开资料", async () => {
  const path = `/users?id=${alice.id}`;
  assert.deepEqual((await request(path)).payload, [
    { id: alice.id, username: "alice", nickname: "alice" },
  ]);
  assert.deepEqual((await request("/users?id=2147483647")).payload, []);
  await request("/users?id=abc", { status: 400 });
  await request("/users?id=0", { status: 400 });
  await request("/users?id=2147483648", { status: 400 });
  assert.deepEqual((await request("/users")).payload, []);
  assert.deepEqual((await asBob("/users")).payload, [
    { id: bob.id, username: "bob", nickname: "bob" },
  ]);
  assert.deepEqual((await asAlice("/users")).payload, [
    { id: alice.id, username: "alice", nickname: "alice" },
  ]);
});

test("从 ID 搜索结果关注、查看粉丝与动态以及取关", async () => {
  const {
    payload: [target],
  } = await asBob(`/users?id=${alice.id}`);
  const path = `/users/${target.id}/follow`;
  await asAlice(path, { method: "POST", status: 400 });
  await asBob(path, { method: "POST", status: 204 });
  await asBob(path, { method: "POST", status: 409 });
  assert.equal(
    (await asBob("/me/connections")).payload.following[0].id,
    alice.id,
  );
  assert.equal(
    (await asAlice("/me/connections")).payload.followers[0].id,
    bob.id,
  );
  const { payload } = await asBob("/me/feed");
  assert.deepEqual(
    new Set(payload.map((event) => event.kind)),
    new Set(["rating", "review"]),
  );
  assert.ok(payload.every((event) => event.user_id === alice.id));
  await asBob(path, { method: "DELETE", status: 204 });
  assert.deepEqual((await asBob("/me/feed")).payload, []);
});

test("直接 SQL 拒绝重复评分、非法分值、重复点赞、重复关注和自关注", async () => {
  await assert.rejects(
    pool.query("INSERT INTO ratings VALUES ($1, $2, 5)", [alice.id, work.id]),
    { code: "23505" },
  );
  await assert.rejects(
    pool.query("INSERT INTO ratings VALUES ($1, $2, $3)", [
      alice.id,
      otherWork.id,
      "2.5",
    ]),
    { code: "22P02" },
  );
  await asAlice(`/works/${work.id}/rating`, {
    method: "PATCH",
    status: 400,
    body: { stars: 2.5 },
  });
  await assert.rejects(
    pool.query("INSERT INTO ratings VALUES ($1, $2, 6)", [
      alice.id,
      otherWork.id,
    ]),
    { code: "23514" },
  );
  await assert.rejects(
    pool.query("INSERT INTO review_likes VALUES ($1, $2)", [review.id, bob.id]),
    { code: "23505" },
  );
  await assert.rejects(
    pool.query("INSERT INTO review_likes VALUES ($1, $2)", [
      review.id,
      alice.id,
    ]),
    { code: "23514", constraint: "review_likes_no_self_like" },
  );
  await assert.rejects(
    pool.query("UPDATE reviews SET user_id = $2 WHERE id = $1", [
      review.id,
      bob.id,
    ]),
    { code: "23514", constraint: "reviews_immutable_author" },
  );
  await pool.query("INSERT INTO follows VALUES ($1, $2)", [bob.id, alice.id]);
  await assert.rejects(
    pool.query("INSERT INTO follows VALUES ($1, $2)", [bob.id, alice.id]),
    { code: "23505" },
  );
  await assert.rejects(
    pool.query("INSERT INTO follows VALUES ($1, $1)", [alice.id]),
    { code: "23514" },
  );
  await asAlice(`/reviews/${review.id}`, { method: "DELETE", status: 204 });
  assert.equal(
    (
      await pool.query("SELECT 1 FROM review_likes WHERE review_id = $1", [
        review.id,
      ])
    ).rowCount,
    0,
  );
});

test("并发重复评分只增加一条记录", async () => {
  const responses = await Promise.all(
    [4, 5].map((stars) =>
      fetch(`${origin}/api/works/${otherWork.id}/rating`, {
        method: "POST",
        headers: { Cookie: alice.cookie, "Content-Type": "application/json" },
        body: JSON.stringify({ stars }),
      }),
    ),
  );
  assert.deepEqual(
    responses.map((response) => response.status).sort(),
    [201, 409],
  );
  const result = await request(`/works/${otherWork.id}`);
  assert.equal(result.payload.rating_count, 2);
});

test("演职员支持同名不同人、多人导演及导入摘录点赞", async () => {
  const director = work.credits.find((credit) => credit.role === "director");
  const {
    rows: [person],
  } = await pool.query(
    "INSERT INTO people (person_key, name) VALUES ('another:director', $1) RETURNING id",
    [director.name],
  );
  await pool.query("INSERT INTO work_credits VALUES ($1, $2, 'director')", [
    work.id,
    person.id,
  ]);
  const detail = (await asAlice(`/works/${work.id}`)).payload;
  const directors = detail.credits.filter(
    (credit) => credit.role === "director",
  );
  assert.equal(directors.length, 2);
  assert.equal(new Set(directors.map((credit) => credit.person_id)).size, 2);

  const quote = detail.imported_quotes[0];
  const path = `/imported-quotes/${quote.id}/likes`;
  await asAlice(path, { method: "POST", status: 204 });
  await asAlice(path, { method: "POST", status: 409 });
  const liked = (
    await asAlice(`/works/${work.id}`)
  ).payload.imported_quotes.find((entry) => entry.id === quote.id);
  assert.equal(liked.like_count, 1);
  assert.equal(liked.liked, true);
  await asAlice(path, { method: "DELETE", status: 204 });
});

test("从 200 部电影的演职员反查人物作品并归并兼任角色", async () => {
  const { rows } = await pool.query(
    `SELECT work_id, count(*) FILTER (WHERE role = 'actor')::int AS actors,
       count(*) FILTER (WHERE role = 'screenwriter')::int AS screenwriters
     FROM work_credits GROUP BY work_id`,
  );
  assert.equal(rows.length, 200);
  assert.ok(rows.every((row) => row.actors >= 4 && row.screenwriters === 1));

  const {
    payload: [{ id }],
  } = await request(`/works?q=${encodeURIComponent("肖申克的救赎")}`);
  const film = (await request(`/works/${id}`)).payload;
  assert.equal(
    film.credits.filter((credit) => credit.role === "actor").length,
    5,
  );
  const director = film.credits.find((credit) => credit.role === "director");
  const writer = film.credits.find((credit) => credit.role === "screenwriter");
  assert.equal(writer.person_id, director.person_id);

  const person = (await request(`/people/${director.person_id}`)).payload;
  assert.equal(person.name, director.name);
  assert.deepEqual(
    person.works.filter((work) => work.id === id),
    [
      {
        id,
        title: film.title,
        release_year: 1994,
        roles: ["director", "screenwriter"],
      },
    ],
  );

  const actor = film.credits.find((credit) =>
    credit.name.startsWith("摩根·弗里曼"),
  );
  const filmography = (await request(`/people/${actor.person_id}`)).payload
    .works;
  assert.ok(
    filmography.some((work) => work.id === id && work.roles.includes("actor")),
  );
  assert.ok(filmography.length > 1);
  await request("/people/2147483647", { status: 404 });
  await request("/people/0", { status: 400 });
});

test("观影日记支持日期、重看、多次记录和所有权", async () => {
  const path = `/works/${work.id}/watch-logs`;
  await asAlice(path, {
    method: "POST",
    status: 400,
    body: { watched_on: "2026-02-30" },
  });
  const first = (
    await asAlice(path, {
      method: "POST",
      status: 201,
      body: { watched_on: "2026-12-10" },
    })
  ).payload;
  const second = (
    await asAlice(path, {
      method: "POST",
      status: 201,
      body: { watched_on: "2026-12-10", is_rewatch: true },
    })
  ).payload;
  assert.notEqual(first.id, second.id);
  assert.equal(first.is_rewatch, false);
  assert.equal(second.is_rewatch, true);
  assert.deepEqual((await asBob("/me")).payload.watch_logs, []);
  const entry = `/watch-logs/${first.id}`;
  await asBob(entry, {
    method: "PATCH",
    status: 404,
    body: { watched_on: "2026-11-01" },
  });
  const updated = (
    await asAlice(entry, {
      method: "PATCH",
      body: { watched_on: "2026-11-01", is_rewatch: true },
    })
  ).payload;
  assert.equal(updated.watched_on, "2026-11-01");
  assert.deepEqual(
    (await asAlice("/me")).payload.watch_logs.map((row) => row.id),
    [second.id, first.id],
  );
  await asBob(entry, { method: "DELETE", status: 404 });
  await asAlice(entry, { method: "DELETE", status: 204 });
});

test("删除用户级联清理站内短评、点赞和日记，保留导入摘录", async () => {
  const temp = await register("cascade_user");
  const { payload: post } = await request(`/works/${work.id}/reviews`, {
    cookie: temp.cookie,
    method: "POST",
    status: 201,
    body: { body: "删除作者测试" },
  });
  await asBob(`/reviews/${post.id}/likes`, { method: "POST", status: 204 });
  await request(`/works/${work.id}/watch-logs`, {
    cookie: temp.cookie,
    method: "POST",
    status: 201,
    body: { watched_on: "2026-12-10" },
  });
  const { payload: before } = await asAlice(`/works/${work.id}`);
  await pool.query("DELETE FROM users WHERE id = $1", [temp.id]);
  const { payload: after } = await asAlice(`/works/${work.id}`);
  assert.ok(after.reviews.every((entry) => entry.id !== post.id));
  assert.deepEqual(after.imported_quotes, before.imported_quotes);
  assert.equal(
    (
      await pool.query("SELECT 1 FROM review_likes WHERE review_id = $1", [
        post.id,
      ])
    ).rowCount,
    0,
  );
  assert.equal(
    (await pool.query("SELECT 1 FROM watch_logs WHERE user_id = $1", [temp.id]))
      .rowCount,
    0,
  );
});

test("一份观影记录保存选填评分和短评，修改或删除保持关联", async () => {
  const document = "/works/" + work.id;
  const create = (values) =>
    asAlice(document + "/watch-logs", {
      method: "POST",
      status: 201,
      body: { watched_on: "2026-12-10", ...values },
    });
  const detail = async () => (await asAlice(document)).payload;

  const full = (await create({ stars: 5, review: "同一次观影的短评" })).payload;
  assert.equal(full.stars, 5);
  assert.equal(full.review.body, "同一次观影的短评");
  const plain = (await create({ stars: null, review: "" })).payload;
  assert.equal(plain.stars, null);
  assert.equal(plain.review, null);
  assert.equal((await detail()).my_stars, 5);
  assert.equal((await detail()).my_rating_watch_log_id, full.id);
  const reviewOnly = (await create({ review: "不打星也能评论" })).payload;
  assert.equal(reviewOnly.stars, null);
  const ratingOnly = (await create({ stars: 4 })).payload;
  assert.equal(ratingOnly.review, null);
  const rated = await detail();
  assert.equal(rated.my_stars, 4);
  assert.equal(rated.reviews.find((r) => r.id === full.review.id).stars, 5);
  assert.equal(
    rated.reviews.find((r) => r.id === reviewOnly.review.id).stars,
    null,
  );
  assert.equal(rated.rating_count, 1);
  const legacy = (
    await asAlice(document + "/reviews", {
      method: "POST",
      status: 201,
      body: { body: "独立短评" },
    })
  ).payload;
  assert.equal(
    (await detail()).reviews.find((r) => r.id === legacy.id).stars,
    4,
  );
  await asAlice("/reviews/" + legacy.id, { method: "DELETE", status: 204 });
  assert.equal(
    rated.reviews.find((row) => row.id === full.review.id).watch_log_id,
    full.id,
  );
  assert.equal(
    (await asAlice("/me")).payload.watch_logs.find((row) => row.id === full.id)
      .stars,
    5,
  );

  const preserved = (
    await asAlice("/watch-logs/" + full.id, {
      method: "PATCH",
      body: { watched_on: "2026-12-11" },
    })
  ).payload;
  assert.equal(preserved.review.id, full.review.id);
  assert.equal(preserved.stars, 5);
  assert.equal((await detail()).my_stars, 4);
  await asAlice("/watch-logs/" + full.id, {
    method: "PATCH",
    body: { watched_on: "2026-12-11", stars: 5, review: "只修改短评" },
  });
  assert.equal((await detail()).my_stars, 4);
  const cleared = (
    await asAlice("/watch-logs/" + full.id, {
      method: "PATCH",
      body: { watched_on: "2026-12-11", stars: null, review: null },
    })
  ).payload;
  assert.equal(cleared.stars, null);
  assert.equal(cleared.review, null);
  assert.equal((await detail()).my_stars, 4);

  await asBob("/reviews/" + reviewOnly.review.id + "/likes", {
    method: "POST",
    status: 204,
  });
  await asAlice("/watch-logs/" + reviewOnly.id, {
    method: "DELETE",
    status: 204,
  });
  assert.equal(
    (
      await pool.query("SELECT 1 FROM review_likes WHERE review_id = $1", [
        reviewOnly.review.id,
      ])
    ).rowCount,
    0,
  );
  await asAlice("/watch-logs/" + ratingOnly.id, {
    method: "DELETE",
    status: 204,
  });
  assert.equal((await detail()).my_stars, null);
  assert.equal((await detail()).rating_count, 0);
});

test("观影记录保存到一半发生数据库错误时，日记、评分与短评一同回滚", async () => {
  await asAlice("/works/" + work.id + "/status", {
    method: "PUT",
    status: 204,
    body: { status: "want" },
  });
  await pool.query(`
    CREATE FUNCTION reject_test_body() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Test rollback' USING ERRCODE = '23514';
    END;
    $$;
    CREATE TRIGGER reject_test_body BEFORE INSERT ON reviews
      FOR EACH ROW WHEN (NEW.body = '回滚测试') EXECUTE FUNCTION reject_test_body();
  `);
  try {
    const before = (await asAlice("/me")).payload;
    await asAlice("/works/" + work.id + "/watch-logs", {
      method: "POST",
      status: 400,
      body: { watched_on: "2026-12-10", stars: 3, review: "回滚测试" },
    });
    const after = (await asAlice("/me")).payload;
    assert.deepEqual(after.watch_logs, before.watch_logs);
    assert.deepEqual(after.ratings, before.ratings);
    assert.deepEqual(after.reviews, before.reviews);
    assert.deepEqual(after.statuses, before.statuses);
  } finally {
    await pool.query(
      "DROP TRIGGER reject_test_body ON reviews; DROP FUNCTION reject_test_body()",
    );
  }
});

test("观影后自动标为看过，个人记录按电影聚合所有操作", async () => {
  const member = await register("grouped_records");
  const { cookie } = member;
  const first = `/works/${work.id}`;
  const second = `/works/${otherWork.id}`;
  await request(first + "/status", {
    cookie,
    method: "PUT",
    status: 204,
    body: { status: "watching" },
  });
  await request(second + "/reviews", {
    cookie,
    method: "POST",
    status: 201,
    body: { body: "只有短评的作品" },
  });
  const { payload: initial } = await request("/me", { cookie });
  assert.equal(initial.work_records.length, 2);
  assert.equal(
    initial.work_records.find((record) => record.work_id === work.id).status,
    "watching",
  );

  await request(first + "/watch-logs", {
    cookie,
    method: "POST",
    status: 201,
    body: { watched_on: "2026-12-09" },
  });
  await request(first + "/watch-logs", {
    cookie,
    method: "POST",
    status: 201,
    body: {
      watched_on: "2026-12-10",
      stars: 4,
      review: "本次观影短评",
      is_rewatch: true,
    },
  });
  assert.equal((await request(first, { cookie })).payload.my_status, "watched");
  const {
    payload: { work_records: rows },
  } = await request("/me", { cookie });
  assert.equal(rows.length, 2);
  const [watched, reviewOnly] = rows;
  assert.equal(watched.work_id, work.id);
  assert.equal(watched.status, "watched");
  assert.equal(watched.rating.stars, 4);
  assert.equal(watched.reviews[0].body, "本次观影短评");
  assert.deepEqual(
    watched.watch_logs.map((entry) => entry.watched_on),
    ["2026-12-10", "2026-12-09"],
  );
  assert.equal(reviewOnly.work_id, otherWork.id);
  assert.equal(reviewOnly.status, null);
  assert.equal(reviewOnly.rating, null);
  assert.deepEqual(reviewOnly.watch_logs, []);
});

test("清除状态原子清除同一用户与电影的日记、评分和短评", async () => {
  const owner = await register("clear_record_owner");
  const peer = await register("clear_record_peer");
  const workPath = `/works/${work.id}`;
  const otherPath = `/works/${otherWork.id}`;
  const withOwner = (path, options = {}) =>
    request(path, { cookie: owner.cookie, ...options });
  const withPeer = (path, options = {}) =>
    request(path, { cookie: peer.cookie, ...options });
  const { payload: diary } = await withOwner(workPath + "/watch-logs", {
    method: "POST",
    status: 201,
    body: { watched_on: "2026-12-10", stars: 3, review: "关联短评" },
  });
  await withOwner(workPath + "/watch-logs", {
    method: "POST",
    status: 201,
    body: { watched_on: "2026-12-09" },
  });
  await withOwner(workPath + "/rating", {
    method: "PATCH",
    body: { stars: 2 },
  });
  const { payload: separate } = await withOwner(workPath + "/reviews", {
    method: "POST",
    status: 201,
    body: { body: "独立短评" },
  });
  for (const review of [diary.review, separate]) {
    await withPeer(`/reviews/${review.id}/likes`, {
      method: "POST",
      status: 204,
    });
  }
  await withPeer(workPath + "/watch-logs", {
    method: "POST",
    status: 201,
    body: { watched_on: "2026-12-10", stars: 5, review: "另一用户的短评" },
  });
  await withOwner(otherPath + "/watch-logs", {
    method: "POST",
    status: 201,
    body: { watched_on: "2026-12-10", stars: 4, review: "另一作品的短评" },
  });

  const before = (await withOwner("/me")).payload;
  await pool.query(`
    CREATE FUNCTION reject_test_clear() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      RAISE EXCEPTION 'Test clearing rollback' USING ERRCODE = '23514';
    END;
    $$;
    CREATE TRIGGER reject_test_clear BEFORE DELETE ON work_statuses
      FOR EACH ROW EXECUTE FUNCTION reject_test_clear();
  `);
  try {
    await withOwner(workPath + "/status", { method: "DELETE", status: 400 });
    assert.deepEqual(
      (await withOwner("/me")).payload.work_records,
      before.work_records,
    );
  } finally {
    await pool.query(
      "DROP TRIGGER reject_test_clear ON work_statuses; DROP FUNCTION reject_test_clear()",
    );
  }

  await withOwner(workPath + "/status", { method: "DELETE", status: 204 });
  await withOwner(workPath + "/status", { method: "DELETE", status: 204 });
  const { payload: detail } = await withOwner(workPath);
  assert.equal(detail.my_status, null);
  assert.equal(detail.my_stars, null);
  assert.ok(detail.reviews.every((review) => review.user_id !== owner.id));
  assert.ok(detail.reviews.some((review) => review.user_id === peer.id));
  assert.equal(
    (
      await pool.query(
        "SELECT 1 FROM review_likes WHERE review_id = ANY($1::int[])",
        [[diary.review.id, separate.id]],
      )
    ).rowCount,
    0,
  );
  const { payload: remaining } = await withOwner("/me");
  assert.deepEqual(
    remaining.work_records.map((entry) => entry.work_id),
    [otherWork.id],
  );
  assert.equal(remaining.work_records[0].watch_logs.length, 1);
  const { payload: peerRecords } = await withPeer("/me");
  assert.equal(peerRecords.work_records[0].status, "watched");
  assert.equal(peerRecords.work_records[0].rating.stars, 5);
  await Promise.all([
    withOwner(workPath + "/status", { method: "DELETE", status: 204 }),
    withOwner(workPath + "/watch-logs", {
      method: "POST",
      status: 201,
      body: { watched_on: "2026-12-10", stars: 3, review: "并发写入" },
    }),
  ]);
  const afterRace = (await withOwner("/me")).payload.work_records.find(
    (record) => record.work_id === work.id,
  );
  if (afterRace) {
    assert.equal(afterRace.status, "watched");
    assert.equal(afterRace.rating.stars, 3);
    assert.equal(afterRace.watch_logs.length, 1);
    assert.equal(afterRace.reviews[0].body, "并发写入");
  }
});

test("电影分页对目录、片名搜索和标签使用同一筛选条件与排序", async () => {
  const { payload: tags } = await request("/tags");
  const drama = tags.find((tag) => tag.name === "剧情").id;
  const cases = [{}, { q: "的" }, { tag: drama }, { q: "的", tag: drama }];
  for (const filters of cases) {
    const params = new URLSearchParams(filters);
    const { payload: expected } = await request(`/works?${params}`);
    assert.ok(expected.length);
    const seen = [];
    const pageCount = Math.ceil(expected.length / 24);
    for (let number = 1; number <= pageCount; number++) {
      params.set("page", number);
      const { payload } = await request(`/works?${params}`);
      assert.equal(payload.total, expected.length);
      assert.equal(payload.pageSize, 24);
      assert.equal(payload.totalPages, pageCount);
      assert.equal(payload.page, number);
      assert.equal(
        payload.items.length,
        Math.min(24, expected.length - (number - 1) * 24),
      );
      seen.push(...payload.items.map((item) => item.id));
    }
    assert.deepEqual(
      seen,
      expected.map((item) => item.id),
    );
  }

  const { payload: empty } = await request(
    "/works?page=2&q=NoMatchingTitle071225",
  );
  assert.deepEqual(empty, {
    total: 0,
    page: 1,
    totalPages: 0,
    pageSize: 24,
    items: [],
  });
  const { payload: clamped } = await request("/works?page=2147483647");
  assert.equal(clamped.page, clamped.totalPages);
  assert.equal(clamped.page, 9);
  assert.equal(clamped.items.length, 8);
  await request("/works?page=0", { status: 400 });
  await request("/works?page=1.5", { status: 400 });
});

test("统一搜索按相关度返回人物、片单和电影，且跨页不重复", async () => {
  const name = "克里斯托弗·诺兰";
  const { payload: list } = await asAlice("/collections", {
    method: "POST",
    body: { name: `${name}的电影` },
    status: 201,
  });
  const { payload: results } = await request(
    `/search?q=${encodeURIComponent(name)}`,
  );
  const [person, collection, ...films] = results.items;
  assert.equal(person.type, "person");
  assert.ok(person.title.startsWith(name));
  assert.equal(collection.type, "collection");
  assert.equal(collection.id, list.id);
  assert.ok(films.length > 1);
  assert.ok(films.every((film) => film.type === "work"));
  assert.equal(new Set(films.map((film) => film.id)).size, films.length);
  const inception = films.find((film) => film.title === "盗梦空间");
  assert.ok(
    inception.matching_credits.some((credit) => credit.role === "director"),
  );
  assert.ok(
    inception.matching_credits.some((credit) => credit.role === "screenwriter"),
  );

  const { payload: filtered } = await request(
    `/search?q=${encodeURIComponent(name)}&tag=2147483647`,
  );
  assert.deepEqual(filtered.items, [person, collection]);
  const { payload: exact } = await request("/search?q=肖申克的救赎");
  assert.equal(exact.items[0].type, "work");
  assert.equal(exact.items[0].title, "肖申克的救赎");

  const { payload: first } = await request("/search?q=的");
  const { payload: second } = await request("/search?q=的&page=2");
  assert.ok(first.total > 24);
  assert.equal(first.items.length, 24);
  assert.equal(second.total, first.total);
  assert.equal(second.page, 2);
  const items = [...first.items, ...second.items];
  assert.equal(
    new Set(items.map(({ type, id }) => `${type}/${id}`)).size,
    items.length,
  );
  assert.deepEqual((await request("/search?q=%25")).payload.items, []);
  await request("/search?q=的&page=0", { status: 400 });
  await request("/search?q=%20", { status: 400 });
});

test("搜索忽略姓名分隔符、容忍长关键词单字误差，精确结果优先", async () => {
  const search = async (q) =>
    (await request(`/search?${new URLSearchParams({ q })}`)).payload.items;
  const tester = await register("search_tester");
  await request("/collections", {
    method: "POST",
    cookie: tester.cookie,
    body: { name: "克里斯托弗·诺兰作品推荐" },
    status: 201,
  });
  const [nolan] = await search("克里斯托弗·诺兰");
  assert.equal(nolan.type, "person");
  const variants = [
    "克里斯托弗诺兰",
    "克里斯托弗 诺兰",
    "克里斯托福诺兰",
    "克里斯托诺兰",
    "克里斯托弗夫诺兰",
    "christopher nolan",
  ];
  for (const variant of variants) {
    const [first, ...related] = await search(variant);
    assert.deepEqual(first, nolan, variant);
    assert.ok(
      related.some((item) => item.title === "盗梦空间"),
      variant,
    );
    assert.ok(
      related.some((item) => item.type === "collection"),
      variant,
    );
  }
  const other = await pool.query(
    "INSERT INTO people (person_key, name) VALUES ($1, $2) RETURNING id",
    ["search-test:near-match", "克里斯托弗·诺朗"],
  );
  await pool.query("INSERT INTO work_credits VALUES ($1, $2, 'actor')", [
    work.id,
    other.rows[0].id,
  ]);
  const sameLength = await search("克里斯托弗诺兰");
  assert.deepEqual(sameLength[0], nolan);
  const isPerson = (result, id) => result.type === "person" && result.id === id;
  assert.ok(sameLength.some((result) => isPerson(result, other.rows[0].id)));
  assert.ok(
    !(await search("克里猫托猪诺兰")).some((result) =>
      isPerson(result, nolan.id),
    ),
  );
  assert.ok(
    !(await search("诺朗")).some((result) => isPerson(result, nolan.id)),
  );
  assert.equal((await search("肖申克的求赎"))[0].title, "肖申克的救赎");
});

test("人物搜索识别不同译名与同音错字，同时保留标准姓名和收紧近音结果", async () => {
  const search = async (q) =>
    (await request(`/search?${new URLSearchParams({ q })}`)).payload.items;
  const cases = [
    ["库布力克", "斯坦利·库布里克", "2001太空漫游"],
    ["库波里克", "斯坦利·库布里克", "2001太空漫游"],
    ["庫柏力克", "斯坦利·库布里克", "2001太空漫游"],
    ["希治阁", "阿尔弗雷德·希区柯克", "惊魂记"],
    ["希区科克", "阿尔弗雷德·希区柯克", "惊魂记"],
    ["塔伦帝诺", "昆汀·塔伦蒂诺", "低俗小说"],
    ["宫崎俊", "宫崎骏", "千与千寻"],
    ["克里斯多福諾蘭", "克里斯托弗·诺兰", "盗梦空间"],
    ["克里司托福诺兰", "克里斯托弗·诺兰", "盗梦空间"],
  ];
  for (const [query, canonicalName, movie] of cases) {
    const [person, ...related] = await search(query);
    assert.equal(person?.type, "person", query);
    assert.ok(person.title.startsWith(canonicalName), query);
    assert.ok(
      related.some((item) => item.type === "work" && item.title === movie),
      query,
    );
  }
  for (const query of ["布力", "库猫里兰", "库猫狗克"]) {
    assert.ok(
      !(await search(query)).some((item) => item.title.includes("库布里克")),
      query,
    );
  }
});

test("旧库无作品的人物不进入直接与拼音搜索", async () => {
  await pool.query(
    "INSERT INTO people (person_key,name) VALUES ('legacy:tom','汤姆·汉克斯'),('legacy:lau','刘伟强')",
  );
  for (const [q, n] of [
    ["汤姆汉克斯", 6],
    ["汤姆汉客斯", 6],
    ["刘伟强", 2],
  ]) {
    const { items } = (await request("/search?q=" + q)).payload;
    assert.equal(items[0].type, "person");
    assert.equal(items.filter((i) => i.type === "person").length, 1);
    assert.equal(items.filter((i) => i.type === "work").length, n);
  }
});

test("清洗截断姓名及短评，重复导入保留来源点赞", async () => {
  const { readComments } = await import("../src/catalog-clean.js");
  const { load } = await import("cheerio");
  const long = "完整正文".repeat(150);
  const page = load(
    `<div class="comment-item" data-cid="42"><span class="short">${long}<br>末尾</span></div>`,
  );
  assert.deepEqual(readComments(page), [
    { id: "42", excerpt: long + "\n末尾" },
  ]);
  const q = movies
    .flatMap((w) => w.reviews)
    .filter((r) => r.kind === "short_comment");
  assert.equal(q.length, 210);
  assert.equal(q.filter((r) => r.stars).length, 157);
  const imported = (await request("/works/" + work.id)).payload.imported_quotes;
  for (const row of imported) {
    const original = q.find((r) => r.sourceUrl === row.source_url);
    assert.equal(row.stars, original?.stars ?? null);
  }
  const ratedPage = load(
    '<div class="comment-item" data-cid="43"><span class="allstar40 rating"></span><span class="short">有评分</span></div>',
  );
  assert.equal(readComments(ratedPage)[0].stars, 4);
  assert.ok(q.every((r) => r.body && !/^\[|\\[nr]/.test(r.body)));
  const longest = q.reduce((a, b) => (a.body.length > b.body.length ? a : b));
  assert.ok(longest.body.length > 500);
  const movie = movies.find((w) => w.title === "窃听风暴");
  const old = movie.credits.find((c) => c.role === "director").name + " &n...";
  await pool.query(
    `WITH legacy AS (INSERT INTO people(person_key,name) VALUES ($1,$2) RETURNING id)
    INSERT INTO work_credits SELECT w.id,legacy.id,'director' FROM legacy, works w WHERE w.title='窃听风暴'`,
    ["credit:" + old, old],
  );
  const key = longest.sourceKey;
  const {
    rows: [quote],
  } = await pool.query(
    "UPDATE imported_quotes SET body='old' WHERE source_key=$1 RETURNING id,source_url",
    [key],
  );
  await asBob("/imported-quotes/" + quote.id + "/likes", {
    method: "POST",
    status: 204,
  });
  await importMovies(pool, movies, creditSnapshot);
  assert.equal(
    (
      await pool.query(
        "SELECT FROM people p JOIN work_credits wc ON wc.person_id=p.id WHERE name LIKE '%...'",
      )
    ).rowCount,
    0,
  );
  assert.equal(
    (
      await pool.query(
        "SELECT FROM imported_quotes q JOIN imported_quote_likes l ON l.quote_id=q.id WHERE q.id=$1 AND q.body = $3 AND q.source_url = $4 AND q.source_key = $5 AND l.user_id=$2",
        [quote.id, bob.id, longest.body, quote.source_url, key],
      )
    ).rowCount,
    1,
  );
});

test("电影页新建片单、重复加入、明确清空、越权与失败回滚", async () => {
  const path = "/me/collections/" + work.id;
  const before = (await asAlice(path)).payload.length;
  await asAlice("/collections", {
    method: "POST",
    status: 404,
    body: { name: "无效", work_id: 2147483647 },
  });
  assert.equal((await asAlice(path)).payload.length, before);
  const { payload: list } = await asAlice("/collections", {
    method: "POST",
    status: 201,
    body: { name: "想重看", work_id: work.id, recommendation: "周末" },
  });
  const url = "/collections/" + list.id + "/works/" + work.id;
  const check = async () =>
    (await asAlice(path)).payload.find((c) => c.id === list.id).recommendation;
  await asAlice(url, {
    method: "PUT",
    status: 204,
    body: { recommendation: " " },
  });
  await asAlice(url, {
    method: "PUT",
    status: 204,
    body: { recommendation: "误加" },
  });
  assert.equal(await check(), "周末");
  assert.ok(!(await asBob(path)).payload.some((c) => c.id === list.id));
  await asBob(url, {
    method: "PATCH",
    status: 404,
    body: { recommendation: "越权" },
  });
  await asAlice(url, {
    method: "PATCH",
    status: 204,
    body: { recommendation: "" },
  });
  assert.equal(await check(), "");
  await asAlice(url, { method: "DELETE", status: 204 });
  assert.equal(await check(), null);
});

test("统计按片去重、按日期跨年分组，当前评分独立于重看次数", async () => {
  const { cookie } = await register("stats_user");
  const stats = async () =>
    (await request("/me/statistics", { cookie })).payload;
  await request("/me/statistics", { status: 401 });
  assert.equal((await stats()).average, null);
  for (const [watched_on, stars, is_rewatch] of [
    ["2025-12-31", 3, false],
    ["2026-01-01", 5, true],
  ]) {
    await request("/works/" + work.id + "/watch-logs", {
      cookie,
      method: "POST",
      status: 201,
      body: { watched_on, stars, is_rewatch },
    });
  }
  const s = await stats();
  assert.deepEqual([s.films, s.visits, s.rewatches, s.average], [1, 2, 1, 5]);
  assert.deepEqual(s.distribution, [0, 0, 0, 0, 1]);
  assert.deepEqual(
    s.months.map((m) => m.period),
    ["2026-01", "2025-12"],
  );
  assert.deepEqual(
    s.years.map((y) => y.visits),
    [1, 1],
  );
  assert.ok(
    s.people.length &&
      s.tags.length &&
      [...s.people, ...s.tags].every((t) => t.films === 1),
  );
  await request("/works/" + otherWork.id + "/status", {
    method: "PUT",
    cookie,
    status: 204,
    body: { status: "watched" },
  });
  assert.equal((await stats()).films, 2);
  assert.equal((await stats()).visits, 2);
});

test("推荐按共同导演优先，排除看过及已评分电影", async () => {
  const { cookie } = await register("suggest_user");
  const path = "/me/recommendations";
  await request(path, { status: 401 });
  const get = async () => (await request(path, { cookie })).payload;
  assert.ok((await get()).every((w) => w.average_rating >= 4));
  const {
    rows: [film],
  } = await pool.query("SELECT id FROM works WHERE title='星际穿越'");
  await request("/works/" + film.id + "/rating", {
    method: "POST",
    cookie,
    status: 201,
    body: { stars: 5 },
  });
  const items = await get();
  assert.ok(items[0].directors.some((n) => n.includes("诺兰")));
  assert.ok(items.every((i) => i.id !== film.id));
  await request("/works/" + items[0].id + "/status", {
    method: "PUT",
    cookie,
    status: 204,
    body: { status: "watched" },
  });
  assert.ok((await get()).every((i) => i.id !== items[0].id));
});

test("组合筛选保留演职员匹配，多类型取交集并支持分页和排序", async () => {
  const tags = (await request("/tags")).payload;
  const ids = ["科幻", "冒险"].map((n) => tags.find((t) => t.name === n).id);
  const base =
    "/search?genres=" +
    ids.join(",") +
    "&from=2014&to=2014&min=8&q=克里斯托福诺兰";
  const films = (await request(base)).payload.items;
  assert.ok(films.some((f) => f.title === "星际穿越"));
  assert.ok(
    films.every(
      (f) =>
        f.type === "work" &&
        f.release_year === 2014 &&
        f.tags.includes("科幻") &&
        f.tags.includes("冒险") &&
        f.source_rating >= 8,
    ),
  );
  for (const [sort, key] of [
    ["new", "release_year"],
    ["old", "release_year"],
    ["site", "average_rating"],
    ["popular", "rating_count"],
    ["douban", "source_rating"],
  ]) {
    const path = "/search?min=8&sort=" + sort;
    const pages = await Promise.all(
      [1, 2].map((n) => request(path + "&page=" + n)),
    );
    const data = pages.flatMap((p) => p.payload.items);
    assert.equal(new Set(data.map((i) => i.id)).size, 48);
    const values = data.map((i) => i[key] ?? -1);
    assert.deepEqual(
      values,
      [...values].sort((a, b) => (sort === "old" ? a - b : b - a)),
    );
  }
  for (const bad of [
    "from=2011&to=2000",
    "sort=bad",
    "genres=x",
    "min=10.1",
    "min=-1",
    "from=1999.5",
  ])
    await request("/search?" + bad, { status: 400 });
});

test("共同评分达到门槛才启用协同推荐，页面不返回相似用户身份", async () => {
  const u = await register("filter_viewer"),
    v = await register("filter_friend");
  const ids = (
    await pool.query("SELECT id FROM works ORDER BY id LIMIT 6")
  ).rows.map((w) => w.id);
  const rate = (user, i, stars) =>
    request("/works/" + ids[i] + "/rating", {
      method: "POST",
      cookie: user.cookie,
      status: 201,
      body: { stars },
    });
  for (let i = 0; i < 5; i++) {
    await rate(u, i, i + 1);
    if (i < 4) await rate(v, i, i + 1);
  }
  await rate(v, 5, 5);
  const recs = async () =>
    (await request("/me/recommendations", { cookie: u.cookie })).payload;
  assert.ok((await recs()).every((x) => x.supporters === 0));
  await rate(v, 4, 5);
  const [top] = await recs();
  assert.equal(top.id, ids[5]);
  assert.equal(top.supporters, 1);
  assert.equal(top.user_id, undefined);
});

test("用户主页展示公开内容及共同评分数，不返回私人观影信息", async () => {
  const u = await register("profile_member");
  await request("/works/" + work.id + "/watch-logs", {
    method: "POST",
    cookie: u.cookie,
    status: 201,
    body: { watched_on: "2025-11-12", stars: 5, review: "公开短评" },
  });
  await request("/collections", {
    method: "POST",
    cookie: u.cookie,
    status: 201,
    body: { name: "公开片单" },
  });
  const path = "/users/" + u.id + "/profile";
  const profile = (await request(path)).payload;
  assert.equal(profile.reviews[0].body, "公开短评");
  assert.equal(profile.ratings[0].stars, 5);
  assert.equal(profile.collections[0].name, "公开片单");
  assert.equal(profile.common, 0);
  assert.doesNotMatch(
    JSON.stringify(profile),
    /2025-11-12|watched_on|watch_log|password|is_rewatch/,
  );
  const peer = await register("profile_peer");
  await request("/works/" + work.id + "/rating", {
    cookie: peer.cookie,
    method: "POST",
    body: { stars: 3 },
    status: 201,
  });
  assert.equal(
    (await request(path, { cookie: peer.cookie })).payload.common,
    1,
  );
  await request("/users/2147483647/profile", { status: 404 });
});

test("千部演示库可重复运行，模拟短评覆盖全目录且独立于来源摘录", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  const run = (script) =>
    promisify(execFile)(process.execPath, [`scripts/${script}.js`], {
      env: { ...process.env, DATABASE_URL: testConnection.href },
    });
  const snapshot = async () => (await pool.query(`
    SELECT
      (SELECT jsonb_agg(to_jsonb(u) ORDER BY id) FROM users u) AS users,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY user_id, work_id) FROM ratings r) AS ratings,
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY id) FROM reviews r) AS reviews,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM watch_logs l) AS logs,
      (SELECT jsonb_agg(to_jsonb(l) ORDER BY quote_id, user_id) FROM imported_quote_likes l) AS likes
  `)).rows[0];
  const prior = await snapshot();
  const { rows: originalWorks } = await pool.query(
    "SELECT work_id, source_url FROM work_sources ORDER BY work_id",
  );
  await assert.rejects(run("seed-scale"), /电影目录不完整/);
  await run("import");
  await run("import");
  assert.deepEqual(await snapshot(), prior);
  assert.deepEqual((await pool.query(
    "SELECT work_id, source_url FROM work_sources WHERE work_id = ANY($1) ORDER BY work_id",
    [originalWorks.map((row) => row.work_id)],
  )).rows, originalWorks);
  const catalogCheck = await pool.query(`
    SELECT count(DISTINCT s.work_id)::int AS films,
           count(DISTINCT q.work_id)::int AS with_comments,
           count(DISTINCT q.id)::int AS quotes
    FROM work_sources s LEFT JOIN imported_quotes q USING (work_id)
  `);
  assert.deepEqual(catalogCheck.rows[0], { films: 1000, with_comments: 254, quotes: 378 });
  await run("seed-scale");
  assert.match((await run("seed-scale")).stdout, /跳过/);
  const {
    rows: [counts],
  } =
    await pool.query(`WITH sim AS (SELECT id FROM users WHERE username LIKE 'sim_movie_%')
   SELECT (SELECT count(*)::int FROM works) films,(SELECT count(*)::int FROM sim) users,
     (SELECT count(*)::int FROM ratings WHERE user_id IN (SELECT id FROM sim)) ratings,
     (SELECT count(*)::int FROM watch_logs WHERE user_id IN (SELECT id FROM sim)) logs,
     (SELECT count(*)::int FROM follows WHERE follower_id IN (SELECT id FROM sim)) follows,
     (SELECT count(*)::int FROM collections WHERE owner_id IN (SELECT id FROM sim)) lists,
     (SELECT count(*)::int FROM imported_quotes) quotes,
     count(*)::int reviews,count(distinct work_id)::int coverage FROM reviews
     WHERE user_id IN (SELECT id FROM sim) AND body LIKE '【模拟短评】%'`);
  assert.deepEqual(counts, {
    films: 1000,
    users: 100,
    ratings: 5000,
    logs: 5000,
    follows: 300,
    lists: 50,
    quotes: 378,
    reviews: 2000,
    coverage: 1000,
  });
  // 不依赖统计视图，用原始评分独立计算每部电影的统计和全榜顺序。
  const films = new Map();
  for (const { id } of (await pool.query("SELECT id FROM works")).rows) {
    films.set(id, { id, sum: 0, count: 0, bins: [0, 0, 0, 0, 0] });
  }
  const raw = await pool.query("SELECT work_id, stars FROM ratings");
  for (const { work_id, stars } of raw.rows) {
    const film = films.get(work_id);
    film.sum += stars;
    film.count++;
    film.bins[stars - 1]++;
  }
  const stats = await pool.query("SELECT * FROM work_rating_stats");
  assert.equal(stats.rowCount, films.size);
  for (const row of stats.rows) {
    const { sum, count, bins } = films.get(row.work_id);
    assert.equal(row.rating_count, count);
    assert.deepEqual(row.star_counts, bins);
    // 用整数运算四舍五入到分，避免浮点数在半分处向下舍入。
    const mean = count ? Math.floor((200 * sum + count) / (2 * count)) / 100 : null;
    assert.equal(row.average_rating, mean);
  }
  const expected = [...films.values()]
    .filter((film) => film.count)
    .sort((a, b) =>
      b.sum * a.count - a.sum * b.count || b.count - a.count || a.id - b.id,
    );
  const ranking = (await request("/ranking")).payload;
  assert.deepEqual(ranking.map((r) => r.id), expected.map((r) => r.id));

  const result = (await request("/search?q=李沧东")).payload;
  assert.equal(result.items[0].type, "person");
  assert.ok(result.items.some((i) => i.title === "燃烧"));
});

test("评分与来源日记必须在提交时同星，独立评分不受限制", async () => {
  const db = await pool.connect();
  try {
    const { rows: [user] } = await db.query(
      "INSERT INTO users(username,password_hash,nickname) VALUES ('source_test','unused','来源测试') RETURNING id",
    );
    const { rows: [log] } = await db.query(
      "INSERT INTO watch_logs(user_id,work_id,watched_on,stars) VALUES ($1,$2,current_date,5) RETURNING id",
      [user.id, work.id],
    );
    await db.query(
      "INSERT INTO ratings(user_id,work_id,watch_log_id,stars) VALUES ($1,$2,$3,5)",
      [user.id, work.id, log.id],
    );
    const updateLog = "UPDATE watch_logs SET stars=$2 WHERE id=$1";
    const updateRating = "UPDATE ratings SET stars=$2 WHERE watch_log_id=$1";
    for (const [sql, stars] of [[updateRating, 1], [updateLog, null]]) {
      await db.query("BEGIN");
      await db.query(sql, [log.id, stars]);
      await assert.rejects(db.query("COMMIT"), {
        code: "23503",
        constraint: "ratings_watch_stars_fk",
      });
    }
    await db.query("BEGIN");
    await db.query(updateLog, [log.id, 3]);
    await db.query(updateRating, [log.id, 3]);
    await db.query("COMMIT");
    const result = await db.query(
      "UPDATE ratings SET watch_log_id=NULL, stars=4 WHERE watch_log_id=$1 AND stars=3 RETURNING stars",
      [log.id],
    );
    assert.equal(result.rows[0].stars, 4);
    await db.query("DELETE FROM users WHERE id=$1", [user.id]);
  } catch (err) {
    await db.query("ROLLBACK");
    throw err;
  } finally {
    db.release();
  }
});
