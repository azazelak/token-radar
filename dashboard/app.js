// Token Radar v2 dashboard. Static, no network: every number comes from
// data.js beside this page, written by main.ts from the sealed snapshot.
// The detail view recomputes each row's implied value from its stored fitted
// base and growth tilt, and says whether the recompute matches board.json.

const D = window.TOKEN_RADAR;
const $ = (id) => document.getElementById(id);
const money = (n) => n >= 1e9 ? "$" + (n / 1e9).toFixed(2) + "B"
  : n >= 1e6 ? "$" + (n / 1e6).toFixed(1) + "M"
  : n >= 1e3 ? "$" + (n / 1e3).toFixed(1) + "K" : "$" + Math.round(n);
const moneyFull = (n) => "$" + Math.round(n).toLocaleString("en-US");
const changeHtml = (c) => c === null ? '<span class="flat">n/a</span>'
  : c > 0 ? `<span class="up">+${c.toFixed(1)}%</span>`
  : c < 0 ? `<span class="down">${c.toFixed(1)}%</span>` : '<span class="flat">0.0%</span>';
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const bySlug = new Map(D.rows.map((r) => [r.slug, r]));

// ---- header facts and stats -------------------------------------------
$("facts").textContent =
  `Snapshot ${D.as_of} · ${D.n_protocols} protocols at $5M+ TVL · watchlist floor $${(D.floor_usd / 1e6).toFixed(0)}M · ` +
  `${D.n_watchlist} watchlist + ${D.n_early} early protocols on the board · source: ${D.source}`;
$("stats").innerHTML = [
  [D.rows.length, "protocols ranked"],
  [D.verdict_counts.Farm + " Farm", `${D.verdict_counts.Thin} Thin · ${D.verdict_counts.Skip} Skip`],
  [money(D.implied_top), "top implied value"],
  [D.blind.medianAbsErrorPct + "%", "blind-test median miss (595 held-out)"],
].map(([b, s]) => `<div class="stat"><b>${b}</b><span>${s}</span></div>`).join("");

// ---- filter selects -----------------------------------------------------
const cats = [...new Set(D.rows.map((r) => r.category))].sort();
const chains = [...new Set(D.rows.flatMap((r) => r.chains))].sort();
for (const c of cats) $("cat").insertAdjacentHTML("beforeend", `<option>${esc(c)}</option>`);
for (const c of chains) $("chain").insertAdjacentHTML("beforeend", `<option>${esc(c)}</option>`);

// ---- board --------------------------------------------------------------
function filteredRows() {
  const q = $("q").value.trim().toLowerCase();
  const cat = $("cat").value, chain = $("chain").value, ver = $("verdict").value, pool = $("pool").value;
  let rows = D.rows.filter((r) =>
    (!q || r.name.toLowerCase().includes(q) || r.slug.includes(q)) &&
    (!cat || r.category === cat) && (!chain || r.chains.includes(chain)) &&
    (!ver || r.verdict === ver) && (!pool || r.pool === pool));
  const sort = $("sort").value;
  if (sort === "tvl") rows = [...rows].sort((a, b) => b.tvl - a.tvl);
  else if (sort === "change") rows = [...rows].sort((a, b) => (b.change ?? -999) - (a.change ?? -999));
  else if (sort === "name") rows = [...rows].sort((a, b) => a.name.localeCompare(b.name));
  else rows = [...rows].sort((a, b) => a.rank - b.rank);
  return rows;
}

function renderBoard() {
  const rows = filteredRows();
  $("count").textContent = `${rows.length} of ${D.rows.length} protocols shown · ranked by implied launch value`;
  const top = D.implied_top;
  $("tbody").innerHTML = rows.map((r) => `<tr>
    <td>${r.rank}</td>
    <td><div class="name">${esc(r.name)}<small>${esc(r.slug)} · ${r.pool === "watchlist" ? "watchlist" : "early"}</small></div></td>
    <td>${esc(r.category)}</td>
    <td>${r.chains.slice(0, 3).map(esc).join(", ")}${r.chains.length > 3 ? " +" + (r.chains.length - 3) : ""}</td>
    <td class="num">${money(r.tvl)}</td>
    <td class="num">${changeHtml(r.change)}</td>
    <td class="num">${money(r.implied)}<div class="bar"><i style="width:${Math.max(2, Math.round((r.implied / top) * 100))}%"></i></div></td>
    <td><span class="pill ${r.verdict}">${r.verdict}</span></td>
    <td><button class="detail" type="button" data-slug="${esc(r.slug)}">Detail</button></td>
  </tr>`).join("");
}
for (const id of ["q", "cat", "chain", "verdict", "pool", "sort"]) $(id).addEventListener("input", renderBoard);
$("tbody").addEventListener("click", (e) => {
  const b = e.target.closest("button.detail");
  if (b) openDetail(b.dataset.slug);
});
renderBoard();

