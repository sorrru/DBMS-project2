import { readFile } from "node:fs/promises";

async function readData(name) {
  return JSON.parse(
    await readFile(new URL(`../data/${name}.json`, import.meta.url), "utf8"),
  );
}

export async function readCatalog() {
  const [base, extended, quotes, creditSnapshot] = await Promise.all([
    readData("movies"),
    readData("extended"),
    readData("extended-comments"),
    readData("credit-snapshot"),
  ]);
  const movies = [
    ...base,
    ...extended.map((movie) => ({
      ...movie,
      reviews: [...movie.reviews, ...(quotes[movie.sourceUrl] ?? [])],
    })),
  ];
  if (base.length !== 200 || extended.length !== 800 ||
      new Set(movies.map((movie) => movie.sourceUrl)).size !== movies.length) {
    throw new Error("目录应包含 200 部基础电影与 800 部不重复的扩展电影");
  }
  return { movies, creditSnapshot };
}
