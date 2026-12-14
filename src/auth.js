import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { cleanText, HttpError } from "./http.js";

const deriveKey = promisify(scrypt);
const validUsername = /^[a-z0-9_]{3,32}$/;
const sessionLifetime = 7 * 24 * 60 * 60 * 1000;
const cookieName = "douban_session";
const dummyPasswordHash = `${"0".repeat(32)}:${"0".repeat(128)}`;

export async function hashPassword(password) {
  const salt = randomBytes(16).toString("hex");
  const key = await deriveKey(password, salt, 64);
  return `${salt}:${key.toString("hex")}`;
}

export async function passwordMatches(password, passwordHash) {
  const [salt, expected] = passwordHash.split(":");
  const key = await deriveKey(password, salt, 64);
  return timingSafeEqual(key, Buffer.from(expected, "hex"));
}

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

function readSession(req) {
  const cookies = (req.headers.cookie ?? "")
    .split(";")
    .map((part) => part.trim());
  const token = cookies
    .find((part) => part.startsWith(`${cookieName}=`))
    ?.slice(cookieName.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? tokenHash(token) : null;
}

function credentials(body = {}) {
  const username = cleanText(body.username, "用户名", 32, 3).toLowerCase();
  if (!validUsername.test(username))
    throw new HttpError(400, "用户名只能使用英文字母、数字和下划线");
  const password = body.password;
  if (
    typeof password !== "string" ||
    password.length < 8 ||
    password.length > 128
  ) {
    throw new HttpError(400, "密码长度必须为 8–128 字符");
  }
  return { username, password };
}

const cookieOptions = { httpOnly: true, sameSite: "strict", path: "/" };

export function configureAuth(router, pool) {
  router.use(async (req, _res, next) => {
    req.sessionHash = readSession(req);
    if (req.sessionHash) {
      const {
        rows: [user],
      } = await pool.query(
        `SELECT u.id, u.username, u.nickname, u.created_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [req.sessionHash],
      );
      req.user = user;
    }
    next();
  });

  router.post("/auth/register", async (req, res) => {
    const { username, password } = credentials(req.body);
    const nickname = cleanText(req.body.nickname, "昵称", 60);
    const {
      rows: [user],
    } = await pool.query(
      `INSERT INTO users (username, password_hash, nickname) VALUES ($1, $2, $3)
       RETURNING id, username, nickname, created_at`,
      [username, await hashPassword(password), nickname],
    );
    res.status(201).json(user);
  });

  router.post("/auth/login", async (req, res) => {
    const { username, password } = credentials(req.body);
    const {
      rows: [account],
    } = await pool.query(
      "SELECT id, username, nickname, created_at, password_hash FROM users WHERE username = $1",
      [username],
    );
    const matches = await passwordMatches(
      password,
      account?.password_hash ?? dummyPasswordHash,
    );
    if (!matches || !account) {
      throw new HttpError(401, "用户名或密码错误");
    }

    const token = randomBytes(32).toString("hex");
    await pool.query(
      `WITH expired AS (
          DELETE FROM sessions WHERE expires_at <= now() OR token_hash = $4
       )
       INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
      [
        tokenHash(token),
        account.id,
        new Date(Date.now() + sessionLifetime),
        req.sessionHash,
      ],
    );
    res.cookie(cookieName, token, {
      ...cookieOptions,
      maxAge: sessionLifetime,
      secure: req.secure,
    });
    res.json({
      id: account.id,
      username: account.username,
      nickname: account.nickname,
      created_at: account.created_at,
    });
  });

  router.post("/auth/logout", async (req, res) => {
    if (req.sessionHash) {
      await pool.query("DELETE FROM sessions WHERE token_hash = $1", [
        req.sessionHash,
      ]);
    }
    res
      .clearCookie(cookieName, { ...cookieOptions, secure: req.secure })
      .sendStatus(204);
  });

  router.get("/auth/session", (req, res) => res.json(req.user ?? null));
}

export function requireUser(req, _res, next) {
  if (!req.user) throw new HttpError(401, "请先登录");
  next();
}
