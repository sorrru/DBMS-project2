function creditName(name) {
  return name.replace(/\s+主(?:演)?\.{3}$/, "");
}

function chineseName(name) {
  return name.match(/^(\p{Script=Han}\S*)\s+\p{Script=Latin}/u)?.[1] ?? name;
}

export function catalogCreditAliases(movies) {
  const namesByAlias = new Map();
  for (const { credits } of movies) {
    for (const { personKey, name } of credits) {
      if (personKey !== `credit:${name}`) continue;
      const cleanName = creditName(name);
      const alias = chineseName(cleanName);
      if (alias === cleanName) continue;
      const names = namesByAlias.get(alias) ?? new Set();
      names.add(cleanName);
      namesByAlias.set(alias, names);
    }
  }
  const aliases = new Map();
  for (const [alias, names] of namesByAlias) {
    if (names.size === 1) aliases.set(alias, [...names][0]);
  }
  return aliases;
}

export function catalogCredits(movie, snapshot, aliases) {
  const movieId = new URL(movie.sourceUrl).pathname.split("/")[2];
  const supplement = Object.hasOwn(snapshot, movieId) ? snapshot[movieId] : null;
  const seeds = supplement
    ? [
        ...movie.credits,
        ...supplement.actors.map((name) => ({ name, role: "actor" })),
        { name: supplement.screenwriter, role: "screenwriter" },
      ]
    : movie.credits;
  const credits = new Map();
  const replaced = [];
  for (const seed of seeds) {
    const { name, role, personKey } = seed;
    const usesNameKey = !personKey || personKey === `credit:${name}`;
    const cleanName = creditName(name);
    const displayName = usesNameKey
      ? (aliases.get(cleanName) ?? cleanName)
      : name;
    const key = usesNameKey ? `credit:${displayName}` : personKey;
    if (personKey && personKey !== key) replaced.push(seed);
    credits.set(JSON.stringify([key, role]), {
      personKey: key,
      name: displayName,
      role,
    });
  }
  return { credits: credits.values(), replaced };
}
