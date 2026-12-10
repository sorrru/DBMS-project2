import { readFile } from "node:fs/promises";
import { createPool } from "../src/db.js";

const pool = createPool();
try {
  const {
    rows: [version],
  } = await pool.query(
    `SELECT to_regclass('works') IS NOT NULL AS initialized,
            to_regclass('work_sources') IS NOT NULL AS normalized,
            EXISTS (
              SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('watch_logs')
              AND attname = 'stars' AND NOT attisdropped
            ) AS unified_watch_entries`,
  );
  if (!version.initialized) throw new Error("空库请先使用 npm run db:init");

  const migrations = [];
  if (!version.normalized) migrations.push("002_normalize_catalog.sql");
  if (!version.unified_watch_entries)
    migrations.push("003_unified_watch_entries.sql");

  for (const file of migrations) {
    const sql = await readFile(
      new URL(`../migrations/${file}`, import.meta.url),
      "utf8",
    );
    await pool.query(sql);
    console.log(`已应用 ${file}`);
  }
  if (!migrations.length) console.log("数据库已是最新结构");
} finally {
  await pool.end();
}
