import { readFile } from "node:fs/promises";
import { createPool } from "../src/db.js";
import { importMovies } from "../src/import-movies.js";

const input = new URL("../data/movies.json", import.meta.url);
const movies = JSON.parse(await readFile(input, "utf8"));
const creditSnapshot = JSON.parse(
  await readFile(new URL("../data/credit-snapshot.json", import.meta.url), "utf8"),
);
const pool = createPool();

try {
  await importMovies(pool, movies, creditSnapshot);
  console.log(
    `导入完成：${movies.length} 部作品、${movies.reduce((total, movie) => total + movie.reviews.length, 0)} 条来源文本`,
  );
} finally {
  await pool.end();
}
