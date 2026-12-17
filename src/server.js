import { createApp } from "./app.js";
import { createPool } from "./db.js";

const pool = createPool();
await pool.query("SELECT 1 FROM works LIMIT 1");
const port = Number(process.env.PORT ?? 3000);
const server = createApp(pool).listen(port, "127.0.0.1", () => {
  console.log(`mailboxd 已启动：http://127.0.0.1:${port}`);
});

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => server.close(() => pool.end()));
}
