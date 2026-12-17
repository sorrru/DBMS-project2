// The sample limit applies to the number of comments, never to their text.
export function readComments(page) {
  const comments = [];
  for (const row of page(".comment-item[data-cid]")) {
    const id = page(row).attr("data-cid");
    const content = page(row).find(".short").first().clone();
    content.find("br").replaceWith("\n");
    const excerpt = content.text().trim();
    if (/^\d+$/.test(id) && excerpt) comments.push({ id, excerpt });
    if (comments.length === 2) break;
  }
  return comments;
}

export function creditName(name) {
  return name.replace(/\s+(?:主(?:演)?|&n(?:b(?:s(?:p)?)?)?)?\.{3}$/, "");
}
