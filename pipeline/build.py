"""Compile briefings, sources, connections and metrics into web/data/hindsight.js.

  python3 pipeline/build.py

The web app reads one file, so it works from disk, a static host or an artifact.
Adding a company = drop a JSON file in briefings/. Hand-written connections live in
data/connections.json; scouts write theirs to data/scouted/<company>.json and they
are merged here (dry runs only with --include-dry-runs).
"""
import json
import math
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import openalex as oa  # noqa: E402  (cached; only used for the corpus size)
CACHE = ROOT / "data" / "cache"
OUT = ROOT / "web" / "data" / "hindsight.js"

TYPE_LABELS = {
    "bottleneck": "Remove a bottleneck",
    "core": "Solve a core problem",
    "new_business": "New business line",
    "cross_portco": "Cross-portfolio",
}


def novelty(applied):
    if applied is None:
        return "Unmeasured"
    if applied == 0:
        return "Uncharted"
    if applied <= 25:
        return "Emerging"
    return "Established"


def load_scouted(include_dry_runs):
    files = sorted((ROOT / "data" / "scouted").glob("*.json"))
    if include_dry_runs:
        files += sorted((ROOT / "data" / "scouted" / "_dryrun").glob("*.json"))
    works, conns, runs = {}, [], {}
    for f in files:
        d = json.loads(f.read_text())
        works.update({k: w for k, w in d["works"].items() if w})
        conns += d["connections"]
        if d["runs"]:
            runs[d["company"]] = d["runs"][-1]
    return works, conns, runs


