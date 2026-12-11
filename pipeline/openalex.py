"""OpenAlex connector.

Every response is cached on disk by URL, so re-running the pipeline never
spends the API budget twice. Without an API key OpenAlex allows a small
shared daily budget; set OPENALEX_API_KEY to raise it.
"""
import hashlib
import json
import os
import re
import time
import urllib.parse
import urllib.request
from difflib import SequenceMatcher
from pathlib import Path

BASE = "https://api.openalex.org"
CACHE = Path(__file__).resolve().parent.parent / "data" / "cache" / "http"
CACHE.mkdir(parents=True, exist_ok=True)

WORK_FIELDS = ",".join([
    "id", "doi", "title", "publication_year", "cited_by_count", "type",
    "authorships", "primary_topic", "primary_location", "abstract_inverted_index",
])


class BudgetExhausted(RuntimeError):
    pass


class NotCached(RuntimeError):
    pass


# Spend since this process started (cache hits are free). OFFLINE serves the cache only.
STATS = {"requests": 0, "cost": 0.0}
OFFLINE = False


def get(path, params):
    key = os.environ.get("OPENALEX_API_KEY")
    if key:
        params = dict(params, api_key=key)
    url = f"{BASE}{path}?{urllib.parse.urlencode(params, safe=':,|')}"
    cache_id = hashlib.sha1(url.replace(f"api_key={key}", "") .encode() if key else url.encode()).hexdigest()
    cached = CACHE / f"{cache_id}.json"
    if cached.exists():
        return json.loads(cached.read_text())
    if OFFLINE:
        raise NotCached(url)
    req = urllib.request.Request(url, headers={"User-Agent": "hindsight-prototype/0.1"})
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                data = json.loads(r.read())
            break
        except urllib.error.HTTPError as e:
            if e.code in (402, 429):
                raise BudgetExhausted(f"OpenAlex budget or rate limit hit ({e.code}). Set OPENALEX_API_KEY or retry tomorrow.")
            if attempt == 2:
                raise
            time.sleep(2 * (attempt + 1))
    cached.write_text(json.dumps(data))
    STATS["requests"] += 1
    STATS["cost"] += (data.get("meta") or {}).get("cost_usd") or 0.0
    time.sleep(0.15)
    return data


def _clean(title):
    return re.sub(r"[^0-9A-Za-zÀ-ɏ ]+", " ", title).strip()


def _sim(a, b):
    return SequenceMatcher(None, _clean(a).lower(), _clean(b).lower()).ratio()


def find_work(query, year=None, title=None):
    """Resolve a known paper title to its OpenAlex record (best title match, year-checked)."""
    title = title or query
    data = get("/works", {"filter": f"title.search:{_clean(query)}", "per-page": 10, "select": WORK_FIELDS})
    best, best_score = None, 0.0
    for w in data.get("results", []):
        if not w.get("title"):
            continue
        s = _sim(title, w["title"])
        if year and w.get("publication_year") and abs(w["publication_year"] - year) > 2:
            s -= 0.3
        # among near-identical titles prefer the canonical, most-cited record
        s += min(w.get("cited_by_count", 0), 5000) / 5000 * 0.05
        if s > best_score:
            best, best_score = w, s
    return best, round(best_score, 3)


def count(filter_expr):
    data = get("/works", {"filter": filter_expr, "per-page": 1, "select": "id"})
    return data["meta"]["count"]


def topics_page(page):
    return get("/topics", {"per-page": 200, "page": page,
                           "select": "id,display_name,subfield,field,domain,works_count"})


def abstract(work):
    inv = work.get("abstract_inverted_index") or {}
    if not inv:
        return ""
    pos = {}
    for word, idxs in inv.items():
        for i in idxs:
            pos[i] = word
    return " ".join(pos[i] for i in sorted(pos))
