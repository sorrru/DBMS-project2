// Snapshot excerpts may end midway through the serialized list or escape.
export function cleanExcerpt(text) {
  if (!text.startsWith("['")) return text;
  const truncated = !text.endsWith("']");
  const body = text
    .slice(2)
    .replace(/(?:'\]|…)$/, "")
    .replace(/\\(?:[rn]|$)/g, " ")
    .replace(/\s+'$/, "")
    .replace(/\s+/g, " ")
    .trim();
  return truncated && !body.endsWith("…") ? body + "…" : body;
}

export function creditName(name) {
  return name.replace(/\s+(?:主(?:演)?|&n(?:b(?:s(?:p)?)?)?)?\.{3}$/, "");
}
