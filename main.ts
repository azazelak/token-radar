// Token Radar v2 — entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot, builds the radar-3 board, and writes the output
// tree the gate checks: board.json, data.js, dashboard/, screenshots/ and
// dossier.json (via the vendored buildDossier). Deterministic: two runs over
// the same snapshot write the same bytes. No network, no clock in the output.

import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDossier } from "./vendor/makefun-board.ts";
import {
  buildBoard,
  checkBoard,
  MODEL_ID,
  nearestComps,
  parseSnapshot,
} from "./lib/model.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function arg(name: string): string | null {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

function findInput(explicit: string | null): string {
  if (explicit) {
    const p = resolve(explicit);
    if (existsSync(join(p, "snapshot.json"))) return join(p, "snapshot.json");
    return p;
  }
  if (existsSync("/input/snapshot.json")) return "/input/snapshot.json";
  const kit = join(HERE, "..", "token-radar-01-kit", "token-radar-01-kit", "input", "snapshot.json");
  if (existsSync(kit)) return kit;
  return join(HERE, "input", "snapshot.json");
}

function main(): void {
  const outDir = process.env.MAKEFUN_OUTPUT_DIR
    ? resolve(process.env.MAKEFUN_OUTPUT_DIR)
    : resolve("/output");
  const inputPath = findInput(arg("--input"));
  const snap = parseSnapshot(JSON.parse(readFileSync(inputPath, "utf8")));
  const build = buildBoard(snap);
  const problems = checkBoard(build.rows, snap);
  if (problems.length > 0) {
    for (const p of problems) console.error(`gate: ${p}`);
    process.exitCode = 1;
    return;
  }

  mkdirSync(outDir, { recursive: true });
  mkdirSync(join(outDir, "dashboard"), { recursive: true });
  mkdirSync(join(outDir, "screenshots"), { recursive: true });

  // board.json: the ranked board the gate reads.
  const board = {
    model: MODEL_ID,
    as_of: snap.as_of,
    floor_usd: snap.floor_usd,
    rows: build.rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      rank: r.rank,
      implied_value_usd: r.implied_value_usd,
      farm_steps: r.farm_steps,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      pool: r.pool,
      verdict: r.verdict,
    })),
  };
  writeFileSync(join(outDir, "board.json"), `${JSON.stringify(board, null, 2)}\n`, "utf8");

  // data.js: everything the dashboard renders from, including the numbers
  // the detail view recomputes with. Nearest comps are precomputed here so
  // the page never needs the full snapshot.
  const data = {
    model: MODEL_ID,
    as_of: snap.as_of,
    source: snap.source,
    floor_usd: snap.floor_usd,
    n_protocols: build.nProtocols,
    n_watchlist: build.nWatchlist,
    n_early: build.nEarly,
    verdict_counts: build.verdictCounts,
    implied_top: build.impliedTop,
    implied_bottom: build.impliedBottom,
    implied_median: build.impliedMedian,
    fit: {
      intercept: build.fit.intercept,
      slope: build.fit.slope,
      lambda: build.fit.lambda,
      n_comps: build.fit.nComps,
      effects: build.fit.effects,
    },
    blind: build.blind,
    rows: build.rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      rank: r.rank,
      implied: r.implied_value_usd,
      fitted_base: r.fitted_base_usd,
      tilt: r.growth_tilt,
      category: r.category,
      effect: r.category_effect,
      chains: r.chains,
      tvl: r.tvl_usd,
      change: r.change_7d,
      age: r.age_days,
      pool: r.pool,
      verdict: r.verdict,
      reason: r.verdict_reason,
      steps: r.farm_steps,
      risks: r.risks,
      flags: r.flags,
      comps: nearestComps(snap, { slug: r.slug, name: r.name, category: r.category, chains: r.chains, tvl_usd: r.tvl_usd, change_7d: r.change_7d, mcap_usd: null, listed_at: null, gecko_id: null, symbol: null }),
    })),
    live: build.live,
    scatter: build.comps,
  };
  writeFileSync(join(outDir, "data.js"), `window.TOKEN_RADAR = ${JSON.stringify(data)};\n`, "utf8");

  // dashboard/ and screenshots/ are copied verbatim from the repo.
  for (const name of readdirSync(join(HERE, "dashboard"))) {
    cpSync(join(HERE, "dashboard", name), join(outDir, "dashboard", name));
  }
  for (const name of readdirSync(join(HERE, "screenshots"))) {
    cpSync(join(HERE, "screenshots", name), join(outDir, "screenshots", name));
  }

  const dossier = buildDossier(outDir, { text_max_bytes: 65536 });
  writeFileSync(join(outDir, "dossier.json"), dossier);

  console.log(`token-radar v2 (${MODEL_ID}): ${build.rows.length} rows, ` +
    `Farm ${build.verdictCounts.Farm} / Thin ${build.verdictCounts.Thin} / Skip ${build.verdictCounts.Skip}, ` +
    `implied $${build.impliedTop.toLocaleString("en-US")} -> $${build.impliedBottom.toLocaleString("en-US")}, ` +
    `blind median miss ${build.blind.medianAbsErrorPct}% (v1 baseline ${build.blind.baselineMedianAbsErrorPct}%), ` +
    `within 2x ${build.blind.within2xPct}% (baseline ${build.blind.baselineWithin2xPct}%), ` +
    `dossier ${dossier.length} bytes`);
}

main();
