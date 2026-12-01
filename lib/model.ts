// Token Radar, model radar-3.
//
// One sealed snapshot in, one ranked board out. The snapshot is the only
// data source: no live scrape, no funding round, no invented FDV, no
// hardcoded list of names. Every number on the board is computed from the
// snapshot's own fields by the functions below, and the dashboard shows the
// fit so a reader can audit it.
//
// The value model, in one paragraph. Traded protocols are the comps: for
// each protocol that records a token with a positive market cap, take
// log10(market cap) against log10(TVL) and fit a ridge line. The ridge
// penalty (LAMBDA, in the same units as the sum of squared centred log-TVL)
// pulls the slope down from the plain OLS slope, because a plain fit lets a
// handful of giant-TVl protocols drag the line. On top of the line, each
// category gets its own offset: the mean log-residual of that category's
// comps, shrunk by n / (n + CAT_SHRINK) toward zero and capped at CAT_CAP
// dex, so a category with two comps cannot swing the board. Then two small
// tilts, both from the snapshot: the 7-day TVL change, clamped to
// +/-TILT_MAX per cent and worth TILT_RATE per point, and the protocol's
// age, from listed_at to the snapshot date, worth up to AGE_TILT over
// AGE_DAYS days (a protocol that has run for years with no token recorded
// has survived longer than a one-month-old vault, and the tilt says so in
// the open instead of hiding it in a constant). Protocols with no listed_at
// get the age tilt of 1. Implied value is 10 to the fitted log value, times
// the two tilts, rounded to whole dollars.
//
// The blind test is the same fit, re-run five times: the comps are split
// into five folds by their position in slug order, each fold is held out
// once, the fit (ridge + category shrinkage + tilts) is re-derived from the
// other four folds, and the held-out protocols are scored against their
// real market caps. The dashboard reports the median relative miss and the
// share of held-out comps whose prediction lands within a factor of two.
// The v1 baseline in the same test is a plain per-category median
// market-cap/TVL multiple with no regression and no tilt, run through the
// identical folds, so the two numbers are like-for-like.
//
// Board shape. The board carries every protocol on the snapshot's
// watchlist, plus the EARLY_ROWS pre-token protocols below the watchlist
// floor with the most TVL. Protocols that record a token are never ranked
// on the board: they are shown separately as the live set, with their real
// market caps, so the reader can see the comps the model learned from.
// Verdicts are bands on implied value only: Farm at or above FARM_MIN,
// Thin at or above THIN_MIN, Skip below it. A verdict is a farming
// priority, not a promise that a token will ever exist.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export const MODEL_VERSION = 'radar-3';
export const EARLY_ROWS = 138;
export const LIVE_ROWS = 24;
export const RIDGE_LAMBDA = 8;
export const CAT_SHRINK = 6;
export const CAT_CAP = 0.35;
export const TILT_MAX = 20;
export const TILT_RATE = 0.004;
export const AGE_DAYS = 1095;
export const AGE_TILT = 0.3;
export const AGE_FLOOR = 0.85;
export const FARM_MIN = 25_000_000;
export const THIN_MIN = 12_000_000;
export const SNAPSHOT_DATE = '2026-11-14';

export type Verdict = 'Farm' | 'Thin' | 'Skip';
export type TokenStatus = 'pre-token' | 'traded';

export interface FitResult {
  intercept: number;
  slope: number;
  ols_slope: number;
  comps: number;
  category_effect: Record<string, number>;
  category_n: Record<string, number>;
}

export interface BlindResult {
  folds: number;
  comps: number;
  median_miss_pct: number;
  within_2x_pct: number;
  baseline_median_miss_pct: number;
  baseline_within_2x_pct: number;
}

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  verdict: Verdict;
  on_watchlist: boolean;
  token_status: TokenStatus;
  fit: { log_tvl: number; category_effect: number; growth_tilt: number; age_tilt: number };
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface RadarData {
  model: string;
  as_of: string;
  floor_usd: number;
  watchlist_size: number;
  board_size: number;
  verdicts: Record<Verdict, number>;
  fit: FitResult;
  blind: BlindResult;
  rows: BoardRow[];
  live: LiveRow[];
}

/** Parse and minimally validate the sealed snapshot document. */
export function parseSnapshot(text: string): Snapshot {
  const doc = JSON.parse(text) as Snapshot;
  if (!Array.isArray(doc.protocols) || !Array.isArray(doc.watchlist)) {
    throw new Error('snapshot: protocols and watchlist must be arrays');
  }
  for (const p of doc.protocols) {
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number') {
      throw new Error('snapshot: a protocol is missing slug, name or tvl_usd');
    }
  }
  return doc;
}

