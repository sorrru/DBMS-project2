"""Read the pinned TOP250movie_douban tar.gz and keep one linked short comment per match."""
import json
import re
import sys
import tarfile
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
base = json.loads((DATA / "movies.json").read_text())
extended = json.loads((DATA / "extended.json").read_text())
targets = {movie["sourceUrl"] for movie in extended}
used = {review["sourceKey"] for movie in base for review in movie["reviews"]}
matched = {}

with tarfile.open(sys.argv[1], "r:gz") as archive:
    for member in archive:
        if not member.isfile() or not re.search(
            r"/douban_movie/data/movie_comment\d+\.json$", member.name
        ):
            continue
        with archive.extractfile(member) as stream:
            for line in stream:
                row = json.loads(line)
                movie_ids = row.get("movie_id") or []
                if len(movie_ids) != 1 or not re.fullmatch(r"cbtn-\d+", movie_ids[0]):
                    continue
                movie_id = movie_ids[0].removeprefix("cbtn-")
                url = f"https://movie.douban.com/subject/{movie_id}/"
                if url not in targets or url in matched or row.get("URL", "").rstrip("/") != url + "comments":
                    continue
                comment_id = row.get("comment_id")
                if not isinstance(comment_id, int) or comment_id <= 0:
                    continue
                key = f"douban-comment-{comment_id}"
                body = "".join(row.get("content") or []).strip()
                if key in used or not body or body.endswith(("...", "…")):
                    continue
                quote = dict(sourceKey=key, sourceUrl=f"https://movie.douban.com/comment/{comment_id}/",
                             kind="short_comment", body=body)
                star = re.match(r"allstar([1-5])0\b", row.get("star") or "")
                if star:
                    quote["stars"] = int(star[1])
                used.add(key)
                matched[url] = [quote]

(DATA / "extended-comments.json").write_text(
    json.dumps(matched, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
    encoding="utf-8",
)
print(f"{len(matched)}/{len(targets)} 额外电影匹配到公开短评")
