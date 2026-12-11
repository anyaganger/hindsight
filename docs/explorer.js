/* Connections tab: filter and inspect every connection, and see exactly
   which papers, fields and people each one is built from. */
(function () {
  const { H, esc, fmt, shortName, srcLabel, workUrl, ownerLabel, HORIZON, shortField } = window.HS;
  const $ = (id) => document.getElementById(id);
  const S = {
    sub: "connections", q: "", companies: new Set(), types: new Set(), structure: new Set(),
    horizons: new Set(), novelty: new Set(), origin: new Set(), minDist: 1, sort: "obscure", selected: null,
  };
  const TYPES = [["bottleneck", "Bottleneck"], ["core", "Core problem"], ["new_business", "New business"], ["cross_portco", "Cross-portfolio"]];
  const STRUCT = [["single", "Single source"], ["combination", "Combination"]];
  const HZ = ["now", "2-5y", "5-10y", "10y+"];
  const NOV = ["Uncharted", "Emerging", "Established"];
  const NOV_RANK = { Uncharted: 0, Emerging: 1, Established: 2, Unmeasured: 3 };
  const ORIGIN = [["scout", "Scouts"], ["seed", "Hand-written"], ["dry-run", "Dry run"]].filter(([o]) => H.connections.some((c) => c.origin === o));
  const ORIGIN_LABEL = { scout: "Found by a scout", seed: "Hand-written for the demo", "dry-run": "Dry run · placeholder" };
  const YEAR = Number(H.generated.slice(0, 4));
  const companyNames = (c) => [c.company, ...(c.partners || [])].map((id) => shortName(H.companyById[id]));

  /* ---------- filters ---------- */
  const chips = (g, items, set) => items.map(([v, l]) =>
    `<button class="chip ${set.has(v) ? "on" : ""}" data-g="${g}" data-v="${esc(v)}">${esc(l)}</button>`).join("");

  function renderRail() {
    $("rail-filters").innerHTML = `
      <div class="rail-top"><span class="label">Filters</span><button class="btn" id="rail-done">Show ${H.connections.filter(matches).length} results</button></div>
      <div class="f-group"><input class="search" id="q" placeholder="Search headlines, papers, fields" value="${esc(S.q)}"></div>
      <div class="f-group"><span class="label">Company</span><div class="f-chips">${chips("companies", H.companies.filter((c) => c.explored).map((c) => [c.id, shortName(c)]), S.companies)}</div></div>
      ${ORIGIN.length > 1 ? `<div class="f-group"><span class="label">Found by</span><div class="f-chips">${chips("origin", ORIGIN, S.origin)}</div></div>` : ""}
      <div class="f-group"><span class="label">Opportunity</span><div class="f-chips">${chips("types", TYPES, S.types)}</div></div>
      <div class="f-group"><span class="label">Structure</span><div class="f-chips">${chips("structure", STRUCT, S.structure)}</div></div>
      <div class="f-group"><span class="label">Horizon</span><div class="f-chips">${chips("horizons", HZ.map((h) => [h, HORIZON[h]]), S.horizons)}</div></div>
      <div class="f-group"><span class="label">Novelty</span><div class="f-chips">${chips("novelty", NOV.map((x) => [x, x]), S.novelty)}</div></div>
      <div class="f-group"><span class="label">Field distance</span><div class="f-chips">${[[1, "Any"], [2, "Other fields"], [3, "Other domains"]]
        .map(([v, l]) => `<button class="chip ${S.minDist === v ? "on" : ""}" data-dist="${v}">${l}</button>`).join("")}</div></div>
      <div class="f-group"><button class="reset" id="reset">Clear filters</button></div>`;
  }

  $("rail-filters").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.id === "rail-done") { $("rail").classList.remove("open"); return; }
    if (b.id === "reset") {
      Object.assign(S, { q: "", minDist: 1 });
      ["companies", "types", "structure", "horizons", "novelty", "origin"].forEach((k) => S[k].clear());
    } else if (b.dataset.g) {
      const set = S[b.dataset.g];
      set.has(b.dataset.v) ? set.delete(b.dataset.v) : set.add(b.dataset.v);
    } else if (b.dataset.dist) {
      S.minDist = Number(b.dataset.dist);
    } else return;
    renderRail();
    renderList(true);
  });
  $("rail-filters").addEventListener("input", (e) => {
    if (e.target.id === "q") {
      S.q = e.target.value;
      renderList(true);
      $("rail-done").textContent = `Show ${H.connections.filter(matches).length} results`;
    }
  });

  function matches(c) {
    if (S.companies.size && ![c.company, ...(c.partners || [])].some((id) => S.companies.has(id))) return false;
    if (S.types.size && !S.types.has(c.type)) return false;
    if (S.structure.size && !S.structure.has(c.combination ? "combination" : "single")) return false;
    if (S.horizons.size && !S.horizons.has(c.horizon)) return false;
    if (S.novelty.size && !S.novelty.has(c.novelty)) return false;
    if (S.origin.size && !S.origin.has(c.origin)) return false;
    if (c.distance < S.minDist) return false;
    if (S.q.trim()) {
      const hay = [c.headline, c.summary, c.lens, ...c.fields, ...companyNames(c),
        ...c.sources.map((k) => (H.works[k] ? H.works[k].title + " " + H.works[k].authors.map((a) => a.name).join(" ") : ""))].join(" ").toLowerCase();
      if (!S.q.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w))) return false;
    }
    return true;
  }
  const SORTS = {
    obscure: ["Most obscure", (a, b) => NOV_RANK[a.novelty] - NOV_RANK[b.novelty] || b.distance - a.distance || a.oldest_year - b.oldest_year],
    oldest: ["Oldest source", (a, b) => a.oldest_year - b.oldest_year],
    horizon: ["Soonest", (a, b) => HZ.indexOf(a.horizon) - HZ.indexOf(b.horizon) || a.dispatch_year - b.dispatch_year],
    company: ["Company", (a, b) => a.company.localeCompare(b.company)],
  };

  /* ---------- list ---------- */
  const novTag = (c) => c.applied == null ? '<span class="tag ghost">Unmeasured</span>'
    : `<span class="tag ${c.novelty === "Uncharted" ? "solid" : c.novelty === "Established" ? "ghost" : ""}">${c.novelty} · ${c.applied} prior</span>`;

  function card(c) {
    return `<div class="card ${S.selected === c.id ? "on" : ""}" data-id="${c.id}">
      <div class="meta"><span class="label" style="color:#fff">${esc(companyNames(c).join(" × "))}</span>
        <span class="label">${esc(c.type_label)}</span><span class="label">${HORIZON[c.horizon]}</span></div>
      <h3>${esc(c.headline)}</h3>
      <div class="bridge"><b>${esc(c.fields.map(shortField).join(" + "))}</b> &rarr; ${esc(companyNames(c).join(" + "))}</div>
      <div class="receipt">${novTag(c)}<span class="tag">Source ${c.oldest_year}</span><span class="tag">Distance ${c.distance}/3</span>${c.combination ? '<span class="tag white">Combination</span>' : ""}${c.origin === "scout" ? '<span class="tag scout">Scout</span>' : c.origin === "dry-run" ? '<span class="tag ghost">Dry run</span>' : ""}</div>
    </div>`;
  }

  function renderList(keepSelection) {
    const list = H.connections.filter(matches).sort(SORTS[S.sort][1]);
    if (!keepSelection || !list.some((c) => c.id === S.selected)) {
      if (!S.selected || !list.some((c) => c.id === S.selected)) S.selected = list[0] ? list[0].id : S.selected;
    }
    const active = S.companies.size + S.types.size + S.structure.size + S.horizons.size + S.novelty.size + S.origin.size + (S.minDist > 1) + !!S.q.trim();
    $("list").innerHTML = `<div class="list-head"><button class="chip filters-toggle ${active ? "on" : ""}" id="filters-toggle">Filters${active ? " · " + active : ""}</button><span class="label">${list.length} of ${H.connections.length} connections</span>
        <select class="search" id="sort" style="width:auto;padding:7px 10px">${Object.entries(SORTS)
          .map(([k, [l]]) => `<option value="${k}" ${S.sort === k ? "selected" : ""}>${l}</option>`).join("")}</select></div>` +
      (list.map(card).join("") || '<div class="empty">No connections match. Loosen a filter.</div>');
    renderDetail(S.selected);
  }
  $("list").addEventListener("click", (e) => {
    if (e.target.id === "filters-toggle") { $("rail").classList.add("open"); $("rail").scrollTop = 0; return; }
    const el = e.target.closest(".card");
    if (!el) return;
    select(el.dataset.id);
  });
  $("list").addEventListener("change", (e) => {
    if (e.target.id === "sort") { S.sort = e.target.value; renderList(true); }
  });

  function select(id) {
    S.selected = id;
    document.querySelectorAll("#list .card").forEach((el) => el.classList.toggle("on", el.dataset.id === id));
    renderDetail(id);
    $("detail").classList.add("open");
    $("detail").scrollTop = 0;
    history.replaceState(null, "", `#connections/c/${id}`);
  }

  /* ---------- detail ---------- */
  function renderDetail(id) {
    const c = H.connById[id];
    const el = $("detail");
    if (!c) { el.innerHTML = '<div class="empty">Select a connection.</div>'; return; }
    const co = H.companyById[c.company];
    const srcs = c.sources.map((k) => H.works[k]).filter(Boolean);
    const many = srcs.length > 1;
    const m = c.metrics || {};

    const trail = `<div class="trail">
        <div class="srcs">${srcs.map((w) => `<div class="node"><span class="label">${esc(shortField(w.field))} · ${w.year}</span>${esc(srcLabel(w.key))}<br><span class="muted">${esc(c.roles[w.key] || "")}</span></div>`).join("")}</div>
        <div class="arrow"></div>
        <div class="node lens"><span class="label">Lens</span>${esc(c.lens)}</div>
        <div class="arrow"></div>
        <div class="node co"><span class="label">${c.partners.length ? "Companies" : "Company"}</span>${esc(companyNames(c).join(" × "))}</div>
      </div>`;

    const reqs = c.requirements ? `<div class="sec"><span class="label">How the pieces cover it</span>
        <table class="t"><tr><th>Requirement</th><th>Covered by</th></tr>${c.requirements.map(([r, by]) =>
          `<tr><td>${esc(r)}</td><td><span class="tag ${H.works[by] ? "white" : "solid"}">${esc(ownerLabel(by))}</span></td></tr>`).join("")}</table></div>` : "";

    const mapping = `<div class="sec"><span class="label">Concept mapping</span>
        <table class="t"><tr><th>In the source field</th><th>At ${esc(companyNames(c).join(" × "))}</th></tr>${c.mapping.map(([a, b]) =>
          `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("")}</table></div>`;

    const cited = srcs.reduce((s, w) => s + w.cited_by, 0);
    const receipt = `<div class="sec"><span class="label">Obscurity receipt · measured in OpenAlex</span>
      <div class="receipt-grid">
        <div><span class="label">Prior applications</span><b>${c.applied == null ? "–" : c.applied}</b><small>${c.applied == null ? "Not measured: the OpenAlex budget ran out during this run." : `papers cite ${many ? "all these sources" : "this source"} and mention &ldquo;${esc(c.prior_art_query)}&rdquo;. ${esc(c.novelty)}.`}</small></div>
        <div><span class="label">Oldest source</span><b>${c.oldest_year}</b><small>${YEAR - c.oldest_year} years in the literature.</small></div>
        <div><span class="label">Field distance</span><b>${c.distance}/3</b><small>${esc(c.fields.map(shortField).join(", "))} &rarr; ${esc(shortField(co.home_field))}${c.distance === 3 ? ", across domains" : c.distance === 2 ? ", same domain" : ", same field"}.</small></div>
        ${many
          ? `<div><span class="label">Cited together</span><b>${fmt(m.co_cited || 0)}</b><small>${m.co_cited ? "papers cite all of these sources together." : "These sources have never been cited together."}</small></div>`
          : `<div><span class="label">Total citations</span><b>${fmt(cited)}</b><small>Widely cited at home, barely applied here.</small></div>`}
      </div></div>`;

    const cr = c.critique;
    const critic = cr ? `<div class="sec"><span class="label">The critic&rsquo;s review</span>
      <div class="critic"><div class="scores">${[["impact", "Impact"], ["plausibility", "Plausibility"], ["non_obviousness", "Non-obvious"]]
        .map(([k, l]) => `<div><span class="label">${l}</span><b>${cr.scores[k]}<small>/5</small></b></div>`).join("")}</div>
        <div class="box"><span class="label">Strongest objection</span>${esc(cr.objection)}</div>
        <div class="box"><span class="label">Grounding check</span>${esc(cr.grounding)}</div></div></div>` : "";
    const ladder = `<div class="sec"><span class="label">Verification ladder</span><div class="ladder">${c.ladder.map((r) =>
      `<div class="rung"><span class="mono">${r.tier}</span><span>${esc(r.name)}</span><span class="state ${r.state}">${r.state}</span><small>${esc(r.note)}</small></div>`).join("")}</div></div>`;

    const pre = `<div class="sec"><span class="label">Preconditions</span><div class="pre">${c.preconditions.map(([p, s]) =>
      `<div><span class="dot ${s}">${s === "risk" ? "At risk" : s === "holds" ? "Holds" : "Open"}</span><span>${esc(p)}</span></div>`).join("")}</div></div>`;

    const next = `<div class="sec"><div class="two">
        <div class="box"><span class="label">First experiment</span>${esc(c.experiment)}</div>
        <div class="box"><span class="label">What would kill it</span>${esc(c.kill)}</div></div></div>`;

    const sources = `<div class="sec"><span class="label">Sources · where this is pulled from</span>${srcs.map((w) => {
      const names = w.authors.map((a) => a.name);
      return `<div class="src">
        <div class="role">${esc(c.roles[w.key] || "")}</div>
        <a class="title" href="${esc(workUrl(w))}" target="_blank" rel="noopener">${esc(w.title)}</a>
        <div class="by">${esc(names.slice(0, 6).join(", "))}${names.length > 6 ? " et al." : ""}<br>${esc(w.venue || "")} · ${w.year}</div>
        <div class="row"><span class="tag">${esc(w.domain)}</span><span class="tag">${esc(w.field)}</span><span class="tag">${esc(w.topic || "")}</span><span class="tag">${fmt(w.cited_by)} citations</span></div>
        ${w.abstract ? `<details class="abs"><summary>Abstract · what this is grounded in</summary><p>${esc(w.abstract)}</p></details>`
          : w.has_abstract ? `<div class="label" style="margin-top:12px">Grounded in its abstract · <a class="linkish" href="${esc(workUrl(w))}" target="_blank" rel="noopener">read it at the source</a></div>`
          : '<div class="label" style="margin-top:12px">No abstract in OpenAlex · grounded in title and metadata</div>'}
      </div>`;
    }).join("")}</div>`;

    const people = `<div class="sec"><span class="label">People to meet · affiliation at publication</span><div class="people">${c.people.map((p) =>
      `<a class="person" href="https://openalex.org/${esc(p.id)}" target="_blank" rel="noopener"><b>${esc(p.name)}</b>
        <small>${esc(p.role)} · ${esc(srcLabel(p.work))}${p.institution ? "<br>" + esc(p.institution) : ""}</small></a>`).join("")}</div></div>`;

    if (el.dataset.shown !== id) { el.scrollTop = 0; el.dataset.shown = id; }
    el.innerHTML = `<div class="d-inner"><button class="reset close-detail" onclick="this.closest('.detail').classList.remove('open')">&larr; Back to list</button>
      <div class="d-eyebrow"><span class="tag white">Dispatch · ${c.dispatch_year}</span><span class="label">${ORIGIN_LABEL[c.origin] || ""}${c.origin === "scout" ? ` · ${esc(c.run_id.slice(0, 4) + "-" + c.run_id.slice(4, 6) + "-" + c.run_id.slice(6, 8))}` : ""}</span>
        <span class="label">${esc(c.type_label)}</span><span class="label">${HORIZON[c.horizon]}</span>${c.combination ? '<span class="tag">Combination</span>' : ""}</div>
      <h2>${esc(c.headline)}</h2>
      <p class="lede">${esc(c.summary)}</p>
      ${c.steer ? `<div class="steered"><span class="label">Steered by</span>${esc(c.steer)}</div>` : ""}
      <div class="sec"><span class="label">The trail</span>${trail}</div>
      ${reqs}${mapping}${receipt}${critic}${ladder}${pre}${next}${sources}${people}</div>`;
  }

  /* ---------- sources / people / companies ---------- */
  function renderSources() {
    const keys = Object.keys(H.works).filter((k) => H.works[k].connections.length)
      .sort((a, b) => H.works[b].connections.length - H.works[a].connections.length || H.works[a].year - H.works[b].year);
    $("sub-sources").innerHTML = `<div class="wide-head"><span class="label">${keys.length} papers feeding ${H.connections.length} connections · every record from OpenAlex</span></div>
      <table class="big"><tr><th>Paper</th><th>Field</th><th class="num">Year</th><th class="num">Citations</th><th>Feeds</th></tr>${keys.map((k) => {
        const w = H.works[k];
        return `<tr class="row"><td data-label="Paper" style="max-width:520px"><a class="linkish" href="${esc(workUrl(w))}" target="_blank" rel="noopener">${esc(w.title)}</a>
            <div class="muted" style="font-size:12.5px;margin-top:4px">${esc(w.authors.slice(0, 3).map((a) => a.name).join(", "))}${w.authors.length > 3 ? " et al." : ""} · ${esc(w.venue || "")}</div></td>
          <td data-label="Field"><span class="muted">${esc(w.field)}</span><div class="label" style="margin-top:4px">${esc(w.domain)}</div></td>
          <td data-label="Year" class="num">${w.year}</td><td data-label="Citations" class="num">${fmt(w.cited_by)}</td>
          <td data-label="Feeds"><div class="uses">${w.connections.map((id) => `<a href="#connections/c/${id}">${esc(H.connById[id].headline)}</a>`).join("")}</div></td></tr>`;
      }).join("")}</table>`;
  }

  function renderPeople() {
    $("sub-people").innerHTML = `<div class="wide-head"><span class="label">${H.people.length} researchers · first and senior authors of every source · affiliation at publication</span></div>
      <table class="big"><tr><th>Researcher</th><th>Institution</th><th>Their work</th><th>Relevant to</th></tr>${H.people.map((p) =>
        `<tr class="row"><td data-label="Researcher"><a class="linkish" href="https://openalex.org/${esc(p.id)}" target="_blank" rel="noopener">${esc(p.name)}</a></td>
          <td data-label="Institution" class="muted">${esc((p.institutions || []).join(", ") || "—")}</td>
          <td data-label="Their work" class="muted">${p.works.map((k) => esc(srcLabel(k))).join(", ")}</td>
          <td data-label="Relevant to"><div class="uses">${p.connections.map((id) => `<a href="#connections/c/${id}">${esc(companyNames(H.connById[id]).join(" × "))}: ${esc(H.connById[id].lens)}</a>`).join("")}</div></td></tr>`).join("")}</table>`;
  }

  function renderCompanies() {
    const n = H.counts;
    $("sub-companies").innerHTML = `<div class="wide-head"><span class="label">${n.companies} portfolio companies · ${n.explored} explored · ${n.companies - n.explored} waiting for their scout</span></div>` +
      H.sectors.map((sector) => {
        const cs = H.companies.filter((c) => (c.sector || H.sectors[H.sectors.length - 1]) === sector);
        if (!cs.length) return "";
        return `<div class="sector"><div class="sector-head"><span class="label">${esc(sector)}</span><span class="label">${cs.filter((c) => c.explored).length} of ${cs.length} explored</span></div>
          <div class="companies">${cs.filter((c) => c.explored).map((c) => `<div class="company">
              <span class="label" style="margin-bottom:14px">${esc(c.home_field)}</span>
              <h3>${esc(c.name)}</h3><p>${esc(c.what_it_does)} ${esc(c.how_it_makes_money)}</p>
              <span class="label" style="margin-bottom:8px">Assets</span><ul>${c.assets.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
              <span class="label" style="margin-bottom:8px">Lenses explored</span><ul>${(c.lenses || []).map((a) => `<li>${esc(a)}</li>`).join("")}</ul>
              <div class="foot"><span class="label">${c.n_connections} connections</span><span class="foot-btns"><a class="btn ghost scout-only" href="#connections/scout/${c.id}">Scout again</a><a class="btn" href="#connections/company/${c.id}">View connections</a></span></div></div>`).join("")}</div>
          <div class="companies waiting-grid">${cs.filter((c) => !c.explored).map((c) => `<div class="company waiting">
              <h3>${esc(c.name)}</h3><p>${esc(c.what_it_does)}</p>
              <div class="foot"><span class="tag ghost">Scout not run yet</span><a class="btn scout-only" href="#connections/scout/${c.id}">Run scout</a></div></div>`).join("")}</div></div>`;
      }).join("");
  }

  /* ---------- sub-tabs + routing ---------- */
  function showSub(sub) {
    S.sub = sub;
    document.querySelectorAll("#subnav button").forEach((b) => b.classList.toggle("on", b.dataset.sub === sub));
    $("sub-connections").style.display = sub === "connections" ? "" : "none";
    ["sources", "people", "companies"].forEach((k) => ($(`sub-${k}`).style.display = sub === k ? "block" : "none"));
  }
  $("subnav").addEventListener("click", (e) => {
    const b = e.target.closest("button[data-sub]");
    if (b) showSub(b.dataset.sub);
  });

  $("n-connections").textContent = H.connections.length;
  $("n-sources").textContent = H.counts.sources;
  $("n-people").textContent = H.people.length;
  $("n-companies").textContent = H.companies.length;
  const nSeed = H.connections.filter((c) => c.origin === "seed").length;
  $("data-note").textContent = `${H.counts.scouted} scouted · ${nSeed} hand-written · built ${H.generated}`;
  renderRail();
  renderSources();
  renderPeople();
  renderCompanies();

  window.addEventListener("hs:route", (e) => {
    if (e.detail.view !== "connections") return;
    const [kind, id] = e.detail.rest;
    if (kind === "c" && H.connById[id]) {
      S.selected = id;
      showSub("connections");
      renderList(true);
      $("detail").classList.add("open");
    } else if (kind === "scout") {
      showSub("connections");
      renderList(true);
    } else if (kind === "companies" || kind === "sources" || kind === "people") {
      showSub(kind);
      renderList(true);
    } else if (kind === "company" && H.companyById[id]) {
      S.companies = new Set([id]);
      S.selected = null;
      renderRail();
      showSub("connections");
      renderList(false);
    } else {
      showSub(S.sub);
      renderList(true);
    }
    const sel = document.querySelector("#list .card.on");
    if (sel) sel.scrollIntoView({ block: "nearest" });
  });
})();