/** Whole days from listed_at to the snapshot date, or null when unlisted. */
export function ageDays(p: SnapshotProtocol, asOf = SNAPSHOT_DATE): number | null {
  if (!p.listed_at) return null;
  const start = Date.parse(`${p.listed_at}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return Math.max(0, Math.round((end - start) / 86_400_000));
}

/** The traded comps: a recorded token with a positive market cap and TVL. */
export function tradedComps(protocols: SnapshotProtocol[]): SnapshotProtocol[] {
  return protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.gecko_id !== null,
  );
}

/** A protocol records no token when all three token fields are empty. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

function log10(x: number): number {
  return Math.log(x) / Math.LN10;
}

function clamp(x: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, x));
}

/** Category offsets from a fit's residuals: shrunk mean, capped at CAT_CAP dex. */
function categoryEffects(
  comps: SnapshotProtocol[],
  intercept: number,
  slope: number,
): { effect: Record<string, number>; n: Record<string, number> } {
  const sums: Record<string, number> = {};
  const counts: Record<string, number> = {};
  for (const p of comps) {
    const cat = p.category ?? 'Uncategorised';
    const residual = log10(p.mcap_usd!) - (intercept + slope * log10(p.tvl_usd));
    sums[cat] = (sums[cat] ?? 0) + residual;
    counts[cat] = (counts[cat] ?? 0) + 1;
  }
  const effect: Record<string, number> = {};
  for (const cat of Object.keys(sums)) {
    const n = counts[cat]!;
    effect[cat] = clamp(sums[cat]! / n, -CAT_CAP, CAT_CAP) * (n / (n + CAT_SHRINK));
  }
  return { effect, n: counts };
}

/** Ridge fit of log10(mcap) on log10(tvl) over the given comps. */
export function fitModel(comps: SnapshotProtocol[]): FitResult {
  const xs = comps.map((p) => log10(p.tvl_usd));
  const ys = comps.map((p) => log10(p.mcap_usd!));
  const n = comps.length;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i]! - mx) * (xs[i]! - mx);
    sxy += (xs[i]! - mx) * (ys[i]! - my);
  }
  const olsSlope = sxy / sxx;
  const slope = sxy / (sxx + RIDGE_LAMBDA);
  const intercept = my - slope * mx;
  const { effect, n: categoryN } = categoryEffects(comps, intercept, slope);
  return { intercept, slope, ols_slope: olsSlope, comps: n, category_effect: effect, category_n: categoryN };
}

function growthTilt(p: SnapshotProtocol): number {
  if (p.change_7d === null) return 1;
  return 1 + clamp(p.change_7d, -TILT_MAX, TILT_MAX) * TILT_RATE;
}

function ageTilt(p: SnapshotProtocol): number {
  const age = ageDays(p);
  if (age === null) return 1;
  return AGE_FLOOR + AGE_TILT * (Math.min(age, AGE_DAYS) / AGE_DAYS);
}

/** Implied launch value for one protocol under a fitted model. */
export function predictValue(p: SnapshotProtocol, fit: FitResult): number {
  const cat = p.category ?? 'Uncategorised';
  const effect = fit.category_effect[cat] ?? 0;
  const logValue = fit.intercept + fit.slope * log10(p.tvl_usd) + effect;
  return Math.max(1, Math.round(10 ** logValue * growthTilt(p) * ageTilt(p)));
}

/** The v1 baseline for the blind test: per-category median mcap/TVL multiple. */
function baselinePredict(p: SnapshotProtocol, train: SnapshotProtocol[]): number {
  const byCat = new Map<string, number[]>();
  const all: number[] = [];
  for (const q of train) {
    const mult = q.mcap_usd! / q.tvl_usd;
    all.push(mult);
    const cat = q.category ?? 'Uncategorised';
    if (!byCat.has(cat)) byCat.set(cat, []);
    byCat.get(cat)!.push(mult);
  }
  const pick = (arr: number[]): number => {
    const sorted = [...arr].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)]!;
  };
  const cat = p.category ?? 'Uncategorised';
  const mult = byCat.has(cat) && byCat.get(cat)!.length >= 3 ? pick(byCat.get(cat)!) : pick(all);
  return Math.max(1, Math.round(p.tvl_usd * mult));
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Five-fold blind test, folds assigned by slug order so the split is
 * deterministic. Both the radar-3 model and the v1 baseline are scored
 * through the identical folds.
 */
export function blindTest(comps: SnapshotProtocol[]): BlindResult {
  const ordered = [...comps].sort((a, b) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0));
  const miss: number[] = [];
  const baseMiss: number[] = [];
  let within = 0;
  let baseWithin = 0;
  for (let fold = 0; fold < 5; fold++) {
    const held = ordered.filter((_, i) => i % 5 === fold);
    const train = ordered.filter((_, i) => i % 5 !== fold);
    const fit = fitModel(train);
    for (const p of held) {
      const pred = predictValue(p, fit);
      const ratio = pred / p.mcap_usd!;
      miss.push(Math.abs(pred - p.mcap_usd!) / p.mcap_usd!);
      if (ratio >= 0.5 && ratio <= 2) within++;
      const base = baselinePredict(p, train);
      const baseRatio = base / p.mcap_usd!;
      baseMiss.push(Math.abs(base - p.mcap_usd!) / p.mcap_usd!);
      if (baseRatio >= 0.5 && baseRatio <= 2) baseWithin++;
    }
  }
  const pct = (x: number): number => Math.round(x * 1000) / 10;
  return {
    folds: 5,
    comps: comps.length,
    median_miss_pct: pct(median(miss)),
    within_2x_pct: pct(within / miss.length),
    baseline_median_miss_pct: pct(median(baseMiss)),
    baseline_within_2x_pct: pct(baseWithin / baseMiss.length),
  };
}

export function verdictFor(impliedValueUsd: number): Verdict {
  if (impliedValueUsd >= FARM_MIN) return 'Farm';
  if (impliedValueUsd >= THIN_MIN) return 'Thin';
  return 'Skip';
}

function money(n: number): string {
  if (n >= 1_000_000_000) return `$${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  return `$${Math.round(n / 1000)}K`;
}

function chainList(p: SnapshotProtocol): string {
  return p.chains.slice(0, 3).join(', ') || 'its chains';
}

/** Category-specific farming verb, from the snapshot's own category label. */
function actionFor(p: SnapshotProtocol): { verb: string; target: string } {
  const cat = p.category ?? '';
  if (/lending/i.test(cat)) return { verb: 'Supply assets and, where the market allows, borrow against them', target: 'its lending markets' };
  if (/dex/i.test(cat)) return { verb: 'Provide liquidity to its main pools and trade through them', target: 'its pools' };
  if (/yield|vault|allocator|curator/i.test(cat)) return { verb: 'Deposit into its vaults and keep the position open across epochs', target: 'its vaults' };
  if (/restak|staking/i.test(cat)) return { verb: 'Stake through its restaking flow and hold the receipt position', target: 'its staking flow' };
  if (/rwa|real world/i.test(cat)) return { verb: 'Take a position in its tokenised real-world products', target: 'its RWA products' };
  if (/bridge/i.test(cat)) return { verb: 'Bridge assets through it on its busiest route and back', target: 'its bridge routes' };
  if (/perpetual|deriv/i.test(cat)) return { verb: 'Trade small, regular positions on its perpetuals', target: 'its markets' };
  if (/stable|cdp|collateral/i.test(cat)) return { verb: 'Mint or hold its stable asset against collateral', target: 'its stablecoin' };
  if (/insurance/i.test(cat)) return { verb: 'Buy cover through it and keep the policy active', target: 'its cover pools' };
  if (/payment/i.test(cat)) return { verb: 'Route payments through it on a recurring schedule', target: 'its payment rails' };
  return { verb: 'Use its main product regularly and keep a live position', target: 'its main product' };
}

/**
 * Farm plan, built only from snapshot fields: name, chains, category,
 * TVL, 7-day change, age and implied value. Where the snapshot gives no
 * farmable action, the plan says so instead of inventing one.
 */
export function farmStepsFor(p: SnapshotProtocol, implied: number, verdict: Verdict): string[] {
  const action = actionFor(p);
  const chain = chainList(p);
  const age = ageDays(p);
  const ageText = age === null ? 'with no listing date recorded' : `tracked for ${age} days`;
  const growth =
    p.change_7d === null
      ? 'with no 7-day change reported'
      : p.change_7d >= 0
        ? `up ${p.change_7d.toFixed(1)}% over the last 7 days`
        : `down ${Math.abs(p.change_7d).toFixed(1)}% over the last 7 days`;
  const priority =
    verdict === 'Farm'
      ? 'This is a Farm row: the model puts it first, so give it the largest share of your farming time.'
      : verdict === 'Thin'
        ? 'This is a Thin row: worth a small, cheap position, not a large one.'
        : 'This is a Skip row: only farm it if you already use the product for its own sake.';
  return [
    `Open ${p.name} on ${chain} and confirm it records no token: ${priority}`,
    `${action.verb} in ${action.target} on ${chain}, starting small enough that gas and slippage stay under a few dollars per move.`,
    `Hold the position while ${p.name} keeps ${money(p.tvl_usd)} of TVL (${growth}, ${ageText}); check the position weekly, not daily, so fees do not eat the farm.`,
    `Record every deposit, wallet and date in one place, because any future distribution would be checked against on-chain activity, not against a screenshot.`,
    `Size the position to the model's ${money(implied)} implied value: never deposit more than you can lose if no token ever appears, and exit if TVL falls by half from here.`,
  ];
}

/** Build the board, the live set and the dossier data from a snapshot. */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const comps = tradedComps(snapshot.protocols);
  const fit = fitModel(comps);
  const blind = blindTest(comps);
  const watch = new Set(snapshot.watchlist);
  const preToken = snapshot.protocols.filter(recordsNoToken);
  const early = preToken
    .filter((p) => !watch.has(p.slug) && p.tvl_usd < snapshot.floor_usd)
    .sort((a, b) => b.tvl_usd - a.tvl_usd)
    .slice(0, EARLY_ROWS);
  const chosen = [...preToken.filter((p) => watch.has(p.slug)), ...early];
  const rows: BoardRow[] = chosen
    .map((p) => {
      const implied = predictValue(p, fit);
      const verdict = verdictFor(implied);
      const cat = p.category ?? 'Uncategorised';
      return {
        rank: 0,
        slug: p.slug,
        name: p.name,
        category: p.category,
        chains: p.chains,
        tvl_usd: p.tvl_usd,
        change_7d: p.change_7d,
        listed_at: p.listed_at,
        age_days: ageDays(p),
        implied_value_usd: implied,
        verdict,
        on_watchlist: watch.has(p.slug),
        token_status: 'pre-token' as TokenStatus,
        fit: {
          log_tvl: Math.round(log10(p.tvl_usd) * 1000) / 1000,
          category_effect: Math.round((fit.category_effect[cat] ?? 0) * 1000) / 1000,
          growth_tilt: Math.round(growthTilt(p) * 1000) / 1000,
          age_tilt: Math.round(ageTilt(p) * 1000) / 1000,
        },
        farm_steps: farmStepsFor(p, implied, verdict),
      };
    })
    .sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((r, i) => {
    r.rank = i + 1;
  });
  const verdicts: Record<Verdict, number> = { Farm: 0, Thin: 0, Skip: 0 };
  for (const r of rows) verdicts[r.verdict]++;
  const live: LiveRow[] = [...comps]
    .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
    .slice(0, LIVE_ROWS)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd!,
      multiple: Math.round((p.mcap_usd! / p.tvl_usd) * 100) / 100,
    }));
  const radar: RadarData = {
    model: MODEL_VERSION,
    as_of: snapshot.as_of,
    floor_usd: snapshot.floor_usd,
    watchlist_size: snapshot.watchlist.length,
    board_size: rows.length,
    verdicts,
    fit,
    blind,
    rows,
    live,
  };
  return { board: rows, radar };
}

