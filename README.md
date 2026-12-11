# Hindsight

Hindsight takes each portfolio company and searches research in every field for findings that could remove a bottleneck, solve a core problem or start a new business line, including combinations of results from labs that have never worked together. Each connection comes with the papers behind it, a measure of how unexplored it is, a first experiment and the researchers to meet.

## Run it

```bash
python3 -m venv .venv && .venv/bin/pip install anthropic   # once
.venv/bin/python pipeline/serve.py                          # then open http://localhost:8765
```

Three tabs: **Sky** (every research topic in OpenAlex, with the portfolio's connections drawn across it), **Connections** (filter, inspect and trace each connection to its papers and people, and run scouts), **About**.

## Scouts

A scout explores all of science for one company. Start one from the **Run a scout** panel at the bottom of the Connections filters (or **Run scout** on any company in the Companies tab), or from the command line:

```bash
.venv/bin/python pipeline/scout.py ramp
.venv/bin/python pipeline/scout.py ramp --steer "new business lines from its spend data" --lenses 4
.venv/bin/python pipeline/scout.py ramp --dry-run     # placeholder output, no Claude calls, no spend
```

What it does, in order (each step is one structured Claude call or a set of OpenAlex queries):

1. **Profile**: the company as assets, customers and economics, then field-neutral *lenses*: needs and opportunities restated so research from any field can match them. Lenses already explored are passed in, so each run covers new ground.
2. **Search**: each lens's search phrases against OpenAlex. Papers from the company's own field are dropped.
3. **Propose**: connections from the candidates, single papers or combinations. When a combination is missing a piece, the scout names it, searches for it and proposes again.
4. **Measure**: prior art and co-citation, counted in OpenAlex.
5. **Critique**: a separate skeptical review checks each claim against the abstracts and kills what doesn't hold up.
6. **Write**: survivors go to `data/scouted/<company>.json`; the app's data rebuilds automatically. Empty briefing fields are filled from the profile.

Steering text goes into every stage. Run logs, with token and OpenAlex spend, are in `data/scouted/logs/`.

**Credentials.** Claude: run `ant auth login` (install with `brew install anthropics/tap/ant`), or put `ANTHROPIC_API_KEY=...` in `hindsight/.env`. OpenAlex: get a free key at https://openalex.org/settings/api and put `OPENALEX_API_KEY=...` in `hindsight/.env`. Without it, searches share a $0.10/day budget with everyone on your network, enough for about one scout run. Restart the server after changing `.env`.

**Cost.** Claude Opus 5.5 by default (`HINDSIGHT_MODEL` to change). A 4–6 lens run makes about 8–14 Claude calls; expect roughly $1–3 and 5–10 minutes. The run log records the actual amount. OpenAlex spend is about $0.05–0.10 per run and capped at $0.25 (`--openalex-budget`).

## Publish

The public site is a static copy in `docs/`, served by GitHub Pages. It leaves out the papers' abstract text (it links to each paper instead) and has no scout panel controls.

```bash
.venv/bin/python pipeline/build.py --public   # rebuild docs/
git add docs && git commit -m "Update site" && git push
```

## Data pipeline

```bash
python3 pipeline/fetch.py topics    # 4,516 OpenAlex topics: the research map
python3 pipeline/fetch.py sources   # resolve data/sources.json to OpenAlex records
python3 pipeline/fetch.py metrics   # obscurity receipts for the hand-written connections
python3 pipeline/build.py           # compile everything into web/data/hindsight.js
```

Every OpenAlex response is cached in `data/cache/http/`, so re-runs are free. The cache and `works.json` hold publishers' abstracts, so they are not committed: after a fresh clone run `fetch.py sources`, then `build.py`.

## Extend it

- **New company:** add a JSON file to `briefings/` with `id`, `name`, `sector` (one of the four in `build.py`), `what_it_does` and `home_field` (an OpenAlex field name). The rest can stay empty; the first scout run fills it in. A company counts as explored once a connection names it.
- **New paper for a hand-written connection:** add it to `data/sources.json`, then `fetch.py sources`.
- **New hand-written connection:** append a record to `data/connections.json`, then `fetch.py metrics` and `build.py`.

## What's real

Real: the topic map, every paper's metadata, authors and institutions, the prior-art and co-citation counts, and everything a scout writes (its papers come from OpenAlex searches, and a critic checks its claims against their abstracts). From your portfolio briefing (Dec 2026): the 39 companies, their sectors and one-line descriptions. Written by hand for the demo: the detailed briefings for 7 companies and the 20 seed connections. Not built yet: executed checks (running a small experiment), cross-portfolio scouting, and sources beyond OpenAlex (patents, preprints, tech-transfer listings).
