"""Scouts: search all of science on behalf of one portfolio company.

  .venv/bin/python pipeline/scout.py ramp
  .venv/bin/python pipeline/scout.py ramp --steer "underwriting and fraud" --lenses 4
  .venv/bin/python pipeline/scout.py ramp --dry-run      # no Claude calls, no OpenAlex spend

A scout is a fixed pipeline. Code decides the order; Claude does the thinking at
each stage in one structured call, so spend is bounded and every step is logged.

  1 profile   The company as assets, customers and economics, then field-neutral
              "lenses": needs and opportunities restated so research from any
              field can match them. Nobody tells it what the company needs.
  2 search    Each lens's search phrases against OpenAlex. Papers from the
              company's own field are dropped: its experts already read those.
  3 propose   Connections from the candidates, single papers or complementary
              combinations. For a combination missing a piece it names the
              piece, searches for it, and proposes again.
  4 measure   Prior art and co-citation for every proposal, counted in OpenAlex.
  5 critique  A separate skeptical pass that checks grounding and tries to kill
              each proposal.
  6 write     Survivors go to data/scouted/<company>.json; build.py merges them.

Claude: claude-opus-5-5 by default (HINDSIGHT_MODEL to change). Credentials come
from `ant auth login` or ANTHROPIC_API_KEY (environment or hindsight/.env).
OpenAlex: set OPENALEX_API_KEY for $1/day of searches instead of the shared $0.10.
"""
import argparse
import hashlib
import json
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "pipeline"))
import env  # noqa: E402
import openalex as oa  # noqa: E402
from fetch import slim_work  # noqa: E402

env.load()

MODEL = os.environ.get("HINDSIGHT_MODEL", "claude-opus-5-5")
# $ per million tokens: input, output, cache read, cache write (5 min)
PRICES = {
    "claude-opus-5-5": (4.0, 20.0, 0.20, 5.0),
    "claude-sonnet-5-5": (2.0, 10.0, 0.10, 2.5),
    "claude-haiku-5-5": (0.10, 0.50, 0.01, 0.125),
}
EFFORT = {"profile": "medium", "propose": "high", "critique": "high"}
OUT = ROOT / "data" / "scouted"
THIS_YEAR = date.today().year
PER_ANGLE = 8          # papers kept from each search
PER_LENS = 30          # candidates shown to Claude per lens
ABSTRACT_CHARS = 900


# ---------------------------------------------------------------------------
# prompts
# ---------------------------------------------------------------------------
SCOUT_SYSTEM = """You are a scout for Hindsight, a research tool used by investors at a venture firm.

Hindsight takes one portfolio company and searches research in every field for findings that could unlock something large for it: remove a bottleneck, solve a problem core to the business, or start a new line of business. The valuable connections are the ones the company's own experts would not make, because the research sits in a field they never read: a seismology model for payment fraud, a structural-engineering optimizer for garments.

How to work:
- Ground every claim about a paper in its title and abstract as given to you. Never attribute a result the abstract does not state. If you need an assumption, list it as a precondition.
- Prefer distant fields. A connection inside the company's home field is what its own team would find.
- Combinations are welcome when no single paper is enough, for example a material from one lab plus a manufacturing method from another. Say which piece covers which requirement.
- Be concrete about the mechanism: what in the source corresponds to what at the company. A shared structure, not a loose metaphor.
- Zero proposals is an acceptable answer. Never force a weak one.
- Write plainly for an investor. Gloss any technical term. No hype words."""

CRITIC_SYSTEM = """You are the skeptical reviewer for Hindsight, a research tool used by investors at a venture firm. Scouts propose connections between a portfolio company and research from distant fields. Your job is to stop weak ones from reaching the investors. Most proposals should not survive.

Kill a proposal when any of these is true:
- A claim about a source is not supported by that source's abstract as given.
- The mapping is a metaphor rather than a shared structure that would let the method or result actually transfer.
- A precondition the idea depends on clearly fails for this company.
- The company's own experts would find it trivial or obvious.
- The prior-art count shows the application is already well established and the proposal adds nothing new.

Score what survives honestly. Be specific in the objection: the single strongest reason it might fail."""


