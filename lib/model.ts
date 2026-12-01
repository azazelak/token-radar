// Token Radar v2 — model "radar-3".
// Log-space ridge regression over traded comps: log(market cap) is fitted from
// log(TVL) plus a shrunk per-category effect, with a small positive tilt from
// the protocol's 7-day TVL change. The snapshot is the only data source.
// Everything here is deterministic: fixed seeds, no clock, no network.

export interface Proto {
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
  protocols: Proto[];
  watchlist: string[];
}

export const MODEL_ID = "radar-3";
export const MODEL_NAME = "log-space ridge (log mcap on log TVL + category)";
export const RIDGE_LAMBDA = 15;
export const GROWTH_TILT = 0.25;
export const FARM_FLOOR_USD = 25_000_000;
export const THIN_FLOOR_USD = 10_000_000;

// Categories the house rule treats as a wrapped, staked or bridged product of
// a token that already trades. Protocols in them can never be board rows.
export const EXCLUDED_CATEGORIES = new Set([
  "Bridge",
  "Canonical Bridge",
  "Liquid Staking",
  "Liquid Restaking",
  "Restaked BTC",
  "CEX",
]);

const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

export function catOf(p: Proto): string {
  return p.category ?? "Uncategorized";
}

export function ageDays(p: Proto, asOf: string): number | null {
  if (!p.listed_at) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${p.listed_at}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.round((a - b) / 86400000));
}

export function parseSnapshot(raw: unknown): Snapshot {
  const d = raw as Snapshot;
  if (!d || typeof d !== "object") throw new Error("snapshot: not an object");
  if (!Array.isArray(d.protocols) || !Array.isArray(d.watchlist)) {
    throw new Error("snapshot: protocols/watchlist missing");
  }
  return {
    as_of: String(d.as_of),
    source: String(d.source ?? ""),
    floor_usd: Number(d.floor_usd),
    protocols: d.protocols as Proto[],
    watchlist: d.watchlist as string[],
  };
}

