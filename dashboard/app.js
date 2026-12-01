// Token Radar dashboard: board, live-token view, model panel, detail view.
// Reads window.TOKEN_RADAR from data.js (written by main.ts). No network,
// no imports: everything on this page comes from that one global.
(function () {
  var D = window.TOKEN_RADAR;
  if (!D) { document.body.insertAdjacentHTML('beforeend', '<p>data.js did not load.</p>'); return; }
  var $ = function (id) { return document.getElementById(id); };

  function money(n) {
    if (n >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + n;
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function pct(c) { return c == null ? '—' : (c > 0 ? '+' : '') + c.toFixed(1) + '%'; }
  function age(a) { return a == null ? '—' : a >= 365 ? (a / 365).toFixed(1) + 'y' : a + 'd'; }

  $('badges').innerHTML =
    '<div class="badge"><b>' + D.board_size + '</b><span>board rows</span></div>' +
    '<div class="badge"><b>' + D.verdicts.Farm + '</b><span>Farm</span></div>' +
    '<div class="badge"><b>' + D.verdicts.Thin + '</b><span>Thin</span></div>' +
    '<div class="badge"><b>' + D.verdicts.Skip + '</b><span>Skip</span></div>' +
    '<div class="badge"><b>' + D.fit.slope.toFixed(2) + '</b><span>fit slope</span></div>';
  $('asof').textContent = D.as_of;

  var cats = [];
  D.rows.forEach(function (r) { if (r.category && cats.indexOf(r.category) === -1) cats.push(r.category); });
  cats.sort();
  $('category').innerHTML = '<option value="">All categories</option>' +
    cats.map(function (c) { return '<option>' + esc(c) + '</option>'; }).join('');

  var selected = null;
  function filtered() {
    var q = $('q').value.trim().toLowerCase();
    var v = $('verdict').value, cat = $('category').value, wo = $('watchonly').checked;
    var rows = D.rows.filter(function (r) {
      if (v && r.verdict !== v) return false;
      if (cat && r.category !== cat) return false;
      if (wo && !r.on_watchlist) return false;
      if (q && r.name.toLowerCase().indexOf(q) === -1 && r.slug.indexOf(q) === -1) return false;
      return true;
    });
    var s = $('sort').value;
    if (s === 'tvl') rows.sort(function (a, b) { return b.tvl_usd - a.tvl_usd; });
    else if (s === 'growth') rows.sort(function (a, b) { return (b.change_7d || 0) - (a.change_7d || 0); });
    else if (s === 'age') rows.sort(function (a, b) { return (b.age_days || 0) - (a.age_days || 0); });
    else rows.sort(function (a, b) { return b.implied_value_usd - a.implied_value_usd; });
    return rows;
  }
  function renderBoard() {
    var rows = filtered();
    $('count').textContent = rows.length + ' of ' + D.board_size + ' rows · ' +
      D.watchlist_size + ' on the watchlist · click a row for its farm plan';
    $('rows').innerHTML = rows.map(function (r) {
      return '<tr data-slug="' + esc(r.slug) + '" class="' + (selected === r.slug ? 'sel' : '') + '">' +
        '<td>' + r.rank + '</td><td><b>' + esc(r.name) + '</b>' +
        (r.on_watchlist ? ' <span class="watch">watchlist</span>' : '') + '<br><span class="muted">' + esc(r.slug) + '</span></td>' +
        '<td>' + esc(r.category || '—') + '</td><td class="num">' + money(r.tvl_usd) + '</td>' +
        '<td class="num">' + pct(r.change_7d) + '</td><td class="num"><b>' + money(r.implied_value_usd) + '</b></td>' +
        '<td class="verdict ' + r.verdict + '">' + r.verdict + '</td></tr>';
    }).join('');
  }
  function showDetail(slug) {
    var r = null;
    D.rows.forEach(function (x) { if (x.slug === slug) r = x; });
    if (!r) return;
    selected = slug;
    var f = r.fit;
    $('detail').innerHTML =
      '<h2>' + esc(r.name) + '</h2><p class="muted">' + esc(r.slug) + ' · ' + esc(r.category || 'Uncategorised') +
      ' · ' + esc(r.chains.join(', ')) + (r.on_watchlist ? ' · <span class="watch">watchlist</span>' : '') + '</p>' +
      '<div class="kv"><div><span>Implied value</span><b>' + money(r.implied_value_usd) + '</b></div>' +
      '<div><span>Verdict</span><b class="verdict ' + r.verdict + '">' + r.verdict + '</b></div>' +
      '<div><span>TVL</span><b>' + money(r.tvl_usd) + '</b></div>' +
      '<div><span>7-day change</span><b>' + pct(r.change_7d) + '</b></div>' +
      '<div><span>Age</span><b>' + age(r.age_days) + '</b></div>' +
      '<div><span>Token status</span><b>records no token</b></div></div>' +
      '<h3>How the value was fitted</h3><p>log TVL ' + f.log_tvl + ' · category effect ' +
      (f.category_effect >= 0 ? '+' : '') + f.category_effect + ' dex · growth tilt ×' + f.growth_tilt +
      ' · age tilt ×' + f.age_tilt + '. Same function scores every row; no name is special-cased.</p>' +
      '<h3>Farm plan</h3><ol>' + r.farm_steps.map(function (s) { return '<li>' + esc(s) + '</li>'; }).join('') + '</ol>';
    renderBoard();
  }
  $('rows').addEventListener('click', function (e) {
    var tr = e.target.closest('tr');
    if (tr) showDetail(tr.getAttribute('data-slug'));
  });
  ['q', 'verdict', 'category', 'sort', 'watchonly'].forEach(function (id) {
    $(id).addEventListener('input', renderBoard);
    $(id).addEventListener('change', renderBoard);
  });

  $('liverows').innerHTML = D.live.map(function (r) {
    return '<tr><td><b>' + esc(r.name) + '</b><br><span class="muted">' + esc(r.slug) + '</span></td>' +
      '<td>' + esc(r.category || '—') + '</td><td class="num">' + money(r.tvl_usd) + '</td>' +
      '<td class="num">' + money(r.mcap_usd) + '</td><td class="num">' + r.multiple.toFixed(2) + '×</td></tr>';
  }).join('');

  var b = D.blind, f = D.fit;
  var topCats = Object.keys(f.category_effect).sort(function (a, c) { return Math.abs(f.category_effect[c]) - Math.abs(f.category_effect[a]); }).slice(0, 8);
  $('modeltext').innerHTML =
    '<div class="card"><h2>Model radar-3</h2><p>Log-space ridge regression over the traded comps: ' +
    '<code>log10(market cap) ~ intercept + slope × log10(TVL) + category effect</code>, plus a 7-day growth tilt and an age tilt. ' +
    'Fitted on ' + f.comps + ' comps: intercept ' + f.intercept.toFixed(3) + ', slope <b>' + f.slope.toFixed(3) +
    '</b> (plain OLS ' + f.ols_slope.toFixed(3) + ', pulled down by the ridge penalty ' + '8' + '). ' +
    'Market cap grows far slower than TVL, so a plain TVL multiple overvalues the giants. Category effects are shrunk toward the global line (n / (n + 6), capped at ±0.35 dex).</p>' +
    '<p>Largest category effects: ' + topCats.map(function (c) {
      return esc(c) + ' ' + (f.category_effect[c] >= 0 ? '+' : '') + f.category_effect[c].toFixed(2) + ' dex (n=' + f.category_n[c] + ')';
    }).join(' · ') + '.</p></div>' +
    '<div class="card"><h2>Blind test — 5-fold, like-for-like</h2><p>Comps split into five folds by slug order; each fold held out once, the fit re-derived from the other four, scored against real market caps.</p>' +
    '<div class="kv"><div><span>radar-3 median miss</span><b>' + b.median_miss_pct + '%</b></div>' +
    '<div><span>radar-3 within 2×</span><b>' + b.within_2x_pct + '%</b></div>' +
    '<div><span>v1 baseline median miss</span><b>' + b.baseline_median_miss_pct + '%</b></div>' +
    '<div><span>v1 baseline within 2×</span><b>' + b.baseline_within_2x_pct + '%</b></div></div>' +
    '<p>The baseline is a per-category median market-cap / TVL multiple with no regression and no tilt, run through the identical folds. ' +
    'A median miss near 85% is honest about this market: comps disagree wildly, and the model only ranks — it never claims a precise price.</p></div>' +
    '<div class="card"><h2>Verdicts</h2><p>Farm at implied value ≥ $25M, Thin at ≥ $12M, Skip below. ' +
    'The board holds ' + D.board_size + ' rows: all ' + D.watchlist_size + ' watchlist protocols plus the ' +
    (D.board_size - D.watchlist_size) + ' largest pre-token protocols below the $50M floor. ' +
    'Verdict counts: Farm ' + D.verdicts.Farm + ', Thin ' + D.verdicts.Thin + ', Skip ' + D.verdicts.Skip + '.</p></div>';

  $('tabs').addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    document.querySelectorAll('#tabs button').forEach(function (x) { x.classList.toggle('on', x === btn); });
    ['board', 'live', 'model'].forEach(function (t) { $('tab-' + t).hidden = t !== btn.getAttribute('data-tab'); });
  });

  // Deep-links, used for the filtered and detail screenshots:
  // index.html?verdict=Farm, index.html?slug=gauntlet, index.html?watchonly=1
  var qp = {};
  location.search.replace(/[?&]([^=]+)=([^&]*)/g, function (_, k, v) { qp[k] = decodeURIComponent(v); });
  if (qp.verdict) $('verdict').value = qp.verdict;
  if (qp.category) $('category').value = qp.category;
  if (qp.sort) $('sort').value = qp.sort;
  if (qp.watchonly) $('watchonly').checked = true;
  renderBoard();
  if (qp.slug) showDetail(qp.slug);
  else if (D.rows.length) showDetail(D.rows[0].slug);
})();