def profile_prompt(brief, n, steer, existing_lenses, existing_headlines):
    known = {k: brief[k] for k in ("name", "sector", "what_it_does", "how_it_makes_money", "customers", "assets") if brief.get(k)}
    return f"""Company briefing:
{json.dumps(known, indent=1)}

1. Model the company. Use the briefing and what you know about the company up to your training cutoff. State only what you are reasonably confident of; keep each field short.

2. Write {n} lenses. A lens restates something the company needs, or something it could do with assets it already has, as a field-neutral problem signature that research from any field could match. Don't assume you know what the company needs: range widely, including needs it may not have put into words. Mix kinds: bottlenecks, core problems, and new businesses built on assets it already holds.

For each lens write 3 to 5 search phrases (`angles`) in the vocabulary of distant fields that study the same structure, not the company's own vocabulary. Short phrases of 2 to 6 words work best for the search engine. Include at least one angle that looks for a complementary piece (a material, a method, a device, a dataset) a combination would need.

{"Already explored for this company (find different ground): " + "; ".join(existing_lenses) if existing_lenses else ""}
{"Connections already found (don't repeat them): " + "; ".join(existing_headlines) if existing_headlines else ""}
{"Steering from the investor, follow it: " + steer if steer else ""}"""


def candidates_block(cands):
    lines = []
    for k, w in cands.items():
        ab = (w.get("abstract") or "")[:ABSTRACT_CHARS]
        lines.append(f"[{k}] {w['title']} ({w['year']}; {w['field']} > {w['subfield']}; cited {w['cited_by']})\n{ab}")
    return "\n\n".join(lines)


def propose_prompt(company, lens, cands, steer, drafts=None):
    head = f"""Lens: {lens['name']}
Problem signature: {lens['signature']}
Kind: {lens['kind']}. Why it matters: {lens['why']}
{"Steering from the investor: " + steer if steer else ""}

Candidate papers, from fields outside {company['name']}'s home field ({company['home_field']}). Refer to them by the key in brackets.

{candidates_block(cands)}
"""
    if drafts is None:
        return head + f"""
Propose up to 3 connections between {company['name']} and these papers for this lens. Use 1 to 3 sources each. For a combination, list the requirements of the opportunity and which source (by key), or "company", covers each; use "missing" for a requirement nothing here covers.

If a promising combination is missing a piece, add it to `missing` (at most 2) with a short search query that would find it. Otherwise leave `missing` empty.

Field notes:
- headline: what the company does with it, present tense, under 16 words, e.g. "Stripe forecasts card-testing waves the way seismologists forecast aftershocks".
- summary: 3 to 5 sentences. The finding, how it maps, what it unlocks.
- prior_art_query: one or two words the company's application area would use in a paper, e.g. "fraud" or "garment". It is used to count papers that already apply these sources there.
- dispatch_year: the year a capable team could have it working, between {THIS_YEAR + 1} and {THIS_YEAR + 15}.
- experiment: the cheapest test that would show it works, sized for a few weeks.
- kill: the result that would prove it wrong."""
    return head + f"""
Your first-pass drafts for this lens are below. Some new candidates above were found for their missing pieces. Return the final proposals for this lens: complete, improve or drop drafts, and add at most one new one. Leave `missing` empty.

Drafts:
{json.dumps(drafts, indent=1)}"""


def critique_prompt(company, items):
    blocks = []
    for i, (p, works, m) in enumerate(items):
        srcs = "\n".join(f"  [{k}] {w['title']} ({w['year']}; {w['field']})\n  Abstract: {(w.get('abstract') or '(none)')[:ABSTRACT_CHARS]}" for k, w in works.items())
        blocks.append(f"""Proposal {i}
Headline: {p['headline']}
Type: {p['type']}. Horizon: {p['horizon']}.
Summary: {p['summary']}
Mapping: {"; ".join(f"{a} -> {b}" for a, b in ((x['source_concept'], x['company_concept']) for x in p['mapping']))}
Preconditions: {"; ".join(f"{x['text']} ({x['status']})" for x in p['preconditions'])}
Sources:
{srcs}
Prior art: {m.get('applied', 'unmeasured')} papers cite {'all these sources' if len(works) > 1 else 'this source'} and mention "{p['prior_art_query']}"{f"; cited together {m['co_cited']} times" if 'co_cited' in m else ''}.""")
    return f"""Company: {company['name']}. {company.get('what_it_does', '')}
Home field: {company['home_field']}

Review every proposal below. Return one review per proposal, using its number as `index`. Scores are 1 (low) to 5 (high).

{chr(10).join(blocks)}"""