// ---- live tab -----------------------------------------------------------
$("livebody").innerHTML = D.live.map((r, i) => `<tr>
  <td>${i + 1}</td><td><div class="name">${esc(r.name)}<small>${esc(r.slug)}</small></div></td>
  <td>${esc(r.category)}</td><td class="num">${money(r.tvl_usd)}</td>
  <td class="num">${money(r.mcap_usd)}</td><td class="num">${r.ratio.toFixed(3)}</td>
</tr>`).join("");

// ---- model tab ----------------------------------------------------------
$("formula").innerHTML =
  `implied = exp(${D.fit.intercept.toFixed(3)} + ${D.fit.slope.toFixed(3)} &times; ln(TVL) + category effect) &times; ` +
  `(1 + 0.25 &times; clamped 7-day change). Fitted on ${D.fit.n_comps} traded comps by ridge regression ` +
  `(&lambda; = ${D.fit.lambda} on the category effects). A category with one or two comps barely moves the prediction.`;
$("modelnotes").textContent =
  "The slope is the story: market cap grows with the square root of TVL, not in proportion to it. " +
  "A single median mcap/TVL multiple assumes a slope of 1 and overvalues the giants by three to seven times. " +
  "The growth tilt is small on purpose — growth's residual correlation with log market cap is about -0.08, " +
  "so it nudges the value rather than driving it; age's is about -0.06 and moves the verdict and risks instead.";
const B = D.blind;
$("blindbody").innerHTML = `<tr><td><b>radar-3 (this entry)</b></td><td class="num">${B.medianAbsErrorPct}%</td><td class="num">${B.within2xPct}%</td><td class="num">${B.within3xPct}%</td><td class="num">${B.meanLogAbsError}</td></tr>
<tr><td>v1 baseline — per-category median multiple</td><td class="num">${B.baselineMedianAbsErrorPct}%</td><td class="num">${B.baselineWithin2xPct}%</td><td class="num">${B.baselineWithin3xPct}%</td><td class="num">—</td></tr>`;
$("foldbody").innerHTML = B.perFold.map((f) => `<tr><td>${f.fold + 1}</td><td class="num">${f.n}</td><td class="num">${f.medianAbsErrorPct}%</td><td class="num">${f.within2xPct}%</td></tr>`).join("");
$("catbody").innerHTML = B.perCategory.map((c) => `<tr><td>${esc(c.category)}</td><td class="num">${c.n}</td><td class="num">${c.medianAbsErrorPct}%</td><td class="num">${c.within2xPct}%</td></tr>`).join("");
$("effbody").innerHTML = Object.entries(D.fit.effects)
  .sort((a, b) => b[1] - a[1])
  .map(([c, e]) => `<tr><td>${esc(c)}</td><td class="num">${e >= 0 ? "+" : ""}${e.toFixed(3)}</td><td class="num">&times;${Math.exp(e).toFixed(2)}</td></tr>`).join("");
$("verdictnotes").textContent =
  `Farm: implied value at or above $25M and 7-day TVL not down more than 25% (${D.verdict_counts.Farm} protocols). ` +
  `Thin: implied value at or above $10M (${D.verdict_counts.Thin}). Skip: below $10M (${D.verdict_counts.Skip}). ` +
  `The bars are set on the fitted scale — the fitted law's top value is about ${money(D.implied_top)}, so the old $100M Farm bar would farm nobody. ` +
  `Per-repeat median misses: ${B.perRepeatMedianPct.join("%, ")}%.`;

// ---- scatter ------------------------------------------------------------
(function scatter() {
  const W = 1080, H = 420, P = { l: 56, r: 16, t: 14, b: 40 };
  const xs = D.scatter.map((p) => p.lnTvl), ys = D.scatter.map((p) => p.lnMcap);
  const x0 = Math.min(...xs) - 0.4, x1 = Math.max(...xs) + 0.4;
  const y0 = Math.min(...ys, ...D.rows.map((r) => Math.log(r.implied))) - 0.4;
  const y1 = Math.max(...ys, ...D.rows.map((r) => Math.log(r.implied))) + 0.4;
  const X = (v) => P.l + ((v - x0) / (x1 - x0)) * (W - P.l - P.r);
  const Y = (v) => H - P.b - ((v - y0) / (y1 - y0)) * (H - P.t - P.b);
  const fmt = (v) => v >= 1e9 ? "$" + (v / 1e9).toFixed(0) + "B" : "$" + Math.round(v / 1e6) + "M";
  let s = `<svg viewBox="0 0 ${W} ${H}">`;
  const ticks = [5e6, 5e7, 5e8, 5e9, 2e10];
  for (const t of ticks) {
    s += `<line x1="${X(Math.log(t))}" y1="${P.t}" x2="${X(Math.log(t))}" y2="${H - P.b}" stroke="#1d2b23"/><text x="${X(Math.log(t))}" y="${H - 14}" fill="#6b7f72" font-size="11" text-anchor="middle">${fmt(t)}</text>`;
  }
  const yticks = [1e6, 1e7, 1e8, 1e9, 1e10];
  for (const t of yticks) {
    s += `<line x1="${P.l}" y1="${Y(Math.log(t))}" x2="${W - P.r}" y2="${Y(Math.log(t))}" stroke="#1d2b23"/><text x="${P.l - 6}" y="${Y(Math.log(t)) + 4}" fill="#6b7f72" font-size="11" text-anchor="end">${fmt(t)}</text>`;
  }
  s += `<line x1="${X(x0)}" y1="${Y(D.fit.intercept + D.fit.slope * x0)}" x2="${X(x1)}" y2="${Y(D.fit.intercept + D.fit.slope * x1)}" stroke="#4adeb8" stroke-width="2"/>`;
  for (const p of D.scatter) s += `<circle cx="${X(p.lnTvl).toFixed(1)}" cy="${Y(p.lnMcap).toFixed(1)}" r="3.2" fill="#4adeb8" opacity="0.65"/>`;
  for (const r of D.rows) s += `<circle cx="${X(Math.log(r.tvl)).toFixed(1)}" cy="${Y(Math.log(r.implied)).toFixed(1)}" r="2.6" fill="#f5b83d" opacity="0.8"/>`;
  s += `<text x="${P.l}" y="${P.t + 8}" fill="#9db3a5" font-size="12">teal: traded comps (real market cap) · amber: board protocols (implied) · line: fitted law, slope ${D.fit.slope.toFixed(2)}</text>`;
  s += `<text x="${W / 2}" y="${H - 2}" fill="#6b7f72" font-size="11" text-anchor="middle">TVL (log scale)</text>`;
  s += `</svg><p class="legend">Vertical axis: market cap for traded comps, implied value for board protocols (log scale).</p>`;
  $("scatter").innerHTML = s;
})();

