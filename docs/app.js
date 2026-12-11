/* Shared helpers, routing, and the About page's live numbers. */
(function () {
  const H = window.HINDSIGHT;
  const index = (arr, k = "id") => Object.fromEntries(arr.map((x) => [x[k], x]));
  H.companyById = index(H.companies);
  H.connById = index(H.connections);

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = (n) => Number(n).toLocaleString("en-US");
  const shortName = (c) => (c ? c.name.replace(/\s*\(.*\)$/, "") : "");
  const surname = (name) => (name || "").trim().split(/\s+/).slice(-1)[0];
  const srcLabel = (key) => {
    const w = H.works[key];
    if (!w) return key;
    return `${surname(w.authors[0] && w.authors[0].name)} ${w.year}`;
  };
  const workUrl = (w) => w.doi || `https://openalex.org/${w.openalex}`;
  const ownerLabel = (by) => (H.works[by] ? srcLabel(by) : H.companyById[by] ? shortName(H.companyById[by]) : by);
  const HORIZON = { now: "Now", "2-5y": "2–5 yrs", "5-10y": "5–10 yrs", "10y+": "10+ yrs" };
  const shortField = (f) =>
    ({
      "Pharmacology, Toxicology and Pharmaceutics": "Pharmacology",
      "Biochemistry, Genetics and Molecular Biology": "Biochem & Genetics",
      "Economics, Econometrics and Finance": "Economics & Finance",
      "Business, Management and Accounting": "Business & Mgmt",
      "Agricultural and Biological Sciences": "Agri & Biological Sci",
      "Earth and Planetary Sciences": "Earth & Planetary Sci",
    }[f] || f.replace(/ and /g, " & "));

  window.HS = { H, esc, fmt, shortName, srcLabel, workUrl, ownerLabel, HORIZON, shortField };

  /* ---------- routing: #sky, #connections[/c/<id> | /company/<id>], #about ---------- */
  const VIEWS = ["sky", "connections", "about"];
  function route() {
    const [view, ...rest] = (location.hash.replace(/^#/, "") || "sky").split("/");
    const v = VIEWS.includes(view) ? view : "sky";
    document.querySelectorAll(".view").forEach((el) => el.classList.toggle("on", el.id === `view-${v}`));
    document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("on", a.dataset.tab === v));
    window.dispatchEvent(new CustomEvent("hs:route", { detail: { view: v, rest } }));
  }
  window.addEventListener("hashchange", route);

  /* ---------- About ---------- */
  function fillAbout() {
    const n = H.counts;
    document.getElementById("about-stats").innerHTML = [
      [(n.corpus_works / 1e6).toFixed(1) + "M", "Works indexed"],
      [fmt(n.topics), "Research topics mapped"],
      [fmt(n.sources), "Source papers"],
      [fmt(n.connections), "Connections"],
      [`${n.explored}/${n.companies}`, "Companies explored"],
      [fmt(n.people), "Researchers"],
    ].map(([b, s]) => `<div><b>${b}</b><span>${s}</span></div>`).join("");

    const paperPairs = (n.corpus_works * (n.corpus_works - 1)) / 2;
    document.getElementById("about-scale").innerHTML =
      `OpenAlex indexes ${fmt(n.corpus_works)} works. Across ${n.companies} companies with a few dozen lenses each, that is hundreds of billions of lens–paper pairs, and about ${(paperPairs / 1e16).toFixed(1)} × 10<sup>16</sup> possible pairs of papers.`;

    document.getElementById("status-briefings").textContent =
      `${n.companies} companies from the portfolio briefing. The ${n.explored} explored so far have detailed briefings written from public information.`;
    document.getElementById("status-real").innerHTML = [
      `${fmt(n.topics)} research topics across ${n.fields} fields, from OpenAlex`,
      `${n.sources} source papers with authors, institutions and citations, plus abstracts where OpenAlex has them`,
      `Prior-art and co-citation counts measured against ${fmt(n.corpus_works)} works`,
      `${n.people} researchers linked to their papers`,
      `Scouts: Claude proposes and critiques connections from live OpenAlex searches, steerable from the Connections tab${n.scouted ? ` (${n.scouted} found so far)` : ""}`,
    ].map((s) => `<li>${esc(s)}</li>`).join("");
  }

  window.addEventListener("DOMContentLoaded", () => {
    fillAbout();
    route();
  });
})();
