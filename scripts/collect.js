import { readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { creditName, readComments } from "../src/catalog-clean.js";
import { load } from "cheerio";

const topUrl = "https://movie.douban.com/top250";
const count = 200;
const pageSize = 25;
const dataFile = (name) => new URL(`../data/${name}`, import.meta.url);
const browserSamples = JSON.parse(
  await readFile(dataFile("browser-samples.json"), "utf8"),
);
const catalogSupplements = JSON.parse(
  await readFile(dataFile("catalog-supplements.json"), "utf8"),
);

const [savedPath, date, savedDetails] = process.argv.slice(2);
if (savedPath && (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date))) {
  throw new Error("使用榜单 HTML 时，须同时传入采集日期 YYYY-MM-DD");
}
const collectedOn =
  date ??
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Shanghai",
  }).format(new Date());

async function getPage(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!response.ok) throw new Error(`${url} 返回 HTTP ${response.status}`);
  const html = await response.text();
  const page = load(html);
  if (page("form#sec").length) throw new Error(`${url} 返回访问验证页`);
  return page;
}

function normalized(value) {
  return value.replace(/\s+/g, " ").trim();
}

function readCatalogItem($, card, pageUrl) {
  const item = $(card);
  const sourceUrl = item.find(".hd a").attr("href");
  const id = sourceUrl?.match(
    /^https:\/\/movie\.douban\.com\/subject\/(\d+)\/$/,
  )?.[1];
  const title = normalized(item.find(".hd .title").first().text());
  const infoLines = item
    .find(".bd p")
    .first()
    .html()
    ?.split(/<br\s*\/?\s*>/i)
    .map((part) => normalized(load(part).text()));
  const directors =
    infoLines?.[0]
      ?.match(/导演[:：]\s*(.+?)(?=\s+主演[:：]|$)/)?.[1]
      ?.split(/\s*\/\s*/)
      .map(normalized)
      .filter(Boolean) ?? [];
  const actorPreview = infoLines?.[0]?.match(
    /主演[:：]\s*([^/…]+?)(?:\s*\/|\.\.\.|…|$)/,
  )?.[1];
  const year = infoLines?.[1]?.match(/^\d{4}(?=\D|$)/)?.[0];
  const genres = infoLines?.[1]?.split(/\s*\/\s*/).at(-1);
  const rating = Number(item.find(".rating_num").text());
  const ratingCount = item
    .find(".rating_num")
    .parent()
    .text()
    .match(/(\d+)\s*人评价/)?.[1];
  if (
    !id ||
    !title ||
    !/^\d{4}$/.test(year ?? "") ||
    !genres ||
    !rating ||
    !ratingCount
  ) {
    throw new Error(`榜单字段解析失败：${title || pageUrl}`);
  }

  return {
    id,
    title,
    sourceUrl,
    directors,
    actorPreview: normalized(actorPreview ?? ""),
    releaseYear: Number(year),
    tags: [...new Set(genres.split(/\s+/))],
    sourceRating: rating,
    sourceRatingCount: Number(ratingCount),
    collectedOn,
    quote: normalized(item.find(".quote").text()),
    pageUrl,
  };
}

async function localPage(filename) {
  if (!savedDetails) return null;
  try {
    return load(await readFile(join(savedDetails, filename), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

function shortComment({ id, excerpt, stars }) {
  return {
    sourceKey: `douban-comment-${id}`,
    sourceUrl: `https://movie.douban.com/comment/${id}/`,
    kind: "short_comment",
    body: excerpt.trim(),
    ...(stars && { stars }),
  };
}

async function enrich({
  id,
  directors,
  actorPreview,
  quote,
  pageUrl,
  ...work
}) {
  const browserSample = browserSamples[id];
  const supplement = catalogSupplements[id];
  if (!directors.length && supplement?.director)
    directors = [supplement.director];
  if (!directors.length) throw new Error(`缺少导演：${work.title}`);

  const detail = await localPage(`${id}.html`);
  const detailText = detail
    ? normalized(detail('[property="v:summary"]').first().text())
    : "";
  const synopsis =
    browserSample?.synopsis || detailText || supplement?.synopsis;
  if (!synopsis) throw new Error(`缺少具名来源的作品简介：${work.title}`);
  const firstActor = browserSample
    ? browserSample.leadActor || actorPreview
    : supplement?.leadActor || actorPreview;
  const credits = directors.map(creditName).map((name) => ({
    personKey: `credit:${name}`,
    name,
    role: "director",
  }));
  if (firstActor)
    credits.push({
      personKey: `credit:${firstActor}`,
      name: firstActor,
      role: "actor",
    });

  let reviews = (browserSample?.comments ?? supplement?.comments ?? []).map(
    shortComment,
  );
  const commentPage = await localPage(`${id}-comments.html`);
  if (commentPage) {
    // Keep verified source IDs and full texts if a page only shows a preview.
    const saved = new Map(reviews.map((r) => [r.sourceKey, r]));
    for (const review of readComments(commentPage).map(shortComment)) {
      const previous = saved.get(review.sourceKey);
      const merged =
        previous && previous.body.length >= review.body.length
          ? previous
          : review;
      const stars = review.stars ?? previous?.stars;
      saved.set(review.sourceKey, { ...merged, ...(stars && { stars }) });
    }
    reviews = [...saved.values()];
  }
  if (quote)
    reviews.push({
      sourceKey: `douban-top250-${id}`,
      sourceUrl: pageUrl,
      kind: "top250_quote",
      body: quote,
    });

  return {
    ...work,
    credits,
    synopsis,
    reviews,
    synopsisOrigin:
      browserSample?.synopsis || detailText
        ? work.sourceUrl
        : supplement.synopsisOrigin,
  };
}

const entries = new Map();
const isLegacyFile = savedPath && !(await stat(savedPath)).isDirectory();
for (
  let offset = 0;
  offset < (isLegacyFile ? pageSize : count);
  offset += pageSize
) {
  const pageUrl = `${topUrl}?start=${offset}`;
  if (!savedPath && offset) await delay(1200);
  const page = savedPath
    ? load(
        await readFile(
          isLegacyFile ? savedPath : join(savedPath, `top250-${offset}.html`),
          "utf8",
        ),
      )
    : await getPage(pageUrl);
  const cards = page(".grid_view .item");
  if (cards.length !== pageSize)
    throw new Error(`榜单分页未返回 ${pageSize} 部作品：${pageUrl}`);
  for (const card of cards) {
    const row = readCatalogItem(page, card, pageUrl);
    if (!isLegacyFile || browserSamples[row.id]) entries.set(row.id, row);
  }
}

const expected = isLegacyFile ? Object.keys(browserSamples).length : count;
if (entries.size !== expected)
  throw new Error(`得到 ${entries.size} 部不重复作品，预期 ${expected} 部`);
const movies = await Promise.all(Array.from(entries.values(), enrich));
const comments = movies
  .flatMap((movie) => movie.reviews)
  .filter((item) => item.kind === "short_comment");
const missingComments = movies.filter(
  (movie) => !movie.reviews.some((item) => item.kind === "short_comment"),
);
await writeFile(
  dataFile(isLegacyFile ? "movies-sample.json" : "movies.json"),
  JSON.stringify(movies, null, 2) + "\n",
);
console.log(
  `已保存 ${movies.length} 部电影，短评 ${comments.length} 条，暂无可核对短评的电影 ${missingComments.length} 部`,
);
if (missingComments.length)
  console.log(
    `待补短评：${missingComments.map((movie) => movie.title).join("、")}`,
  );