# ---------------------------------------------------------------------------
# schemas (structured outputs: every object closed, every property required)
# ---------------------------------------------------------------------------
def obj(props):
    return {"type": "object", "additionalProperties": False, "required": list(props), "properties": props}


S = {"type": "string"}
STRS = {"type": "array", "items": S}
KIND = {"type": "string", "enum": ["bottleneck", "core", "new_business"]}
STATUS = {"type": "string", "enum": ["holds", "open", "risk"]}

PROFILE_SCHEMA = obj({
    "what_it_does": S, "how_it_makes_money": S, "customers": S, "assets": STRS,
    "lenses": {"type": "array", "items": obj({"name": S, "signature": S, "kind": KIND, "why": S, "angles": STRS})},
})
PROPOSAL = obj({
    "headline": S, "type": KIND, "sources": STRS,
    "roles": {"type": "array", "items": obj({"source": S, "role": S})},
    "summary": S,
    "mapping": {"type": "array", "items": obj({"source_concept": S, "company_concept": S})},
    "requirements": {"type": "array", "items": obj({"requirement": S, "covered_by": S})},
    "preconditions": {"type": "array", "items": obj({"text": S, "status": STATUS})},
    "experiment": S, "kill": S,
    "horizon": {"type": "string", "enum": ["now", "2-5y", "5-10y", "10y+"]},
    "dispatch_year": {"type": "integer"}, "prior_art_query": S,
})
PROPOSE_SCHEMA = obj({
    "proposals": {"type": "array", "items": PROPOSAL},
    "missing": {"type": "array", "items": obj({"for_headline": S, "need": S, "query": S})},
})
CRITIQUE_SCHEMA = obj({
    "reviews": {"type": "array", "items": obj({
        "index": {"type": "integer"}, "verdict": {"type": "string", "enum": ["keep", "kill"]},
        "grounded": {"type": "boolean"}, "grounding_note": S, "objection": S,
        "impact": {"type": "integer"}, "plausibility": {"type": "integer"}, "non_obviousness": {"type": "integer"},
    })},
})


# ---------------------------------------------------------------------------
# Claude
# ---------------------------------------------------------------------------
class Refused(RuntimeError):
    pass


class Claude:
    def __init__(self):
        import anthropic  # only needed for live runs
        self.client = anthropic.Anthropic(max_retries=3)
        self.usage = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "calls": 0}
        self.lock = threading.Lock()

    def ask(self, stage, system, prompt, schema):
        # Opus 5.5 always thinks; effort sets how hard. Fallbacks re-run a declined
        # request on a fallback model inside the same call.
        with self.client.beta.messages.stream(
            model=MODEL,
            max_tokens=32000,
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",
            system=system,
            messages=[{"role": "user", "content": prompt}],
            output_config={"effort": EFFORT[stage], "format": {"type": "json_schema", "schema": schema}},
            cache_control={"type": "ephemeral"},
        ) as stream:
            msg = stream.get_final_message()
        u = msg.usage
        with self.lock:
            self.usage["calls"] += 1
            self.usage["input"] += u.input_tokens or 0
            self.usage["output"] += u.output_tokens or 0
            self.usage["cache_read"] += getattr(u, "cache_read_input_tokens", 0) or 0
            self.usage["cache_write"] += getattr(u, "cache_creation_input_tokens", 0) or 0
        if msg.stop_reason == "refusal":
            raise Refused(f"{stage}: declined ({getattr(msg.stop_details, 'category', None)})")
        if msg.stop_reason == "max_tokens":
            raise RuntimeError(f"{stage}: ran out of output tokens")
        text = next(b.text for b in msg.content if b.type == "text")
        return json.loads(text)

    def cost(self):
        p = PRICES.get(MODEL, PRICES["claude-opus-5-5"])
        u = self.usage
        return round((u["input"] * p[0] + u["output"] * p[1] + u["cache_read"] * p[2] + u["cache_write"] * p[3]) / 1e6, 4)


