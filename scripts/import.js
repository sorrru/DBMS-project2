import { createPool } from "../src/db.js";
import { importMovies } from "../src/import-movies.js";
import { readCatalog } from "./catalog-files.js";

const { movies, creditSnapshot } = await readCatalog();
const pool = createPool();

try {
  await importMovies(pool, movies, creditSnapshot);
  const textCount = movies.reduce((total, movie) => total + movie.reviews.length, 0);
  console.log(`导入完成：${movies.length} 部作品、${textCount} 条来源文本`);
} finally {
  await pool.end();
}
