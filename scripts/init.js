import { readFile } from "node:fs/promises";
import { createPool } from "../src/db.js";

const pool = createPool();
try {
  const ddl = await readFile(new URL("../schema.sql", import.meta.url), "utf8");
  await pool.query(ddl);
  console.log("建表完成");
} finally {
  await pool.end();
}
