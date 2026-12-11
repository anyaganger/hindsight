/* Sky: every OpenAlex research topic as a point, grouped by field around a ring.
   Explored portfolio companies sit on the inner ring with arcs out to their source
   papers; companies whose scouts haven't run yet wait on a smaller ring inside it.
   Layout adapts from phone to wall display; touch: tap to inspect, tap again to open. */
(function () {
  const { H, esc, shortName, srcLabel, shortField } = window.HS;
  const canvas = document.getElementById("sky-canvas");
  const ctx = canvas.getContext("2d");
  const tip = document.getElementById("tooltip");
  const titleEl = document.querySelector("#view-sky .hud-title");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const RED = "160,38,41";
  const MONO = getComputedStyle(document.documentElement).getPropertyValue("--mono").trim() || "monospace";
  const TICKER = 48;

  /* ---------- deterministic layout (polar) ---------- */
  let seed = 20261211;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  const gauss = () => { let u = 0; while (!u) u = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand()); };

  const count = new Array(H.fields.length).fill(0);
  H.topics.forEach((t) => count[t[1]]++);
  const isBreak = H.fields.map((f, i) => i === 0 || f.domain !== H.fields[i - 1].domain);
  const GAP_F = 0.014, GAP_D = 0.07;
  const gaps = isBreak.reduce((s, b) => s + (b ? GAP_D : GAP_F), 0);
  const weights = count.map((c) => Math.sqrt(c));
  const sumW = weights.reduce((a, b) => a + b, 0);
  const span = Math.PI * 2 - gaps;
  const sectors = [];
  let a = -Math.PI / 2;
  H.fields.forEach((f, i) => {
    a += isBreak[i] ? GAP_D : GAP_F;
    const w = (weights[i] / sumW) * span;
    sectors.push({ a0: a, a1: a + w, name: f.name });
    a += w;
  });

  const byField = H.fields.map(() => []);
  H.topics.forEach((t, i) => byField[t[1]].push(i));
  const subCenter = {};
  const pts = new Array(H.topics.length);
  byField.forEach((idxs, fi) => {
    idxs.sort((x, y) => H.topics[x][2] - H.topics[y][2]);
    const s = sectors[fi], n = idxs.length, step = (s.a1 - s.a0) / n;
    idxs.forEach((ti, k) => {
      const t = H.topics[ti];
      if (subCenter[t[2]] === undefined) subCenter[t[2]] = 0.28 + rand() * 0.44;
      pts[ti] = {
        ang: s.a0 + (k + 0.5) * step + (rand() - 0.5) * step * 4,
        rf: Math.max(0.02, Math.min(0.98, subCenter[t[2]] + gauss() * 0.14)),
        field: fi,
        size: Math.max(0.7, Math.min(2.6, 0.55 + (t[3] - 3.4) * 0.6)),
        alpha: Math.max(0.16, Math.min(0.8, 0.2 + (t[3] - 3) * 0.15)),
        phase: rand() * Math.PI * 2, x: 0, y: 0,
      };
    });
  });

  /* ---------- companies, arcs ---------- */
  const explored = H.companies.filter((c) => c.explored).map((c, i, all) => ({ c, ang: -Math.PI / 2 + (i / all.length) * Math.PI * 2, x: 0, y: 0 }));
  const waiting = H.companies.filter((c) => !c.explored).map((c, i, all) => ({ c, ang: -Math.PI / 2 + ((i + 0.5) / all.length) * Math.PI * 2, x: 0, y: 0 }));
  const compIdx = Object.fromEntries(explored.map((o) => [o.c.id, o]));
  const arcs = [];
  const srcAt = {};
  H.connections.forEach((c) => c.sources.forEach((k) => {
    const w = H.works[k];
    if (!w || w.topic_index == null) return;
    arcs.push({ conn: c, from: c.company, ti: w.topic_index, phase: rand() });
    (srcAt[w.topic_index] = srcAt[w.topic_index] || []).push({ key: k, conn: c });
  }));
  const links = [];
  H.connections.forEach((c) => (c.partners || []).forEach((p) => compIdx[p] && links.push({ conn: c, a: c.company, b: p })));
  const srcIdx = Object.keys(srcAt).map(Number);

  /* ---------- responsive sizing ---------- */
  let W = 0, Hh = 0, cx = 0, cy = 0, R0 = 0, R1 = 0, R2 = 0, Rq = 0, compact = false, fieldLabels = true, shortLabels = false;
  function resize() {
    const r = canvas.getBoundingClientRect();
    W = r.width; Hh = r.height;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(Hh * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const t = titleEl.getBoundingClientRect();
    const titleRight = t.right - r.left, titleBottom = t.bottom - r.top;
    const usableH = Hh - TICKER;
    const PAD = 178; // room for field labels beside the ring
    const wideR = Math.min(usableH / 2 - 34, (W - titleRight - 2 * PAD) / 2);
    const top = titleBottom + 18, bottom = usableH - 14, avail = Math.max(160, bottom - top);
    const stackLabels = W >= 620 && avail >= 520;
    const stackR = Math.max(90, Math.min(avail / 2 - (stackLabels ? 30 : 6), W / 2 - (stackLabels ? 130 : 12)));
    const sideR = Math.min(usableH / 2 - 16, (W - titleRight) / 2 - 20); // short, wide screens: beside the title, no labels
    compact = W < 760 || wideR < 160;
    if (!compact) {
      R2 = wideR; cx = titleRight + (W - titleRight) / 2; cy = usableH / 2 + 6; fieldLabels = true;
    } else if (sideR > stackR * 1.15 && sideR > 80) {
      R2 = sideR; cx = titleRight + (W - titleRight) / 2; cy = usableH / 2 + 4; fieldLabels = false;
    } else {
      R2 = stackR; cx = W / 2; cy = top + avail / 2; fieldLabels = stackLabels;
    }
    R1 = R2 * 0.5;
    R0 = R1 * 0.72;
    Rq = R0 * 0.52;
    shortLabels = W < 560;
    canvas.parentElement.classList.toggle("compact", compact);
  }

  /* ---------- state ---------- */
  let rot = 0, t = 0, last = 0, running = false, hover = null, lastTap = null, lastPointer = "mouse";
  const polar = (ang, r) => [cx + Math.cos(ang) * r, cy + Math.sin(ang) * r];
  const activeConn = (c) => {
    if (!hover) return true;
    if (hover.kind === "company") return c.company === hover.id || (c.partners || []).includes(hover.id);
    if (hover.kind === "source") return hover.items.some((it) => it.conn.id === c.id);
    return true;
  };
  const focusFields = () => {
    const s = new Set();
    if (!hover || hover.kind === "waiting") return s;
    if (hover.kind === "topic") s.add(pts[hover.ti].field);
    else H.connections.filter(activeConn).forEach((c) => c.sources.forEach((k) => {
      const w = H.works[k]; if (w && w.topic_index != null) s.add(H.topics[w.topic_index][1]);
    }));
    return s;
  };
  const trunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

  function draw() {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, Hh);
    const dim = hover && hover.kind !== "topic" && hover.kind !== "waiting";
    const ff = focusFields();

    ctx.strokeStyle = "rgba(255,255,255,0.05)";
    ctx.lineWidth = 1;
    [Rq, R0, R1].forEach((r) => { ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke(); });

    // topics
    ctx.fillStyle = "#fff";
    const sizeK = compact ? 0.8 : 1;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const ang = p.ang + rot, r = R1 + p.rf * (R2 - R1);
      p.x = cx + Math.cos(ang) * r; p.y = cy + Math.sin(ang) * r;
      let al = p.alpha * (reduceMotion ? 1 : 0.72 + 0.28 * Math.sin(t * 0.9 + p.phase));
      if (dim) al *= ff.has(p.field) ? 1 : 0.35;
      ctx.globalAlpha = al;
      const s = p.size * sizeK;
      ctx.fillRect(p.x - s / 2, p.y - s / 2, s, s);
    }
    ctx.globalAlpha = 1;

    // field arcs + labels
    ctx.font = "9.5px " + MONO;
    ctx.textBaseline = "middle";
    sectors.forEach((s, i) => {
      const lit = ff.has(i);
      ctx.strokeStyle = lit ? "rgba(255,255,255,0.8)" : "rgba(255,255,255,0.16)";
      ctx.beginPath(); ctx.arc(cx, cy, R2 + 8, s.a0 + rot, s.a1 + rot); ctx.stroke();
      if (!fieldLabels && !lit) return;
      const mid = (s.a0 + s.a1) / 2 + rot;
      const [lx, ly] = polar(mid, R2 + 18);
      const right = Math.cos(mid) >= 0;
      ctx.textAlign = right ? "left" : "right";
      ctx.fillStyle = lit ? "#fff" : "rgba(255,255,255,0.42)";
      let label = shortField(s.name).toUpperCase();
      const room = right ? W - lx - 8 : lx - 8; // keep every label on screen
      while (label.length > 3 && ctx.measureText(label).width > room) label = label.slice(0, -2) + "…";
      ctx.fillText(label, lx, ly);
    });

    // company positions
    explored.forEach((o) => { [o.x, o.y] = polar(o.ang, R0); });
    waiting.forEach((o) => { [o.x, o.y] = polar(o.ang + rot * -0.6, Rq); });

    // cross-portfolio links
    ctx.setLineDash([3, 4]);
    links.forEach((l) => {
      const A = compIdx[l.a], B = compIdx[l.b];
      ctx.strokeStyle = activeConn(l.conn) ? "rgba(255,255,255,0.55)" : "rgba(255,255,255,0.08)";
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(cx, cy, B.x, B.y); ctx.stroke();
    });
    ctx.setLineDash([]);

    // arcs
    arcs.forEach((arc) => {
      const A = compIdx[arc.from], P = pts[arc.ti];
      const on = activeConn(arc.conn);
      const qx = cx + ((A.x + P.x) / 2 - cx) * 0.55, qy = cy + ((A.y + P.y) / 2 - cy) * 0.55;
      ctx.strokeStyle = `rgba(${RED},${!hover || hover.kind === "topic" || hover.kind === "waiting" ? 0.55 : on ? 1 : 0.07})`;
      ctx.lineWidth = dim && on ? 1.6 : 1;
      ctx.beginPath(); ctx.moveTo(A.x, A.y); ctx.quadraticCurveTo(qx, qy, P.x, P.y); ctx.stroke();
      if (!reduceMotion && on) {
        const u = (t * 0.11 + arc.phase) % 1, v = 1 - u;
        ctx.fillStyle = "rgba(255,255,255,0.9)";
        ctx.beginPath();
        ctx.arc(v * v * A.x + 2 * v * u * qx + u * u * P.x, v * v * A.y + 2 * v * u * qy + u * u * P.y, 1.5, 0, Math.PI * 2);
        ctx.fill();
      }
    });
    ctx.lineWidth = 1;

    // source points
    srcIdx.forEach((ti) => {
      const P = pts[ti];
      const on = !dim || srcAt[ti].some((it) => activeConn(it.conn));
      const pulse = reduceMotion ? 0 : Math.sin(t * 2 + ti) * 1.5;
      ctx.fillStyle = `rgba(${RED},${on ? 1 : 0.25})`;
      ctx.beginPath(); ctx.arc(P.x, P.y, compact ? 2.6 : 3.2, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(${RED},${on ? 0.6 : 0.12})`;
      ctx.beginPath(); ctx.arc(P.x, P.y, (compact ? 5.5 : 7) + pulse, 0, Math.PI * 2); ctx.stroke();
    });

    // companies waiting for their scout
    waiting.forEach((o) => {
      const on = hover && hover.kind === "waiting" && hover.id === o.c.id;
      ctx.fillStyle = on ? "#fff" : "rgba(255,255,255,0.32)";
      ctx.beginPath(); ctx.arc(o.x, o.y, on ? 3.5 : 2, 0, Math.PI * 2); ctx.fill();
    });

    // explored companies
    const fontPx = compact ? 9.5 : 11;
    ctx.font = fontPx + "px " + MONO;
    explored.forEach((o) => {
      const on = !dim || (hover.kind === "company" ? hover.id === o.c.id
        : hover.items.some((it) => it.conn.company === o.c.id || (it.conn.partners || []).includes(o.c.id)));
      const k = compact ? 0.75 : 1;
      ctx.fillStyle = "#000";
      ctx.beginPath(); ctx.arc(o.x, o.y, 10 * k, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = `rgba(${RED},${on ? 1 : 0.35})`; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(o.x, o.y, 9 * k, 0, Math.PI * 2); ctx.stroke(); ctx.lineWidth = 1;
      ctx.fillStyle = on ? "#fff" : "rgba(255,255,255,0.35)";
      ctx.beginPath(); ctx.arc(o.x, o.y, 4.5 * k, 0, Math.PI * 2); ctx.fill();
      const cos = Math.cos(o.ang), side = Math.abs(cos) < 0.2 ? 0 : Math.sign(cos);
      ctx.textAlign = side > 0 ? "left" : side < 0 ? "right" : "center";
      const name = shortName(o.c).toUpperCase();
      ctx.fillText(shortLabels && !(hover && hover.id === o.c.id) ? trunc(name, 11) : name,
        o.x + side * 14 * k, o.y + (side ? 0 : Math.sign(Math.sin(o.ang)) * 20 * k));
    });

    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255,255,255,0.3)";
    ctx.font = "9px " + MONO;
    if (Rq > 40) ctx.fillText("PORTFOLIO", cx, cy);

    if (hover && hover.kind === "topic") {
      const P = pts[hover.ti];
      ctx.strokeStyle = "#fff";
      ctx.beginPath(); ctx.arc(P.x, P.y, 6, 0, Math.PI * 2); ctx.stroke();
    }
  }

  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - (last || now)) / 1000);
    last = now;
    t += dt;
    if (!reduceMotion && !hover) rot += dt * 0.012;
    draw();
    requestAnimationFrame(frame);
  }

  /* ---------- interaction (mouse + touch) ---------- */
  function hitTest(x, y, touch) {
    const tol = touch ? 2 : 1;
    for (const o of explored) if (Math.hypot(o.x - x, o.y - y) < 14 * tol) return { kind: "company", id: o.c.id };
    for (const ti of srcIdx) { const P = pts[ti]; if (Math.hypot(P.x - x, P.y - y) < 10 * tol) return { kind: "source", ti, items: srcAt[ti] }; }
    for (const o of waiting) if (Math.hypot(o.x - x, o.y - y) < 6 * tol) return { kind: "waiting", id: o.c.id };
    let best = null, bd = 36 * tol * tol;
    for (let i = 0; i < pts.length; i++) {
      const d = (pts[i].x - x) ** 2 + (pts[i].y - y) ** 2;
      if (d < bd) { bd = d; best = i; }
    }
    return best == null ? null : { kind: "topic", ti: best };
  }
  const same = (a, b) => a && b && a.kind === b.kind && (a.id || a.ti) === (b.id || b.ti);

  function showTip(h, mx, my, touch) {
    if (!h) { tip.style.display = "none"; return; }
    let html = "";
    if (h.kind === "company") {
      const c = H.companyById[h.id];
      const cs = H.connections.filter((x) => x.company === h.id || (x.partners || []).includes(h.id));
      html = `<span class="label">${esc(c.sector || "Portfolio company")} · ${cs.length} connections</span><b>${esc(c.name)}</b>
        ${cs.slice(0, 3).map((x) => `<div class="t-red">${esc(x.headline)}</div>`).join("")}`;
    } else if (h.kind === "waiting") {
      const c = H.companyById[h.id];
      html = `<span class="label">${esc(c.sector || "")} · Not explored yet</span><b>${esc(c.name)}</b><br>${esc(c.what_it_does)}
        <div class="t-red">Its scout hasn&rsquo;t run yet.</div>`;
    } else if (h.kind === "source") {
      const seen = new Set();
      html = h.items.filter((it) => !seen.has(it.key) && seen.add(it.key)).map((it) => {
        const w = H.works[it.key];
        return `<span class="label">${esc(w.field)} · ${esc(srcLabel(it.key))}</span>${esc(w.title)}`;
      }).join("<br><br>") + h.items.map((it) => `<div class="t-red">${esc(it.conn.headline)}</div>`).join("");
    } else {
      const tp = H.topics[h.ti];
      html = `<span class="label">${esc(H.fields[tp[1]].name)} · ${esc(H.subfields[tp[2]])}</span>${esc(tp[0])}`;
    }
    if (touch && h.kind !== "topic") html += `<span class="label" style="margin-top:10px">Tap again to open</span>`;
    tip.innerHTML = html;
    tip.style.display = "block";
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = mx + 16, top = my + 16;
    if (left + tw > window.innerWidth - 12) left = Math.max(12, mx - tw - 16);
    if (top + th > window.innerHeight - 12) top = Math.max(12, my - th - 16);
    tip.style.left = left + "px";
    tip.style.top = top + "px";
  }

  function open(h) {
    if (h.kind === "company") location.hash = `#connections/company/${h.id}`;
    if (h.kind === "source") location.hash = `#connections/c/${h.items[0].conn.id}`;
    if (h.kind === "waiting") location.hash = "#connections/companies";
  }

  canvas.addEventListener("pointermove", (e) => {
    if (e.pointerType !== "mouse") return;
    const r = canvas.getBoundingClientRect();
    hover = hitTest(e.clientX - r.left, e.clientY - r.top, false);
    canvas.style.cursor = hover && hover.kind !== "topic" ? "pointer" : "crosshair";
    showTip(hover, e.clientX, e.clientY, false);
  });
  canvas.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { hover = null; showTip(null); } });
  canvas.addEventListener("pointerdown", (e) => {
    lastPointer = e.pointerType;
    if (e.pointerType === "mouse") return;
    const r = canvas.getBoundingClientRect();
    const h = hitTest(e.clientX - r.left, e.clientY - r.top, true);
    if (h && h.kind !== "topic" && same(h, lastTap)) { lastTap = null; showTip(null); open(h); return; }
    hover = h; lastTap = h;
    showTip(h, e.clientX, e.clientY, true);
  });
  canvas.addEventListener("click", () => { if (lastPointer === "mouse" && hover) open(hover); });

  /* ---------- HUD ---------- */
  const n = H.counts;
  document.getElementById("sky-stats").innerHTML = [
    [n.topics.toLocaleString("en-US"), "Research topics"], [n.sources, "Source papers"],
    [n.connections, "Connections"], [`${n.explored}/${n.companies}`, "Companies explored"],
  ].map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join("");
  const items = H.connections.map((c) =>
    `<a href="#connections/c/${c.id}"><span class="mono">${c.dispatch_year}</span><span class="co">${esc(shortName(H.companyById[c.company]))}</span>${esc(c.headline)}</a>`).join("");
  document.getElementById("ticker").innerHTML = items + items;

  /* ---------- lifecycle ---------- */
  let rz = null;
  const onResize = () => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { if (running) { resize(); draw(); } }); };
  window.addEventListener("resize", onResize);
  window.addEventListener("orientationchange", onResize);
  if (window.ResizeObserver) new ResizeObserver(onResize).observe(canvas);
  window.addEventListener("hs:route", (e) => {
    const on = e.detail.view === "sky";
    if (on && !running) { running = true; last = 0; resize(); draw(); requestAnimationFrame(frame); }
    if (!on) { running = false; hover = null; lastTap = null; showTip(null); }
  });
})();
