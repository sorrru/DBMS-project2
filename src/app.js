import { fileURLToPath } from "node:url";
import express from "express";
import { configureAuth } from "./auth.js";
import { configureCommunity } from "./community.js";
import { configureInsights } from "./insights.js";
import { HttpError } from "./http.js";
import { configureSearch } from "./search.js";
import { configureWatchLogs } from "./watch-logs.js";
import { configureWorks } from "./works.js";

const publicDir = fileURLToPath(new URL("../public/", import.meta.url));
const writeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export function createApp(pool) {
  const app = express();
  app.disable("x-powered-by");
  app.use(express.static(publicDir));
  const api = express.Router();

  api.use((req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const origin = req.get("origin");
    if (
      writeMethods.has(req.method) &&
      (req.get("sec-fetch-site") === "cross-site" ||
        (origin && origin !== `${req.protocol}://${req.get("host")}`))
    ) {
      throw new HttpError(403, "请求来源无效");
    }
    next();
  });
  api.use(express.json({ limit: "16kb" }));
  configureAuth(api, pool);
  configureWorks(api, pool);
  configureSearch(api, pool);
  configureWatchLogs(api, pool);
  configureCommunity(api, pool);
  configureInsights(api, pool);
  api.use((_req, _res) => {
    throw new HttpError(404, "接口不存在");
  });
  app.use("/api", api);

  app.use((error, _req, res, _next) => {
    if (error instanceof HttpError)
      return res.status(error.status).json({ error: error.message });
    if (error.code === "23505")
      return res.status(409).json({ error: "记录已存在" });
    if (error.code === "23503")
      return res.status(404).json({ error: "关联记录不存在" });
    if (error.constraint === "review_likes_no_self_like")
      return res.status(400).json({ error: "只能给他人的短评点赞" });
    if (
      error.code === "23514" ||
      error.code === "22021" ||
      error.type === "entity.parse.failed"
    ) {
      return res.status(400).json({ error: "输入无效" });
    }
    if (error.type === "entity.too.large")
      return res.status(413).json({ error: "请求内容过长" });
    console.error(error);
    return res.status(500).json({ error: "服务器错误" });
  });

  return app;
}
