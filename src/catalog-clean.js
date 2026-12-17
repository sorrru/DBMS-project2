// The sample limit applies to the number of comments, never to their text.
export function readComments(page) {
  const comments = [];
  for (const row of page(".comment-item[data-cid]")) {
    const id = page(row).attr("data-cid");
    const content = page(row).find(".short").first().clone();
    content.find("br").replaceWith("\n");
    const excerpt = content.text().trim();
    const rating = page(row).find(".rating").attr("class") ?? "";
    const stars = rating.match(/\ballstar([1-5])0\b/)?.[1];
    if (/^\d+$/.test(id) && excerpt)
      comments.push({ id, excerpt, ...(stars && { stars: Number(stars) }) });
    if (comments.length === 2) break;
  }
  return comments;
}

export function creditName(name) {
  return name.replace(/\s+(?:主(?:演)?|&n(?:b(?:s(?:p)?)?)?)?\.{3}$/, "");
}
