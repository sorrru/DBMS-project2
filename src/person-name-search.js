import { pinyin } from "pinyin-pro";

const alternateNames = new Map([
  // https://www.tfai.org.tw/zh/event/detail/2c95808281cd76af0181cdf21be70006
  ["stanley kubrick", ["史丹利·庫柏力克", "史丹利·库柏力克"]],
  // https://www.info.gov.hk/gia/general/201307/25/P201307240651.htm
  ["alfred hitchcock", ["阿弗列·希治閣", "阿弗列·希治阁"]],
  // https://www.tfai.org.tw/en/program/movieDetail/2c9680829428366a019526e07ff80208
  ["christopher nolan", ["克里斯多福諾蘭", "克里斯多福诺兰"]],
]);

function compactName(name) {
  return name.normalize("NFKC").replace(/[\p{P}\s]/gu, "");
}

function chineseNameParts(name) {
  const parts = name.split(/[·・‧•]+/u);
  return new Set([compactName(name), compactName(parts.at(-1))]);
}

function syllables(name) {
  return pinyin(name, { toneType: "none", type: "array", v: true });
}

function phoneticRank(name, query, querySounds) {
  const characters = [...name];
  if (characters.length !== query.length || characters.length < 3) return null;
  if (characters.every((character, index) => character === query[index])) return null;

  const sounds = syllables(name);
  if (sounds.length !== querySounds.length) return null;
  const soundDifferences = sounds.filter((sound, index) => sound !== querySounds[index]).length;
  if (soundDifferences === 0) return 3;

  // One different syllable is only useful with enough unchanged characters as anchors.
  const sharedCharacters = characters.filter((character, index) => character === query[index]).length;
  return characters.length >= 4 && soundDifferences === 1 && sharedCharacters >= 2
    ? 4
    : null;
}

export async function matchPersonNames(pool, query) {
  const compact = compactName(query);
  if (!/^\p{Script=Han}{3,24}$/u.test(compact)) return [];
  const characters = [...compact];
  const querySounds = syllables(compact);
  const { rows } = await pool.query("SELECT id, name FROM people p WHERE EXISTS (SELECT FROM work_credits wc WHERE wc.person_id = p.id)");
  const matches = [];
  for (const person of rows) {
    const name = person.name.match(/^([\p{Script=Han}·・‧•]+)(?:\s+([A-Za-z].*))?$/u);
    if (!name) continue;
    const [, chinese, roman] = name;
    const aliases = alternateNames.get(roman?.toLowerCase()) ?? [];
    const aliasParts = new Set(aliases.flatMap((alias) => [...chineseNameParts(alias)]));
    if (aliasParts.has(compact)) {
      matches.push({ id: person.id, rank: 1 });
      continue;
    }

    let bestRank = null;
    for (const candidate of [...chineseNameParts(chinese), ...aliasParts]) {
      const rank = phoneticRank(candidate, characters, querySounds);
      if (rank !== null) bestRank = bestRank === null ? rank : Math.min(bestRank, rank);
    }
    if (bestRank !== null) matches.push({ id: person.id, rank: bestRank });
  }
  return matches;
}
