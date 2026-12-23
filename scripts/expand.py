"""Build the extended movie catalog from the 2025 Douban Movie Dataset."""
import csv
import hashlib
import json
import re
import sys
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data"
SOURCE = "https://github.com/dengfuping/douban-movies-spider/blob/main/data/douban_all_movies.csv"
path = Path(sys.argv[1])
if hashlib.sha256(path.read_bytes()).hexdigest() != "2b7c2344de55f13c070513a841232a4827c807cf73820ac7b7e316b7513c934f":
    raise ValueError("CSV 快照版本不同，请先复核字段与数据来源")
base = json.loads((DATA / "movies.json").read_text())
seen = {movie["sourceUrl"] for movie in base}
titles = {(m["title"], m["releaseYear"]) for m in base}
with path.open(encoding="utf-8-sig", newline="") as stream:
    rows = list(csv.DictReader(stream))


def parts(value):
    return list(dict.fromkeys(s.strip() for s in value.split(",") if s.strip()))


extra = []
for row in sorted(rows, key=lambda r: -int(r["total_ratings"])):
    url = row["link"]
    if url in seen or not all(row[k] for k in (
        "summary", "genres", "release_date", "screenwriters", "directors", "actors"
    )):
        continue
    if url != f"https://movie.douban.com/subject/{row['movie_id']}/":
        continue
    title = row["title"].strip()
    year = int(row["release_date"][:4])
    if (title, year) in titles or len(parts(row["actors"])) < 4:
        continue
    synopsis = re.sub(r"\s+", " ", row["summary"]).strip()
    if len(synopsis) < 25 or float(row["rating"]) <= 0:
        continue
    end = synopsis.find("。", 18, 88)
    synopsis = synopsis[:end+1] if end >= 0 else synopsis[:88] + ("…" if len(synopsis)>88 else "")
    credits = [
        {"role": role, "name": name, "personKey": "credit:" + name}
        for key, role in (("directors", "director"), ("actors", "actor"), ("screenwriters", "screenwriter"))
        for name in parts(row[key])
    ]
    if any(re.search(r'\.\.\.|&\w+;|…', c["name"]) for c in credits):
        continue
    extra.append(dict(title=title, sourceUrl=url, releaseYear=year, tags=parts(row["genres"]),
        sourceRating=float(row["rating"]), sourceRatingCount=int(row["total_ratings"]),
        collectedOn="2026-12-17", synopsis=synopsis, synopsisOrigin=SOURCE, credits=credits, reviews=[]))
    seen.add(url)
    titles.add((title, year))
    if len(seen) == 1000:
        break

if len(extra) != 800:
    raise ValueError("可用电影不足 800 部")
(DATA / "extended.json").write_text(json.dumps(extra, ensure_ascii=False, indent=2)+"\n")