// ---- detail dialog ------------------------------------------------------
function openDetail(slug) {
  const r = bySlug.get(slug);
  if (!r) return;
  const recomputed = Math.round(r.fitted_base * r.tilt);
  const match = recomputed === r.implied;
  const eff = r.effect;
  $("dlgBody").innerHTML = `
    <h2>#${r.rank} ${esc(r.name)}</h2>
    <p class="note">${esc(r.slug)} · ${esc(r.category)} · ${r.chains.slice(0, 4).map(esc).join(", ")}${r.chains.length > 4 ? " +" + (r.chains.length - 4) + " more" : ""} · ${r.pool === "watchlist" ? "on the watchlist" : "early, below the $50M floor"} · <span class="pill ${r.verdict}">${r.verdict}</span></p>
    <div class="kv">
      <div><b>${money(r.implied)}</b><span>Implied value</span></div>
      <div><b>${money(r.tvl)}</b><span>TVL</span></div>
      <div><b>${r.change === null ? "n/a" : (r.change > 0 ? "+" : "") + r.change.toFixed(1) + "%"}</b><span>7-day TVL</span></div>
      <div><b>${r.age === null ? "n/a" : r.age + " days"}</b><span>Listed</span></div>
    </div>
    <p><b>How the value is built.</b> Fitted base ${moneyFull(r.fitted_base)} = exp(${D.fit.intercept.toFixed(3)} + ${D.fit.slope.toFixed(3)} &times; ln(${money(r.tvl)}) ${eff >= 0 ? "+" : "&minus;"} ${Math.abs(eff).toFixed(3)} ${esc(r.category)} effect), times a growth tilt of ${r.tilt.toFixed(3)}. ${esc(r.reason)}</p>
    <p class="audit">Audit: this page recomputes the row as ${moneyFull(recomputed)} — ${match ? "the same number board.json carries." : "DIFFERS from board.json (" + moneyFull(r.implied) + ")."}</p>
    <p><b>Nearest traded comps in ${esc(r.category)}.</b> ${r.comps.length ? r.comps.map((c) => `${esc(c.name)} (${money(c.tvl_usd)} TVL, ${money(c.mcap_usd)} mcap, ${c.ratio.toFixed(2)}&times;)`).join("; ") : "No traded comp shares this category — the global line applies."}</p>
    <p><b>Farm plan.</b></p>
    <ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join("")}</ol>
    <p><b>Risks.</b> ${r.risks.map((x) => `<b>${esc(x.label)}:</b> ${esc(x.detail)}`).join(" ")}</p>`;
  const dlg = $("dlg");
  if (!dlg.open) dlg.showModal();
}
$("dlgClose").addEventListener("click", () => $("dlg").close());
$("dlg").addEventListener("click", (e) => { if (e.target === $("dlg")) $("dlg").close(); });

// ---- tabs ---------------------------------------------------------------
document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => {
  document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("on", x === t));
  document.querySelectorAll(".pane").forEach((p) => p.classList.toggle("on", p.id === "tab-" + t.dataset.tab));
}));

// ---- screenshot pins (?shot=board|detail|filtered) -----------------------
const params = new URLSearchParams(location.search);
const shot = params.get("shot");
if (shot === "detail" && params.get("slug")) openDetail(params.get("slug"));
if (shot === "filtered") {
  if (params.get("verdict")) { $("verdict").value = params.get("verdict"); renderBoard(); }
  if (params.get("category")) { $("cat").value = params.get("category"); renderBoard(); }
}