/** Traded comps the model is fitted on: a recorded market cap and TVL, no CEX. */
export function tradedComps(snap: Snapshot): Proto[] {
  return snap.protocols.filter(
    (p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0 && p.category !== "CEX",
  );
}

/** The house no-token rule, from the snapshot's own fields only. */
export function passesVisibleRule(p: Proto): boolean {
  if (p.gecko_id !== null || p.symbol !== null) return false;
  if (p.category !== null && EXCLUDED_CATEGORIES.has(p.category)) return false;
  if (WRAPPED_WORD.test(p.name)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (EXCHANGE_PREFIX.test(p.name)) return false;
  return true;
}

/** Board pool: every watchlist slug, plus below-floor protocols that pass the
 *  visible rule. Above the floor only the watchlist vouches for a protocol:
 *  the snapshot carries no parentProtocol field, so an above-floor protocol
 *  the watchlist leaves out may be a wrapped or staked product of a token
 *  that already trades, and it is left off the board. */
export function boardPool(snap: Snapshot): { proto: Proto; pool: "watchlist" | "early" }[] {
  const watch = new Set(snap.watchlist);
  const bySlug = new Map(snap.protocols.map((p) => [p.slug, p]));
  const out: { proto: Proto; pool: "watchlist" | "early" }[] = [];
  for (const slug of snap.watchlist) {
    const p = bySlug.get(slug);
    if (p) out.push({ proto: p, pool: "watchlist" });
  }
  for (const p of snap.protocols) {
    if (p.tvl_usd < snap.floor_usd && !watch.has(p.slug) && passesVisibleRule(p)) {
      out.push({ proto: p, pool: "early" });
    }
  }
  return out;
}

// ------------------------------------------------------------------ ridge fit

export interface Fit {
  intercept: number;
  slope: number;
  effects: Record<string, number>;
  categories: string[];
  nComps: number;
  lambda: number;
}

function solveLinear(A: number[][], b: number[]): number[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[piv][c])) piv = r;
    const tmp = M[c];
    M[c] = M[piv];
    M[piv] = tmp;
    const pv = M[c][c];
    if (Math.abs(pv) < 1e-12) continue;
    for (let j = c; j <= n; j++) M[c][j] /= pv;
    for (let r = 0; r < n; r++) {
      if (r !== c && M[r][c] !== 0) {
        const f = M[r][c];
        for (let j = c; j <= n; j++) M[r][j] -= f * M[c][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

/** Ridge regression of log(mcap) on [1, log(TVL), category dummies].
 *  The intercept and the TVL slope are unpenalised; each category effect is
 *  shrunk toward 0 (the global line) with lambda, so a category with one or
 *  two comps barely moves the prediction. */
export function fitRidge(train: Proto[], lambda = RIDGE_LAMBDA): Fit {
  const cats = [...new Set(train.map(catOf))].sort();
  const col = (p: Proto): number[] => {
    const row = [1, Math.log(p.tvl_usd)];
    for (const c of cats) row.push(catOf(p) === c ? 1 : 0);
    return row;
  };
  const X = train.map(col);
  const y = train.map((p) => Math.log(p.mcap_usd as number));
  const n = X[0].length;
  const A: number[][] = Array.from({ length: n }, () => new Array<number>(n).fill(0));
  const b: number[] = new Array<number>(n).fill(0);
  for (let k = 0; k < X.length; k++) {
    for (let i = 0; i < n; i++) {
      b[i] += X[k][i] * y[k];
      for (let j = 0; j < n; j++) A[i][j] += X[k][i] * X[k][j];
    }
  }
  for (let i = 0; i < n; i++) A[i][i] += i < 2 ? 1e-9 : lambda;
  const beta = solveLinear(A, b);
  const effects: Record<string, number> = {};
  cats.forEach((c, i) => {
    effects[c] = beta[2 + i];
  });
  return { intercept: beta[0], slope: beta[1], effects, categories: cats, nComps: train.length, lambda };
}

export function clampChange(change7d: number | null): number {
  if (change7d === null || !Number.isFinite(change7d)) return 0;
  return Math.max(-50, Math.min(100, change7d));
}

/** Growth tilt: a protocol whose TVL grew 100% in a week is worth 25% more
 *  than the fitted line, one that fell 50% is worth 12.5% less. Small on
 *  purpose: growth's residual correlation with log mcap is about -0.08, so
 *  the tilt is a reader-facing nudge, not a fitted effect. */
export function growthTilt(change7d: number | null): number {
  return 1 + GROWTH_TILT * (clampChange(change7d) / 100);
}

/** Fitted base value before the growth tilt, rounded to whole dollars. */
export function fittedBase(fit: Fit, p: Proto): number {
  const eff = fit.effects[catOf(p)] ?? 0;
  return Math.max(1, Math.round(Math.exp(fit.intercept + fit.slope * Math.log(p.tvl_usd) + eff)));
}

/** One implied value per protocol. The dashboard recomputes it from the
 *  stored fitted base and tilt with the same two roundings, so the page and
 *  board.json always agree to the dollar. */
export function predictImplied(fit: Fit, p: Proto): { base: number; tilt: number; implied: number } {
  const base = fittedBase(fit, p);
  const tilt = growthTilt(p.change_7d);
  return { base, tilt, implied: Math.max(1, Math.round(base * tilt)) };
}

export function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(xs: T[], rand: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}

// ------------------------------------------------------------------ blind test

export interface BlindFold {
  fold: number;
  medianAbsErrorPct: number;
  within2xPct: number;
  n: number;
}

export interface BlindCategory {
  category: string;
  n: number;
  medianAbsErrorPct: number;
  within2xPct: number;
}

export interface BlindTest {
  repeats: number;
  folds: number;
  nPredictions: number;
  medianAbsErrorPct: number;
  within2xPct: number;
  within3xPct: number;
  meanLogAbsError: number;
  perRepeatMedianPct: number[];
  perFold: BlindFold[];
  perCategory: BlindCategory[];
  baselineMedianAbsErrorPct: number;
  baselineWithin2xPct: number;
  baselineWithin3xPct: number;
}

export interface ErrorAcc {
  errs: number[];
  within2: number;
  within3: number;
  logAbs: number[];
}

function newAcc(): ErrorAcc {
  return { errs: [], within2: 0, within3: 0, logAbs: [] };
}

function addPred(acc: ErrorAcc, pred: number, actual: number): void {
  acc.errs.push(Math.abs(pred - actual) / actual);
  const r = Math.max(pred / actual, actual / pred);
  if (r <= 2) acc.within2++;
  if (r <= 3) acc.within3++;
  acc.logAbs.push(Math.abs(Math.log(pred / actual)));
}

function summarize(acc: ErrorAcc): { med: number; w2: number; w3: number; mlae: number } {
  const n = acc.errs.length;
  return {
    med: median(acc.errs) * 100,
    w2: (acc.within2 / n) * 100,
    w3: (acc.within3 / n) * 100,
    mlae: acc.logAbs.reduce((s, v) => s + v, 0) / n,
  };
}

/** The v1 baseline, reimplemented from its build log as a benchmark: a
 *  per-category median mcap/TVL multiple (global median where the category
 *  has fewer than 5 comps), times a growth factor and a maturity factor.
 *  It is run through the exact same splits as radar-3 so the two numbers
 *  are comparable. */
export function fitBaselineMedian(train: Proto[], asOf: string): (p: Proto) => number {
  const byCat = new Map<string, number[]>();
  for (const p of train) {
    const c = catOf(p);
    if (!byCat.has(c)) byCat.set(c, []);
    byCat.get(c)?.push((p.mcap_usd as number) / p.tvl_usd);
  }
  const global = median(train.map((p) => (p.mcap_usd as number) / p.tvl_usd));
  const mult = new Map<string, number>();
  for (const [c, vs] of byCat) mult.set(c, vs.length >= 5 ? median(vs) : global);
  return (p: Proto) => {
    const m = mult.get(catOf(p)) ?? global;
    const g = (Math.max(-60, Math.min(120, p.change_7d ?? 0)) / 100) * 0.5;
    const a = ageDays(p, asOf) ?? 365;
    const mat = 0.6 + (Math.min(a, 1095) / 1095) * 0.4;
    return Math.max(1, Math.round(p.tvl_usd * m * (1 + g) * mat));
  };
}

/** Repeated K-fold blind test, same splits for radar-3 and the v1 baseline.
 *  "Within 2x" is symmetric: the prediction lies between half and twice the
 *  actual market cap. A prediction of $1 against an actual $100 is NOT
 *  within 2x, however small its one-sided error looks. */
export function blindTest(comps: Proto[], asOf: string, repeats = 5, folds = 5): BlindTest {
  const rand = mulberry32(20261119);
  const pooled = newAcc();
  const pooledBase = newAcc();
  const perRepeatMedianPct: number[] = [];
  const perFold: BlindFold[] = [];
  const byCat = new Map<string, ErrorAcc>();
  for (let r = 0; r < repeats; r++) {
    const order = shuffled(comps, rand);
    const repAcc = newAcc();
    for (let f = 0; f < folds; f++) {
      const test = order.filter((_, i) => i % folds === f);
      const train = order.filter((_, i) => i % folds !== f);
      const fit = fitRidge(train);
      const base = fitBaselineMedian(train, asOf);
      const foldAcc = newAcc();
      for (const p of test) {
        const actual = p.mcap_usd as number;
        const pred = predictImplied(fit, p).implied;
        addPred(pooled, pred, actual);
        addPred(repAcc, pred, actual);
        addPred(foldAcc, pred, actual);
        addPred(pooledBase, base(p), actual);
        if (!byCat.has(catOf(p))) byCat.set(catOf(p), newAcc());
        addPred(byCat.get(catOf(p)) as ErrorAcc, pred, actual);
      }
      if (r === 0) {
        const s = summarize(foldAcc);
        perFold.push({ fold: f, medianAbsErrorPct: round1(s.med), within2xPct: round1(s.w2), n: test.length });
      }
    }
    perRepeatMedianPct.push(round1(median(repAcc.errs) * 100));
  }
  const s = summarize(pooled);
  const sb = summarize(pooledBase);
  const perCategory: BlindCategory[] = [...byCat.entries()]
    .filter(([, acc]) => acc.errs.length >= 4)
    .map(([category, acc]) => {
      const x = summarize(acc);
      return { category, n: acc.errs.length, medianAbsErrorPct: round1(x.med), within2xPct: round1(x.w2) };
    })
    .sort((a, b) => b.n - a.n);
  return {
    repeats,
    folds,
    nPredictions: pooled.errs.length,
    medianAbsErrorPct: round1(s.med),
    within2xPct: round1(s.w2),
    within3xPct: round1(s.w3),
    meanLogAbsError: round3(s.mlae),
    perRepeatMedianPct,
    perFold,
    perCategory,
    baselineMedianAbsErrorPct: round1(sb.med),
    baselineWithin2xPct: round1(sb.w2),
    baselineWithin3xPct: round1(sb.w3),
  };
}

export function round1(x: number): number {
  return Math.round(x * 10) / 10;
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

// ------------------------------------------------------------------ verdicts

export type Verdict = "Farm" | "Thin" | "Skip";

/** Verdicts are set on the fitted scale, not v1's: the fitted law's top
 *  implied value is about $81M, so v1's $100M Farm bar would farm nobody.
 *  Farm is the top ~5% of the board by implied value, and only when the
 *  protocol is not shrinking fast; Thin is the top quartile; the rest Skip. */
export function verdictOf(implied: number, change7d: number | null): Verdict {
  if (implied >= FARM_FLOOR_USD && (change7d === null || change7d >= -25)) return "Farm";
  if (implied >= THIN_FLOOR_USD) return "Thin";
  return "Skip";
}

export function verdictReason(v: Verdict, implied: number, change7d: number | null): string {
  if (v === "Farm") return `Implied $${Math.round(implied / 1e6)}M clears the $25M Farm bar and 7-day TVL is not falling fast.`;
  if (v === "Thin") {
    if (change7d !== null && change7d < -25) return `Implied $${Math.round(implied / 1e6)}M clears $10M, but 7-day TVL fell ${change7d.toFixed(1)}%, so it is Thin, not Farm.`;
    return `Implied $${Math.round(implied / 1e6)}M clears the $10M Thin bar but not the $25M Farm bar.`;
  }
  return `Implied $${Math.round(implied / 1e6)}M is below the $10M Thin bar: too small a launch to chase first.`;
}

// ------------------------------------------------------------------ farm plans

function gasHint(chain: string): string {
  if (chain === "Ethereum") return "$5–$40 of gas per transaction on Ethereum";
  if (chain === "Solana") return "under $0.05 of gas per transaction on Solana";
  if (chain === "Base" || chain === "Arbitrum" || chain === "Optimism" || chain === "BSC" || chain === "Binance")
    return "under $1 of gas per transaction";
  return "$1–$5 of gas per transaction";
}

function actionFor(category: string): { verb: string; thing: string; second: string } {
  switch (category) {
    case "Lending":
      return { verb: "Supply", thing: "supply collateral and borrow against it", second: "borrow a small amount against the supply and repay it" };
    case "Dexs":
      return { verb: "Swap and LP", thing: "swap into the pool and add liquidity", second: "route a second swap through a different pool on the same DEX" };
    case "Yield":
    case "Yield Aggregator":
    case "Farm":
      return { verb: "Deposit", thing: "deposit into the vault or farm", second: "try a second vault or strategy with a smaller amount" };
    case "RWA":
      return { verb: "Mint or buy", thing: "mint or buy the tokenised asset position", second: "hold the position through a full weekly cycle" };
    case "CDP":
    case "CDP Manager":
      return { verb: "Mint", thing: "open a vault and mint the stable asset against collateral", second: "adjust the vault's collateral ratio once" };
    case "Derivatives":
    case "Basis Trading":
    case "Perpetuals":
      return { verb: "Trade", thing: "open a small hedged position", second: "close and re-open the position after a funding cycle" };
    case "Restaking":
    case "Staking Pool":
      return { verb: "Restake", thing: "restake the position through the protocol", second: "delegate to a second operator or vault" };
    case "Risk Curators":
    case "Onchain Capital Allocator":
      return { verb: "Allocate", thing: "allocate into a curated vault", second: "compare the vault's allocation with a second curator vault" };
    case "Chain":
      return { verb: "Bridge and use", thing: "bridge in and use the chain's flagship app", second: "run a second transaction on a different app on the chain" };
    case "Payments":
      return { verb: "Pay", thing: "send a real payment through the protocol", second: "receive a payment back through the same rails" };
    case "Indexes":
      return { verb: "Buy the index", thing: "buy the index position", second: "rebalance the position once after a week" };
    case "Insurance":
      return { verb: "Cover", thing: "buy cover for a position you already hold", second: "file a test claim read-through so you know the process" };
    case "Prediction Market":
      return { verb: "Trade a market", thing: "take a small position in a live market", second: "trade the opposite side of a second market" };
    case "Liquid Staking":
      return { verb: "Stake", thing: "stake through the protocol", second: "use the receipt token in a second protocol" };
    default:
      return { verb: "Use", thing: "use the protocol's main function with a small amount", second: "repeat the main function a second time a week later" };
  }
}

function chainList(p: Proto): string {
  return p.chains.slice(0, 3).join(", ");
}

/** Six concrete steps per row, built from the snapshot's own fields: the
 *  protocol's category, its chains, its age and its TVL. Where the snapshot
 *  records no points program or airdrop flag, step 5 says so plainly instead
 *  of inventing one. */
export function farmPlan(p: Proto, asOf: string): string[] {
  const a = actionFor(catOf(p));
  const chain = p.chains[0] ?? "its main chain";
  const age = ageDays(p, asOf);
  const ageNote = age === null ? "with no listing date recorded" : age < 180 ? `listed only ${age} days ago, so its record is short` : `running ${age} days`;
  const steps: string[] = [
    `Set up a fresh wallet, fund it with gas money for ${chain}, and write down the seed on paper; ${gasHint(chain)}. Allow 20 minutes.`,
    `${a.verb} on ${p.name}: ${a.thing} with $50–$200 on ${chain} (${chainList(p)}), a real position, not a dust transaction. Allow 30 minutes.`,
    `Use ${p.name} again a week later, ${a.second.toLowerCase()}; weekly use is what most farming records reward, and the snapshot shows ${p.name} ${ageNote}. Allow 30 minutes a week.`,
    `Put a second, different position through ${p.name} on ${chainList(p)} so the record shows breadth, not one repeated click; keep each position above $50. Allow 30 minutes.`,
    `The snapshot records no points program, airdrop flag or farmable action for ${p.name}, so there is nothing to claim yet: keep dated screenshots and transaction hashes of steps 2–4 instead of hunting for a form. Free, 10 minutes.`,
    `Leave the positions alone for a month, then check them once: do not chase a rumoured snapshot, and unstake or exit only if the protocol's TVL falls by half or its contracts change. Allow 15 minutes.`,
  ];
  return steps;
}

export interface RowRisk {
  label: string;
  detail: string;
}

export function risksFor(p: Proto, implied: number, asOf: string): RowRisk[] {
  const risks: RowRisk[] = [];
  if (p.change_7d !== null && p.change_7d < -25) {
    risks.push({ label: "Shrinking", detail: `TVL fell ${p.change_7d.toFixed(1)}% in 7 days; a launch priced off a shrinking base is worth less than the fitted number.` });
  }
  const age = ageDays(p, asOf);
  if (age !== null && age < 180) {
    risks.push({ label: "Young record", detail: `Listed ${age} days ago, so the fitted value rests on a short track record and one bad week moves it a lot.` });
  }
  if (age === null) {
    risks.push({ label: "No listing date", detail: "The snapshot records no listing date, so maturity cannot be checked; treat the fitted value as less certain." });
  }
  if (p.chains.length === 1) {
    risks.push({ label: "Single chain", detail: `All TVL sits on ${p.chains[0]}; one chain outage or bridge halt strands the whole position.` });
  }
  if (p.tvl_usd > 500_000_000 && implied < 50_000_000) {
    risks.push({ label: "TVL-heavy, value-light", detail: "Huge TVL with a modest fitted value: the market pays far less per TVL dollar at this size, and the launch may price the same way." });
  }
  if (p.change_7d !== null && p.change_7d > 100) {
    risks.push({ label: "Spike growth", detail: `TVL rose ${p.change_7d.toFixed(0)}% in 7 days; the growth tilt is clamped, and a spike can unwind as fast as it came.` });
  }
  if (risks.length === 0) {
    risks.push({ label: "Model risk", detail: "The fitted value is a ranking, not a price: the blind test's median miss is large, so size positions to the verdict, not the dollar figure." });
  }
  return risks.slice(0, 3);
}

// ------------------------------------------------------------------ board rows

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  pool: "watchlist" | "early";
  verdict: Verdict;
  verdict_reason: string;
  fitted_base_usd: number;
  growth_tilt: number;
  category_effect: number;
  risks: RowRisk[];
  flags: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string;
  tvl_usd: number;
  mcap_usd: number;
  ratio: number;
  change_7d: number | null;
}

export interface ScatterPoint {
  slug: string;
  category: string;
  lnTvl: number;
  lnMcap: number;
}

export interface BoardBuild {
  rows: BoardRow[];
  live: LiveRow[];
  fit: Fit;
  blind: BlindTest;
  comps: ScatterPoint[];
  nProtocols: number;
  nWatchlist: number;
  nEarly: number;
  verdictCounts: Record<Verdict, number>;
  impliedTop: number;
  impliedBottom: number;
  impliedMedian: number;
}

export function buildBoard(snap: Snapshot): BoardBuild {
  const comps = tradedComps(snap);
  const fit = fitRidge(comps);
  const blind = blindTest(comps, snap.as_of);
  const pool = boardPool(snap);

  const rows: BoardRow[] = pool.map(({ proto: p, pool: poolKind }) => {
    const { base, tilt, implied } = predictImplied(fit, p);
    const verdict = verdictOf(implied, p.change_7d);
    const age = ageDays(p, snap.as_of);
    const flags: string[] = [];
    if (age !== null && age < 180) flags.push("young");
    if (p.change_7d !== null && p.change_7d < -25) flags.push("shrinking");
    if (p.change_7d !== null && p.change_7d > 25) flags.push("growing");
    if (p.chains.length === 1) flags.push("single-chain");
    if (p.chains.length >= 4) flags.push("multi-chain");
    return {
      slug: p.slug,
      name: p.name,
      rank: 0,
      implied_value_usd: implied,
      farm_steps: farmPlan(p, snap.as_of),
      category: catOf(p),
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: age,
      pool: poolKind,
      verdict,
      verdict_reason: verdictReason(verdict, implied, p.change_7d),
      fitted_base_usd: base,
      growth_tilt: tilt,
      category_effect: fit.effects[catOf(p)] ?? 0,
      risks: risksFor(p, implied, snap.as_of),
      flags,
    };
  });
  rows.sort((a, b) => b.implied_value_usd - a.implied_value_usd || (a.slug < b.slug ? -1 : 1));
  rows.forEach((r, i) => {
    r.rank = i + 1;
  });

  const live: LiveRow[] = comps
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: catOf(p),
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd as number,
      ratio: (p.mcap_usd as number) / p.tvl_usd,
      change_7d: p.change_7d,
    }))
    .sort((a, b) => b.mcap_usd - a.mcap_usd)
    .slice(0, 30);

  const verdictCounts: Record<Verdict, number> = { Farm: 0, Thin: 0, Skip: 0 };
  for (const r of rows) verdictCounts[r.verdict]++;
  const implieds = rows.map((r) => r.implied_value_usd);
  return {
    rows,
    live,
    fit,
    blind,
    comps: comps.map((p) => ({
      slug: p.slug,
      category: catOf(p),
      lnTvl: Math.log(p.tvl_usd),
      lnMcap: Math.log(p.mcap_usd as number),
    })),
    nProtocols: snap.protocols.length,
    nWatchlist: snap.watchlist.length,
    nEarly: rows.filter((r) => r.pool === "early").length,
    verdictCounts,
    impliedTop: implieds[0],
    impliedBottom: implieds[implieds.length - 1],
    impliedMedian: Math.round(median(implieds)),
  };
}

/** Nearest traded comps in the same category, by log TVL distance: the
 *  detail view's audit line, so a reader can see what the category effect
 *  rests on. */
export function nearestComps(snap: Snapshot, p: Proto, n = 3): { slug: string; name: string; tvl_usd: number; mcap_usd: number; ratio: number }[] {
  const comps = tradedComps(snap).filter((q) => catOf(q) === catOf(p) && q.slug !== p.slug);
  const lt = Math.log(p.tvl_usd);
  return comps
    .sort((a, b) => Math.abs(Math.log(a.tvl_usd) - lt) - Math.abs(Math.log(b.tvl_usd) - lt))
    .slice(0, n)
    .map((q) => ({
      slug: q.slug,
      name: q.name,
      tvl_usd: q.tvl_usd,
      mcap_usd: q.mcap_usd as number,
      ratio: (q.mcap_usd as number) / q.tvl_usd,
    }));
}

// ------------------------------------------------------------------ gate check

export function checkBoard(rows: BoardRow[], snap: Snapshot): string[] {
  const problems: string[] = [];
  if (rows.length < 100) problems.push(`board has ${rows.length} rows, fewer than 100`);
  const slugs = new Set(snap.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  rows.forEach((r, i) => {
    if (!slugs.has(r.slug)) problems.push(`row ${i}: unknown slug ${r.slug}`);
    if (seen.has(r.slug)) problems.push(`row ${i}: duplicate slug ${r.slug}`);
    seen.add(r.slug);
    if (r.rank !== i + 1) problems.push(`row ${i}: rank ${r.rank} is not ${i + 1}`);
    if (!Number.isInteger(r.implied_value_usd) || r.implied_value_usd <= 0) problems.push(`row ${i}: bad implied value`);
    if (i > 0 && r.implied_value_usd > rows[i - 1].implied_value_usd) problems.push(`row ${i}: implied value rises`);
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) problems.push(`row ${i}: ${r.farm_steps.length} farm steps`);
    for (const s of r.farm_steps) {
      const t = s.trim();
      if (t.length < 20 || t.length > 600) problems.push(`row ${i}: farm step of ${t.length} chars`);
    }
  });
  for (const slug of snap.watchlist) {
    if (!seen.has(slug)) problems.push(`watchlist slug missing: ${slug}`);
  }
  return problems;
}