class FakeClaude:
    """Dry run: deterministic stand-ins with the same shapes, so the whole pipeline,
    the build and the app can be exercised without credentials or spend."""

    def __init__(self):
        self.usage = {"input": 0, "output": 0, "cache_read": 0, "cache_write": 0, "calls": 0}

    def cost(self):
        return 0.0

    def ask(self, stage, system, prompt, schema):
        self.usage["calls"] += 1
        time.sleep(0.3)
        if stage == "profile":
            return {"what_it_does": "", "how_it_makes_money": "", "customers": "", "assets": [],
                    "lenses": [{"name": f"Dry-run lens {i + 1}", "signature": "Placeholder signature.",
                                "kind": ["bottleneck", "core", "new_business"][i % 3], "why": "Placeholder.",
                                "angles": [a]} for i, a in enumerate(["point process bursts", "differential privacy", "topology optimization", "radiative cooling textile"])]}
        if stage == "propose":
            keys = re.findall(r"^\[([^\]]+)\]", prompt, re.M)[:2]
            if not keys:
                return {"proposals": [], "missing": []}
            return {"missing": [], "proposals": [{
                "headline": f"[Dry run] Placeholder connection from {len(keys)} paper(s)", "type": "core", "sources": keys,
                "roles": [{"source": k, "role": "Placeholder role"} for k in keys],
                "summary": "Dry-run output. No model was called; this checks the pipeline end to end.",
                "mapping": [{"source_concept": "Source idea", "company_concept": "Company problem"}],
                "requirements": [{"requirement": f"Piece {i + 1}", "covered_by": k} for i, k in enumerate(keys)] if len(keys) > 1 else [],
                "preconditions": [{"text": "Placeholder precondition", "status": "open"}],
                "experiment": "Placeholder.", "kill": "Placeholder.", "horizon": "2-5y",
                "dispatch_year": THIS_YEAR + 3, "prior_art_query": "placeholder"}]}
        if stage == "critique":
            n = len(re.findall(r"^Proposal \d+", prompt, re.M))
            return {"reviews": [{"index": i, "verdict": "keep", "grounded": True, "grounding_note": "Dry run.",
                                 "objection": "Dry run: no critic ran.", "impact": 3, "plausibility": 3, "non_obviousness": 3}
                                for i in range(n)]}
        raise ValueError(stage)


# ---------------------------------------------------------------------------
# research search
# ---------------------------------------------------------------------------
def wkey(openalex_id):
    return f"oa_{openalex_id}"


class Library:
    def __init__(self, dry_run, budget):
        self.dry_run = dry_run
        self.budget = budget
        self.exhausted = False
        self.works = {}
        self.lock = threading.Lock()
        oa.OFFLINE = dry_run
        if dry_run:
            self.local = {}
            for w in json.loads((ROOT / "data" / "cache" / "works.json").read_text()).values():
                self.local[wkey(w["openalex"])] = dict(w, key=wkey(w["openalex"]), group="scouted")

    def can_spend(self):
        if self.exhausted or oa.STATS["cost"] >= self.budget:
            self.exhausted = True
        return not self.exhausted

    def search(self, query, home_field):
        if self.dry_run:
            terms = set(re.findall(r"[a-z]{4,}", query.lower()))
            scored = sorted(self.local.values(), key=lambda w: -len(terms & set(re.findall(r"[a-z]{4,}", (w["title"] + " " + (w["abstract"] or "")).lower()))))
            hits = [w for w in scored[:PER_ANGLE] if terms & set(re.findall(r"[a-z]{4,}", (w["title"] + " " + (w["abstract"] or "")).lower()))]
        else:
            if not self.can_spend():
                return []
            try:
                data = oa.get("/works", {"search": query, "filter": "has_abstract:true,cited_by_count:>2",
                                         "per-page": 25, "select": oa.WORK_FIELDS})
            except oa.BudgetExhausted:
                self.exhausted = True
                return []
            hits = []
            for raw in data.get("results", []):
                if not raw.get("title") or not raw.get("primary_topic"):
                    continue
                w = slim_work(raw)
                w["key"], w["group"] = wkey(w["openalex"]), "scouted"
                hits.append(w)
        out = [w for w in hits if w.get("field") and w["field"] != home_field][:PER_ANGLE]
        with self.lock:
            for w in out:
                self.works[w["key"]] = w
        return out

    def count(self, expr):
        if self.dry_run or not self.can_spend():
            return None
        try:
            return oa.count(expr)
        except oa.BudgetExhausted:
            self.exhausted = True
            return None