def main(include_dry_runs=False, public=False):
    topics = json.loads((CACHE / "topics.json").read_text())
    works = json.loads((CACHE / "works.json").read_text())
    metrics = json.loads((CACHE / "metrics.json").read_text())
    conns = json.loads((ROOT / "data" / "connections.json").read_text())["connections"]
    for c in conns:
        c["origin"] = "seed"
    s_works, s_conns, scout_runs = load_scouted(include_dry_runs)
    works.update(s_works)
    for c in s_conns:
        metrics[c["id"]] = c.pop("metrics", {})
    conns += s_conns
    companies = [json.loads(p.read_text()) for p in sorted((ROOT / "briefings").glob("*.json"))]

    # --- research map -------------------------------------------------------
    fields, field_domain, subfields = [], {}, []
    for t in topics:
        if t["field"] not in field_domain:
            field_domain[t["field"]] = t["domain"]
            fields.append(t["field"])
        if t["subfield"] not in subfields:
            subfields.append(t["subfield"])
    domains = sorted(set(field_domain.values()))
    fields.sort(key=lambda f: (domains.index(field_domain[f]), f))
    f_idx = {f: i for i, f in enumerate(fields)}
    s_idx = {s: i for i, s in enumerate(subfields)}
    t_idx = {}
    topic_rows = []
    for i, t in enumerate(topics):
        t_idx[t["id"]] = i
        topic_rows.append([t["name"], f_idx[t["field"]], s_idx[t["subfield"]],
                           round(math.log10(max(t["works"], 1)), 2)])

    # --- companies -------------------------------------------------------------
    comp = {c["id"]: c for c in companies}
    for c in companies:
        c["home_domain"] = field_domain.get(c["home_field"])
        c["n_connections"] = sum(1 for x in conns if x["company"] == c["id"] or c["id"] in x.get("partners", []))
        c["explored"] = c["n_connections"] > 0
    SECTORS = ["AI & Infrastructure", "Defense, Space & Energy", "Fintech", "Consumer, Commerce & Health"]
    companies.sort(key=lambda c: (not c["explored"], SECTORS.index(c.get("sector", SECTORS[-1])), c["name"].lower()))

    # --- works -----------------------------------------------------------------
    for k, w in works.items():
        w["topic_index"] = t_idx.get(w.get("topic_id"))

    def distance(company_id, w):
        c = comp[company_id]
        if w["field"] == c["home_field"]:
            return 1
        if w["domain"] == c["home_domain"]:
            return 2
        return 3

    # --- connections ---------------------------------------------------------
    people = {}
    out_conns = []
    for c in conns:
        m = metrics.get(c["id"], {})
        srcs = [works[k] for k in c["sources"] if k in works]
        if not srcs:
            continue
        dists = [distance(c["company"], w) for w in srcs]
        oldest = min(w["year"] for w in srcs)
        grounded = all(w["abstract"] for w in srcs)
        crit = c.get("critique")
        pre = c.get("preconditions", [])
        conn_people = []
        for w in srcs:
            authors = w["authors"]
            picks = [authors[0]] + ([authors[-1]] if len(authors) > 1 else [])
            for a in picks:
                person = people.setdefault(a["id"] or a["name"], {
                    "name": a["name"], "id": a["id"], "institutions": a["institutions"],
                    "works": [], "connections": []})
                if w["key"] not in person["works"]:
                    person["works"].append(w["key"])
                if c["id"] not in person["connections"]:
                    person["connections"].append(c["id"])
                conn_people.append({"name": a["name"], "id": a["id"],
                                    "institution": (a["institutions"] or [None])[0],
                                    "work": w["key"], "role": "First author" if a is authors[0] else "Senior author"})
        out_conns.append(dict(
            c,
            partners=c.get("partners", []),
            type_label=TYPE_LABELS[c["type"]],
            fields=sorted({w["field"] for w in srcs}),
            domains=sorted({w["domain"] for w in srcs}),
            distance=max(dists),
            oldest_year=oldest,
            metrics=m,
            applied=m.get("applied"),
            novelty=novelty(m.get("applied")),
            people=conn_people,
            ladder=[
                {"tier": "V1", "name": "Grounded", "state": "passed" if grounded else "partial",
                 "note": "Every source claim traced to its abstract." if grounded else
                 "Some sources have no abstract in OpenAlex; grounded in title and metadata."},
                {"tier": "V2", "name": "Preconditions", "state": "assessed",
                 "note": f"{sum(p[1]=='holds' for p in pre)} hold · {sum(p[1]=='open' for p in pre)} open · {sum(p[1]=='risk' for p in pre)} at risk. Assessed, not yet tested."},
                {"tier": "V3", "name": "Prior art", "state": "measured" if m.get("applied") is not None else "pending",
                 "note": f"{m.get('applied')} papers cite {'all these sources' if len(srcs) > 1 else 'this source'} and mention “{c.get('prior_art_query')}”."
                 if m.get("applied") is not None else "Not measured: the OpenAlex budget ran out during this run."},
                {"tier": "V3", "name": "Adversarial critique", "state": "passed" if crit else "pending",
                 "note": f"Survived a skeptical review. Strongest objection: {crit['objection']}" if crit else
                 "Written by hand for the demo; not yet reviewed by the critic."},
                {"tier": "V4", "name": "Executed check", "state": "pending", "note": "Not built yet."},
                {"tier": "H", "name": "Human review", "state": "pending", "note": "Fellow or founder sign-off."},
            ],
        ))

    used = {k for c in conns for k in c["sources"]}
    for k, w in works.items():
        w["connections"] = [c["id"] for c in conns if k in c["sources"]]
    works = {k: w for k, w in works.items() if w["connections"]}  # ship only papers a connection uses

    data = {
        "generated": date.today().isoformat(),
        "domains": domains,
        "sectors": SECTORS,
        "fields": [{"name": f, "domain": field_domain[f]} for f in fields],
        "subfields": subfields,
        "topics": topic_rows,
        "companies": companies,
        "works": works,
        "connections": out_conns,
        "scout_runs": scout_runs,
        "people": sorted(people.values(), key=lambda p: -len(p["connections"])),
        "counts": {
            "topics": len(topics), "fields": len(fields), "sources": len(used),
            "connections": len(out_conns), "companies": len(companies), "people": len(people),
            "scouted": sum(c["origin"] == "scout" for c in out_conns),
            "explored": sum(c["explored"] for c in companies),
            "citations_spanned": sum(works[k]["cited_by"] for k in used),
            "corpus_works": oa.get("/works", {"per-page": 1, "select": "id"})["meta"]["count"],
        },
    }
    out = OUT
    if public:
        # A copy for public hosting: the app files plus data without abstract text,
        # which belongs to the publishers. Each paper still links to its own page.
        import shutil
        dist = ROOT / "docs"  # GitHub Pages serves this folder
        shutil.rmtree(dist, ignore_errors=True)
        shutil.copytree(ROOT / "web", dist, ignore=shutil.ignore_patterns("data"))
        (dist / ".nojekyll").write_text("")
        for w in works.values():
            w["has_abstract"] = bool(w["abstract"])
            w["abstract"] = ""
        out = dist / "data" / "hindsight.js"
        out.parent.mkdir(parents=True)
    out.write_text("window.HINDSIGHT = " + json.dumps(data, separators=(",", ":")) + ";\n")
    print(f"wrote {out.relative_to(ROOT)} ({out.stat().st_size // 1024} KB): {data['counts']}")


if __name__ == "__main__":
    main(include_dry_runs="--include-dry-runs" in sys.argv, public="--public" in sys.argv)
