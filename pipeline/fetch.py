"""Pull real data from OpenAlex into data/cache/.

  python3 pipeline/fetch.py topics    # the research map: every OpenAlex topic
  python3 pipeline/fetch.py sources   # resolve data/sources.json to OpenAlex works
  python3 pipeline/fetch.py metrics   # obscurity receipts for data/connections.json
"""
import json
import sys
from pathlib import Path

import openalex as oa

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / "data" / "cache"


def short(oa_id):
    return oa_id.rsplit("/", 1)[-1] if oa_id else None


def topics():
    out, page = [], 1
    while True:
        res = oa.topics_page(page)["results"]
        if not res:
            break
        for t in res:
            out.append({
                "id": short(t["id"]), "name": t["display_name"],
                "subfield": t["subfield"]["display_name"], "field": t["field"]["display_name"],
                "domain": t["domain"]["display_name"], "works": t.get("works_count", 0),
            })
        page += 1
    (CACHE / "topics.json").write_text(json.dumps(out))
    print(f"{len(out)} topics")


def slim_work(w):
    pt = w.get("primary_topic") or {}
    loc = (w.get("primary_location") or {}).get("source") or {}
    authors = []
    for a in w.get("authorships", [])[:12]:
        authors.append({
            "name": a["author"]["display_name"],
            "id": short(a["author"].get("id")),
            "position": a.get("author_position"),
            "institutions": [i["display_name"] for i in a.get("institutions", [])][:2],
        })
    return {
        "openalex": short(w["id"]), "doi": w.get("doi"), "title": w["title"],
        "year": w.get("publication_year"), "cited_by": w.get("cited_by_count", 0),
        "venue": loc.get("display_name"), "type": w.get("type"),
        "topic": pt.get("display_name"), "topic_id": short(pt.get("id")),
        "subfield": (pt.get("subfield") or {}).get("display_name"),
        "field": (pt.get("field") or {}).get("display_name"),
        "domain": (pt.get("domain") or {}).get("display_name"),
        "authors": authors, "abstract": oa.abstract(w),
    }


def sources():
    spec = json.loads((ROOT / "data" / "sources.json").read_text())
    out, misses = {}, []
    for group in ("connections", "lineage"):
        for s in spec[group]:
            w, score = oa.find_work(s.get("query", s["title"]), s.get("year"), s["title"])
            if not w or score < 0.8:
                misses.append((s["key"], score, w and w.get("title")))
                continue
            rec = slim_work(w)
            rec.update(key=s["key"], group=group, match=score)
            out[s["key"]] = rec
            print(f"  {s['key']:<14} {score:.2f}  {rec['year']}  {rec['field']}  ·  {rec['title'][:70]}")
    (CACHE / "works.json").write_text(json.dumps(out, indent=1))
    print(f"{len(out)} resolved, {len(misses)} missed")
    for m in misses:
        print("  MISS", m)


def metrics():
    """Obscurity receipts measured against the real literature.

    prior_art: works that cite a source AND mention the target application.
    co_cited:  works that cite every source of a combination together.
    """
    works = json.loads((CACHE / "works.json").read_text())
    conns = json.loads((ROOT / "data" / "connections.json").read_text())["connections"]
    out = {}
    for c in conns:
        ids = [works[k]["openalex"] for k in c["sources"] if k in works]
        m = {}
        q = c.get("prior_art_query")
        if q and ids:
            m["prior_art"] = {k: oa.count(f"cites:{works[k]['openalex']},title_and_abstract.search:{q}")
                              for k in c["sources"] if k in works}
        if len(ids) > 1:
            m["co_cited"] = oa.count(",".join(f"cites:{i}" for i in ids))
        # papers that already build on ALL the sources for this application: the closest prior art
        if q and ids:
            m["applied"] = (m["prior_art"][c["sources"][0]] if len(ids) == 1 else
                            oa.count(",".join(f"cites:{i}" for i in ids) + f",title_and_abstract.search:{q}"))
        out[c["id"]] = m
        print(f"  {c['id']:<28} {m}")
    (CACHE / "metrics.json").write_text(json.dumps(out, indent=1))


if __name__ == "__main__":
    {"topics": topics, "sources": sources, "metrics": metrics}[sys.argv[1]]()