# ---------------------------------------------------------------------------
# the run
# ---------------------------------------------------------------------------
def slug(s, n=6):
    words = [w for w in re.findall(r"[a-z0-9]+", s.lower()) if w not in {"the", "a", "an", "of", "to", "and", "with", "for", "its", "way", "in", "on"}]
    return "-".join(words[:n])


def clamp(v, lo, hi, default):
    try:
        return max(lo, min(hi, int(v)))
    except (TypeError, ValueError):
        return default


def load_brief(company_id):
    p = ROOT / "briefings" / f"{company_id}.json"
    if not p.exists():
        raise SystemExit(f"No briefing for '{company_id}'. Add briefings/{company_id}.json first.")
    return p, json.loads(p.read_text())


def existing_for(company_id):
    heads = [c["headline"] for c in json.loads((ROOT / "data" / "connections.json").read_text())["connections"]
             if c["company"] == company_id or company_id in c.get("partners", [])]
    f = OUT / f"{company_id}.json"
    lenses = []
    if f.exists():
        d = json.loads(f.read_text())
        heads += [c["headline"] for c in d["connections"]]
        lenses += [c["lens"] for c in d["connections"]]
    return lenses, heads


def run(company_id, steer="", n_lenses=6, dry_run=False, openalex_budget=0.25, on_event=None, workers=3):
    started = time.time()
    run_id = datetime.now().strftime("%Y%m%d-%H%M%S")
    log = []

    def emit(stage, text, **kw):
        ev = dict(t=round(time.time() - started, 1), stage=stage, text=text, **kw)
        log.append(ev)
        (on_event or (lambda e: print(f"[{e['t']:>6}s] {e['stage']:<9} {e['text']}", flush=True)))(ev)

    brief_path, brief = load_brief(company_id)
    claude = FakeClaude() if dry_run else Claude()
    lib = Library(dry_run, openalex_budget)
    oa_start = dict(oa.STATS)
    out_dir = OUT / "_dryrun" if dry_run else OUT
    emit("start", f"Scouting {brief['name']} with {'a dry run (no model, no spend)' if dry_run else MODEL}"
         + (f". Steering: {steer}" if steer else ""))

    # 1 profile ------------------------------------------------------------
    prior_lenses, prior_heads = existing_for(company_id)
    prior_lenses = sorted(set(prior_lenses + list(brief.get("lenses") or [])))
    emit("profile", "Modeling the company and writing lenses")
    prof = claude.ask("profile", SCOUT_SYSTEM, profile_prompt(brief, n_lenses, steer, prior_lenses, prior_heads), PROFILE_SCHEMA)
    lenses = prof["lenses"][:n_lenses]
    company = dict(brief, **{k: brief.get(k) or prof.get(k) for k in ("what_it_does", "how_it_makes_money", "customers", "assets")})
    for L in lenses:
        emit("profile", f"Lens: {L['name']}", kind=L["kind"])

    # 2 + 3 search and propose, lenses in parallel ---------------------------
    def explore(L):
        cands = {}
        for q in L["angles"][:5]:
            hits = lib.search(q, company["home_field"])
            for w in hits:
                cands.setdefault(w["key"], w)
            emit("search", f"“{q}”: {len(hits)} papers outside {company['home_field']}", lens=L["name"])
        cands = dict(list(cands.items())[:PER_LENS])
        if not cands:
            emit("propose", "No usable papers for this lens", lens=L["name"])
            return L, [], {}
        res = claude.ask("propose", SCOUT_SYSTEM, propose_prompt(company, L, cands, steer), PROPOSE_SCHEMA)
        if res["missing"]:
            for m in res["missing"][:2]:
                hits = lib.search(m["query"], company["home_field"])
                emit("combine", f"Looking for the missing piece ({m['need']}): {len(hits)} papers", lens=L["name"])
                for w in hits:
                    cands.setdefault(w["key"], w)
            res = claude.ask("propose", SCOUT_SYSTEM, propose_prompt(company, L, cands, steer, drafts=res["proposals"]), PROPOSE_SCHEMA)
        good = []
        for p in res["proposals"]:
            srcs = [k for k in dict.fromkeys(p["sources"]) if k in cands]
            if not srcs or len(srcs) < len(set(p["sources"])):
                emit("propose", f"Dropped (cites a paper it wasn't shown): {p['headline']}", lens=L["name"])
                continue
            p["sources"] = srcs
            good.append(p)
            emit("propose", p["headline"], lens=L["name"])
        return L, good, cands

    proposals, seen = [], set()
    with ThreadPoolExecutor(max_workers=1 if dry_run else workers) as pool:
        for L, ps, cands in pool.map(explore, lenses):
            for p in ps:
                sig = tuple(sorted(p["sources"]))
                if sig in seen:
                    continue
                seen.add(sig)
                proposals.append((L, p, {k: cands[k] for k in p["sources"]}))
    if lib.exhausted:
        emit("warn", "OpenAlex budget reached; continuing with what was found. Set OPENALEX_API_KEY for more.")

    # 4 measure -------------------------------------------------------------
    measured = []
    for L, p, works in proposals:
        q = re.sub(r"[^\w\s-]", " ", p["prior_art_query"]).strip() or company["name"]
        ids = [w["openalex"] for w in works.values()]
        m = {}
        prior = {k: lib.count(f"cites:{w['openalex']},title_and_abstract.search:{q}") for k, w in works.items()}
        if all(v is not None for v in prior.values()):
            m["prior_art"] = prior
        if len(ids) > 1:
            co = lib.count(",".join(f"cites:{i}" for i in ids))
            if co is not None:
                m["co_cited"] = co
            ap = lib.count(",".join(f"cites:{i}" for i in ids) + f",title_and_abstract.search:{q}")
        else:
            ap = prior[next(iter(works))]
        if ap is not None:
            m["applied"] = ap
        measured.append((L, p, works, m))
        emit("measure", f"{m.get('applied', '–')} prior applications: {p['headline']}")

    # 5 critique ------------------------------------------------------------
    kept = []
    if measured:
        emit("critique", f"Critic reviewing {len(measured)} proposals")
        reviews = claude.ask("critique", CRITIC_SYSTEM, critique_prompt(company, [(p, w, m) for _, p, w, m in measured]), CRITIQUE_SCHEMA)["reviews"]
        by_i = {r["index"]: r for r in reviews}
        for i, (L, p, works, m) in enumerate(measured):
            r = by_i.get(i)
            if not r or r["verdict"] != "keep" or not r["grounded"]:
                why = (r or {}).get("objection") or "no review returned"
                emit("critique", f"Killed: {p['headline']} ({why})", verdict="kill")
                continue
            emit("critique", f"Kept: {p['headline']}", verdict="keep")
            kept.append((L, p, works, m, r))

    # 6 write ---------------------------------------------------------------
    conns = []
    for L, p, works, m, r in kept:
        h = hashlib.sha1("|".join(sorted(p["sources"])).encode()).hexdigest()[:4]
        roles = {x["source"]: x["role"] for x in p["roles"] if x["source"] in works}
        reqs = [[x["requirement"], company_id if x["covered_by"] == "company" else x["covered_by"] if x["covered_by"] in works else "Still missing"]
                for x in p["requirements"]] if len(works) > 1 else None
        c = {
            "id": f"{company_id}-{slug(p['headline'])}-{h}", "company": company_id, "type": p["type"],
            "combination": len(works) > 1, "sources": p["sources"], "roles": roles,
            "dispatch_year": clamp(p["dispatch_year"], THIS_YEAR + 1, THIS_YEAR + 15, THIS_YEAR + 3),
            "headline": p["headline"], "lens": L["name"], "summary": p["summary"],
            "mapping": [[x["source_concept"], x["company_concept"]] for x in p["mapping"]],
            "preconditions": [[x["text"], x["status"]] for x in p["preconditions"]],
            "experiment": p["experiment"], "kill": p["kill"], "horizon": p["horizon"],
            "prior_art_query": p["prior_art_query"], "metrics": m,
            "origin": "dry-run" if dry_run else "scout", "run_id": run_id, "model": "dry-run" if dry_run else MODEL,
            "steer": steer, "critique": {
                "objection": r["objection"], "grounding": r["grounding_note"],
                "scores": {k: clamp(r[k], 1, 5, 3) for k in ("impact", "plausibility", "non_obviousness")}},
        }
        if reqs:
            c["requirements"] = reqs
        conns.append(c)

    out_dir.mkdir(parents=True, exist_ok=True)
    f = out_dir / f"{company_id}.json"
    doc = json.loads(f.read_text()) if f.exists() else {"company": company_id, "runs": [], "works": {}, "connections": []}
    for c in conns:
        for k in c["sources"]:
            doc["works"][k] = lib.works.get(k) or doc["works"].get(k)
    have = {tuple(sorted(c["sources"])) for c in doc["connections"]}
    doc["connections"] += [c for c in conns if tuple(sorted(c["sources"])) not in have]
    summary = {
        "run_id": run_id, "date": date.today().isoformat(), "model": "dry-run" if dry_run else MODEL, "steer": steer,
        "lenses": [L["name"] for L in lenses], "proposed": len(measured), "kept": len(conns),
        "claude": dict(claude.usage, cost_usd=claude.cost()),
        "openalex": {"requests": oa.STATS["requests"] - oa_start["requests"],
                     "cost_usd": round(oa.STATS["cost"] - oa_start["cost"], 4), "budget_hit": lib.exhausted},
        "seconds": round(time.time() - started),
    }
    doc["runs"].append(summary)
    f.write_text(json.dumps(doc, indent=1))
    (out_dir / "logs").mkdir(exist_ok=True)
    (out_dir / "logs" / f"{company_id}-{run_id}.json").write_text(json.dumps({"summary": summary, "events": log}, indent=1))

    # fill the briefing's empty fields from the profile, so the app can show them
    if not dry_run:
        changed = False
        for k in ("what_it_does", "how_it_makes_money", "customers", "assets"):
            if not brief.get(k) and prof.get(k):
                brief[k] = prof[k]
                changed = True
        names = list(brief.get("lenses") or [])
        for L in lenses:
            if L["name"] not in names:
                names.append(L["name"])
                changed = True
        if changed:
            brief["lenses"] = names
            brief["_profile_note"] = "Fields left empty in the briefing were filled by the scout from the model's knowledge."
            brief_path.write_text(json.dumps(brief, indent=2))

    emit("done", f"{len(conns)} kept of {len(measured)} proposed. Claude ${summary['claude']['cost_usd']:.2f} "
         f"({claude.usage['calls']} calls), OpenAlex ${summary['openalex']['cost_usd']:.3f} ({summary['openalex']['requests']} requests)",
         kept=len(conns), summary=summary)
    return summary


def main():
    ap = argparse.ArgumentParser(description="Run a scout for one portfolio company.")
    ap.add_argument("company", help="briefing id, e.g. ramp (see briefings/)")
    ap.add_argument("--steer", default="", help="free text that redirects where the scout looks")
    ap.add_argument("--lenses", type=int, default=6)
    ap.add_argument("--openalex-budget", type=float, default=0.25, help="max OpenAlex spend in USD for this run")
    ap.add_argument("--dry-run", action="store_true", help="no Claude calls and no OpenAlex spend")
    ap.add_argument("--no-build", action="store_true", help="don't rebuild web/data/hindsight.js afterwards")
    a = ap.parse_args()
    if not a.dry_run and not env.claude_credentials():
        raise SystemExit("No Claude credentials. Run `ant auth login`, or put ANTHROPIC_API_KEY in hindsight/.env.")
    run(a.company, a.steer, a.lenses, a.dry_run, a.openalex_budget)
    if not a.no_build:
        import build
        build.main(include_dry_runs=a.dry_run)


if __name__ == "__main__":
    main()
