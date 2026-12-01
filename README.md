# token-radar

Token Radar v2 for the make.fun `token-radar-01` bounty: a program that reads
a sealed DefiLlama snapshot and writes a dashboard ranking pre-token
protocols by implied launch value, each with a farm plan.

## Model (radar-3)

Log-space ridge regression over the traded protocols in the snapshot:
`log(market cap) ~ intercept + slope * log(TVL) + category effect`, with the
category effects shrunk toward the global line, plus a small tilt from the
protocol's 7-day TVL change. Fitted slope is about 0.48 — market cap grows
far slower than TVL, so a plain TVL multiple overvalues the giants.

Blind test: repeated 5-fold cross-validation over the traded comps, scored
against real market caps, with the v1 per-category-median model run through
the same splits as a baseline. See the dashboard's Model tab for the numbers.

## Run it

```sh
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <path to snapshot.json>
```

`main.ts` (Node 22, standard library only) writes `board.json`, `data.js`,
`dashboard/`, `screenshots/` and `dossier.json` into the output directory.
Two runs over the same snapshot write the same bytes.

## Layout

- `main.ts` — entrypoint: reads the snapshot, writes the output tree.
- `lib/model.ts` — the radar-3 model, blind test, verdicts, farm plans, board builder.
- `vendor/makefun-board.ts` — make.fun's dossier library, copied unchanged from the kit.
- `dashboard/` — the static page (no network): board, live-token tab, model panel, detail view.
- `screenshots/` — three renders of the dashboard at 1440x900.

The snapshot is the only data source. Nothing is scraped live, and no
funding round, FDV or farm action is invented: where the snapshot records no
farmable action, the plan says so. Implied values are this entry's claims,
never the house's, and "records no token" means the snapshot records none.
