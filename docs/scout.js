/* Run a scout from the browser. Works when the app is served by pipeline/serve.py,
   which runs the pipeline and streams its progress; on a static host this panel
   explains how to run scouts from the command line instead. */
(function () {
  const { H, esc, shortName } = window.HS;
  const box = document.getElementById("scout-box");
  const dev = /[?&]dryrun\b/.test(location.search);
  let st = null, job = null, next = 0, timer = null;

  const companyOptions = (sel) => H.sectors.map((sector) => {
    const cs = H.companies.filter((c) => (c.sector || H.sectors[H.sectors.length - 1]) === sector);
    return `<optgroup label="${esc(sector)}">${cs.map((c) =>
      `<option value="${c.id}" ${c.id === sel ? "selected" : ""}>${esc(shortName(c))}${c.explored ? ` · ${c.n_connections} found` : ""}</option>`).join("")}</optgroup>`;
  }).join("");

  function render(sel) {
    if (!st) {
      box.innerHTML = `<div class="steer"><span class="label">Scouts</span>
        <p>New connections come from scouts: Claude searches OpenAlex for a company, proposes connections, and a critic tries to kill each one. Scouts run on the owner&rsquo;s machine, so this copy shows their results.</p></div>`;
      return;
    }
    const ready = st.claude || dev;
    box.innerHTML = `<div class="steer live"><span class="label">Run a scout</span>
      <select class="search" id="sc-company">${companyOptions(sel || (H.companies.find((c) => !c.explored) || H.companies[0]).id)}</select>
      <textarea class="search" id="sc-steer" rows="3" maxlength="500" placeholder="Steer it (optional): new business lines from its data · only materials science · what would make it 10× cheaper?"></textarea>
      <div class="sc-row"><label class="label" for="sc-lenses">Lenses</label>
        <select class="search" id="sc-lenses">${[3, 4, 6, 10].map((n) => `<option ${n === 4 ? "selected" : ""}>${n}</option>`).join("")}</select>
        <button class="btn red" id="sc-run" ${ready ? "" : "disabled"}>Run scout</button></div>
      ${dev ? '<label class="sc-dry"><input type="checkbox" id="sc-dry" checked> Dry run (no model, no spend)</label>' : ""}
      <p>${st.claude
        ? `${esc(st.model)} · each run costs roughly $1–3 and takes 5–10 minutes.${st.openalex_key ? "" : " No OpenAlex key: searches share a small daily budget."}`
        : "Connect Claude to run scouts: run <code>ant auth login</code>, or put <code>ANTHROPIC_API_KEY</code> in <code>hindsight/.env</code>, then restart the server."}</p>
      <div class="sc-log" id="sc-log" hidden></div></div>`;
  }

  const STAGE = { start: "Start", profile: "Profile", search: "Search", combine: "Combine", propose: "Propose",
                  measure: "Measure", critique: "Critic", warn: "Note", done: "Done", build: "Build" };

  function logLines(events, append) {
    const el = document.getElementById("sc-log");
    if (!el) return;
    el.hidden = false;
    const html = events.map((e) => `<div class="ev ${e.stage} ${e.verdict || ""}"><span>${STAGE[e.stage] || e.stage}</span>${esc(e.text)}</div>`).join("");
    el.insertAdjacentHTML("beforeend", html);
    if (!append) el.scrollTop = 0;
    el.scrollTop = el.scrollHeight;
  }

  function setRunning(on, company) {
    const b = document.getElementById("sc-run");
    if (!b) return;
    b.disabled = on || !(st.claude || dev);
    b.textContent = on ? "Running…" : "Run scout";
    ["sc-company", "sc-steer", "sc-lenses"].forEach((id) => (document.getElementById(id).disabled = on));
    if (on && company) document.getElementById("sc-company").value = company;
  }

  async function poll() {
    try {
      const r = await fetch(`/api/scout/${job}?since=${next}`).then((x) => x.json());
      next = r.next;
      logLines(r.events, true);
      if (r.done) {
        clearInterval(timer);
        setRunning(false);
        const el = document.getElementById("sc-log");
        if (r.error) {
          el.insertAdjacentHTML("beforeend", `<div class="ev error"><span>Error</span>${esc(r.error)}</div>`);
        } else {
          const kept = r.summary ? r.summary.kept : 0;
          el.insertAdjacentHTML("beforeend", `<button class="btn red sc-view" data-company="${esc(r.company)}">${kept ? `See ${kept} new connection${kept > 1 ? "s" : ""}` : "Reload"}</button>`);
        }
        job = null;
      }
    } catch (e) { /* server restarting; keep trying */ }
  }

  function follow(id, company) {
    job = id; next = 0;
    document.getElementById("sc-log").innerHTML = "";
    setRunning(true, company);
    clearInterval(timer);
    timer = setInterval(poll, 1000);
    poll();
  }

  box.addEventListener("click", async (e) => {
    if (e.target.classList.contains("sc-view")) {
      location.hash = `#connections/company/${e.target.dataset.company}`;
      location.reload();
      return;
    }
    if (e.target.id !== "sc-run") return;
    const company = document.getElementById("sc-company").value;
    const body = {
      company,
      steer: document.getElementById("sc-steer").value.trim(),
      lenses: Number(document.getElementById("sc-lenses").value),
      dry_run: dev && document.getElementById("sc-dry").checked,
    };
    setRunning(true);
    const r = await fetch("/api/scout", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then((x) => x.json()).catch(() => ({ error: "The server didn't answer." }));
    if (r.job) return follow(r.job, company);
    setRunning(false);
    logLines([{ stage: "error", text: r.error || "Couldn't start the scout." }]);
  });

  // #connections/scout/<company>: open the panel with that company selected
  function focusScout() {
    const m = location.hash.match(/^#connections\/scout\/([\w-]+)/);
    if (!m) return;
    const sel = document.getElementById("sc-company");
    if (sel && !job && H.companyById[m[1]]) sel.value = m[1];
    const rail = document.getElementById("rail");
    rail.classList.add("open");
    requestAnimationFrame(() => {
      rail.scrollTop = box.offsetTop - rail.offsetTop - 8;
      const t = document.getElementById("sc-steer");
      if (t && !job) t.focus({ preventScroll: true });
    });
  }
  window.addEventListener("hashchange", focusScout);

  const local = ["localhost", "127.0.0.1"].includes(location.hostname);
  (local ? fetch("/api/status").then((r) => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null)).then((s) => {
    st = s && s.scouts ? s : null;
    document.body.classList.toggle("scouts-on", !!st);
    render();
    if (st && st.running) follow(st.running, st.running_company);
    focusScout();
  });
})();