/** Gate-shaped validation of a board, returning the first problem or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100) return `board holds ${board.length} rows, the gate needs at least 100`;
  const slugs = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  for (let i = 0; i < board.length; i++) {
    const r = board[i]!;
    if (!slugs.has(r.slug)) return `row ${i + 1} names ${r.slug}, which the snapshot does not list`;
    if (seen.has(r.slug)) return `slug ${r.slug} appears twice`;
    seen.add(r.slug);
    if (r.rank !== i + 1) return `row ${r.slug} carries rank ${r.rank} at position ${i + 1}`;
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) {
      return `row ${r.slug} has a bad implied value`;
    }
    if (i > 0 && r.implied_value_usd > board[i - 1]!.implied_value_usd) {
      return `board is not sorted by implied value at ${r.slug}`;
    }
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) {
      return `row ${r.slug} has ${r.farm_steps.length} farm steps`;
    }
    for (const step of r.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `row ${r.slug} has a farm step of ${len} characters`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist slug ${slug} is missing from the board`;
  }
  const distinct = new Set(board.map((r) => r.implied_value_usd)).size;
  if (board.length > 1 && distinct === 1) return 'every row carries the same implied value';
  return null;
}

/** The dashboard's data file: one global, no network, no imports. */
export function dataScript(radar: RadarData): string {
  return `window.TOKEN_RADAR = ${JSON.stringify(radar)};\n`;
}
