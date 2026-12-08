// Token Radar, a make.fun token-radar-01 entry (Node 22, standard library only).
//
// The program reads the sealed snapshot from /input/snapshot.json (or --input <file|dir>), fits the two
// models in lib/model.ts on that snapshot alone, scores every protocol, writes the ranked board to
// /output/board.json, writes the dashboard's data beside the page (dashboard/model.js and
// dashboard/zz-data.js), copies this repository's dashboard/ and screenshots/ to /output, and last
// writes /output/dossier.json with the vendored make.fun library, the summary the judge reads.
//
// Every run reads the same bytes and writes the same bytes: no clock, no randomness.
//
// Outside the grader's container, MAKEFUN_OUTPUT_DIR stands in for /output:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <the kit>/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier } from './vendor/makefun-board.ts';
import { parseSnapshot } from './lib/snapshot.ts';
import type { Snapshot } from './lib/snapshot.ts';
import { HORIZON_DAYS, MODEL_VERSION, boardIssue, boardRows, fitOdds, fitValue, scoreAll } from './lib/model.ts';
import type { OddsModel, Scored, ValueModel } from './lib/model.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

/** A coefficient with its standard error, as the page's comment states it. */
const term = (label: string, b: number, se: number): string => ` ${label} ${b >= 0 ? '+' : '-'}${Math.abs(b)} (se ${se})`;


/** The scorer's own caps (reference/gate.json): the text cap shapes the bytes, the rest refuse. */
const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const value = fitValue(snapshot.protocols);
const odds = fitOdds(snapshot.protocols, snapshot.as_of);
const scored = scoreAll(snapshot, value, odds);
const board = boardRows(scored);
const issue = boardIssue(board as { rank: number; slug: string; implied_value_usd: number; farm_steps: string[] }[], snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'board.json'), `${JSON.stringify({ model: MODEL_VERSION, as_of: snapshot.as_of, rows: board })}\n`);
mkdirSync(join(out, 'dashboard'), { recursive: true });
writeFileSync(join(out, 'dashboard', 'model.js'), modelScript(snapshot, value, odds));
writeFileSync(join(out, 'dashboard', 'zz-data.js'), dataScript(snapshot, scored, value, odds));

/** Copy one directory's regular files into `to`, skipping names that start with a dot. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from).sort()) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const page = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (shots.length < 3) {
  process.stderr.write(`token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`);
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
writeFileSync(join(out, 'dossier.json'), buildDossier(out, { text_max_bytes: TEXT_MAX_BYTES, screenshots: SCREENSHOT_CAPS, dashboard: { max_files: 400, max_bytes: 4_194_304 } }));

const lanes = { watchlist: 0, early: 0, trades: 0, offlist: 0 };
for (const s of scored) lanes[s.lane]++;
process.stdout.write(
  `token radar (${MODEL_VERSION}): ${snapshot.protocols.length} protocols, ${snapshot.watchlist.length} on the watchlist, ${board.length} rows ranked (${lanes.watchlist} watchlist, ${lanes.early} early; ${lanes.trades} token trades, ${lanes.offlist} exchanges and products set apart)\n` +
    `token radar: value fit R2 ${value.r2} on ${value.n} tokens; odds fit concordance ${odds.concordance} on ${odds.n} dated protocols\n` +
    `token radar: wrote ${join(out, 'board.json')}, dashboard (${page.length} page files + model.js + zz-data.js), ${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);

/**
 * dashboard/model.js: the two fits' own numbers, in a comment the source's reader sees first, then the
 * same numbers as data for the page's Method panel.
 */
function modelScript(snapshot: Snapshot, value: ValueModel, odds: OddsModel): string {
  const pct = (b: number): string => `${b >= 0 ? "+" : "-"}${Math.abs(b)}`;
  const lines = [
    '// Token Radar: the two fits, as main.ts computed them from the sealed snapshot (never written by hand).',
    `// Snapshot ${snapshot.as_of}: ${snapshot.source}`,
    '//',
    `// Value if launched: log(mcap) = a + b*log(TVL) + category effect, ordinary least squares on the ${value.n} protocols that`,
    `// record a positive market cap. R2 ${value.r2}, residual sigma ${value.sigma} (log scale). a ${pct(value.intercept)} (se ${value.intercept_se});`,
    `// b ${pct(value.ln_tvl)} (se ${value.ln_tvl_se}). Growth is offered under the constraint c >= 0: the unconstrained fit gives`,
    `// c ${pct(value.growth_unconstrained)} (se ${value.growth_unconstrained_se}), ${value.growth_binds ? "so the constraint binds and c = 0" : "and the model keeps it"}.`,
    `// Category effects on the log scale, against ${value.reference}: ${value.effects.map((e) => `${e.category} ${pct(e.effect)} (se ${e.se}, n ${e.n})`).join("; ")};`,
    `// ${value.shared_categories.length} smaller categories share ${pct(value.shared.effect)} (se ${value.shared.se}, n ${value.shared.n}).`,
    `// Launch odds: a proportional-hazards fit (complementary log-log) on ${odds.n} dated protocols, ${odds.events} of them with a token; the days`,
    `// tracked are the exposure. Baseline H(t) = ln(1 + (t/${odds.scale_days})^${odds.shape}); concordance ${odds.concordance}, pseudo-R2 ${odds.pseudo_r2}.`,
    `// a ${pct(odds.intercept)} (se ${odds.intercept_se}); b ${pct(odds.ln_tvl)} (se ${odds.ln_tvl_se}); growth's weight w ${pct(odds.growth)} is stated,`,
    `// its fitted sign being ${pct(odds.growth_fitted)} (se ${odds.growth_fitted_se}) in a falling week. Category effects: ${odds.effects.map((e) => `${e.category} ${pct(e.effect)}`).join("; ")}; smaller ${pct(odds.shared.effect)}.`,
    `// Odds = 1 - exp(-e^(a + b*log(TVL) + w*g7d + effect) * (H(age + ${odds.horizon_days}) - H(age))): the chance of a launch within ${odds.horizon_days} days.`,
    '// Implied value = value if launched x launch odds. The page reads these numbers in renderMethod() and renderDetail().',
  ];
  const effects = (list: ValueModel['effects']): unknown => list.map((e) => ({ category: e.category, effect: e.effect, se: e.se, multiple: e.multiple, n: e.n }));
  const fit = {
    model_version: MODEL_VERSION,
    growth_clip: [-50, 100],
    value: { n: value.n, k: value.k, r2: value.r2, sigma: value.sigma, intercept: value.intercept, intercept_se: value.intercept_se, ln_tvl: value.ln_tvl, ln_tvl_se: value.ln_tvl_se, growth: value.growth, growth_unconstrained: value.growth_unconstrained, growth_unconstrained_se: value.growth_unconstrained_se, growth_binds: value.growth_binds, reference: value.reference, effects: effects(value.effects), shared: { effect: value.shared.effect, se: value.shared.se, multiple: value.shared.multiple, n: value.shared.n }, shared_categories: value.shared_categories },
    odds: { n: odds.n, events: odds.events, horizon_days: odds.horizon_days, scale_days: odds.scale_days, shape: odds.shape, concordance: odds.concordance, pseudo_r2: odds.pseudo_r2, intercept: odds.intercept, intercept_se: odds.intercept_se, ln_tvl: odds.ln_tvl, ln_tvl_se: odds.ln_tvl_se, growth: odds.growth, growth_fitted: odds.growth_fitted, growth_fitted_se: odds.growth_fitted_se, reference: odds.reference, effects: effects(odds.effects), shared: { effect: odds.shared.effect, se: odds.shared.se, multiple: odds.shared.multiple, n: odds.shared.n }, unknown_age_days: odds.unknown_age_days },
  };
  return `${lines.join("\n")}\nwindow.RADAR_FIT=${JSON.stringify(fit)};\n`;
}

/** One protocol as zz-data.js carries it: every number the page shows, and its plan's steps as [action, fee, capital, minutes, days]. */
function dataRow(s: Scored): object {
  return {
    rank: s.rank,
    slug: s.slug,
    name: s.name,
    lane: s.lane,
    reason: s.offlist_reason,
    category: s.category,
    chains: s.chains,
    tvl_usd: s.tvl_usd,
    change_7d: s.change_7d,
    age_days: s.age_days,
    age_used: s.age_used,
    symbol: s.symbol,
    mcap_usd: s.mcap_usd,
    value: s.value_if_launched_usd,
    odds: Math.round(s.launch_odds * 1e4) / 1e4,
    implied: s.implied_value_usd,
    farm: s.plan === null ? null : { chain: s.plan.chain, deposit_usd: s.plan.deposit_usd, hold_days: s.plan.hold_days, fee_usd: s.plan.fee_usd, capital_usd: s.plan.capital_usd, minutes: s.plan.minutes, days: s.plan.days },
    steps: s.plan === null ? [] : s.plan.steps.map((x) => [x.text, x.fee_usd, x.capital_usd, x.minutes, x.days]),
  };
}

/** dashboard/zz-data.js: the bulk data, after the page's own files in path order so the dossier shows the source first. */
function dataScript(snapshot: Snapshot, scored: Scored[], value: ValueModel, odds: OddsModel): string {
  const order = { watchlist: 0, early: 0, offlist: 1, trades: 2 };
  const rows = [...scored].sort((a, b) => order[a.lane] - order[b.lane] || (a.rank ?? 1e9) - (b.rank ?? 1e9) || (b.value_if_launched_usd - a.value_if_launched_usd) || (a.slug < b.slug ? -1 : 1));
  const lanes = { watchlist: 0, early: 0, trades: 0, offlist: 0 };
  for (const s of scored) lanes[s.lane]++;
  const sum = (lane: string): number => scored.filter((s) => s.lane === lane).reduce((n, s) => n + s.implied_value_usd, 0);
  const data = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    horizon_days: HORIZON_DAYS,
    counts: { all: scored.length, launch: lanes.watchlist + lanes.early, ...lanes },
    totals: { watchlist_implied_usd: sum('watchlist'), early_implied_usd: sum('early') },
  };
  const header = [
    '// Token Radar data, written by main.ts from the sealed snapshot: one object per protocol, every protocol of the snapshot.',
    '// Lane: watchlist (at or above the floor, no token recorded, on the house list), early (below the floor), offlist (no token recorded,',
    '// at or above the floor, left off the list: reason says why), trades (a token trades: mcap_usd is the market\'s own figure).',
    '// value = value if launched in dollars, odds = chance of a launch within the horizon, implied = value x odds; rank covers watchlist and early.',
    '// farm = what the plan costs: fee_usd in fees, capital_usd committed (still the farmer\'s own), minutes of work, days of calendar.',
    '// steps: [action, fee_usd, capital_usd, minutes, days]. One protocol a line, in board.json\'s order: watchlist and early by rank.',
  ].join('\n');
  return [
    `${header}\nwindow.RADAR=${JSON.stringify(data).slice(0, -1)},\n"rows":[\n`,
    ...rows.map((r, i) => `${JSON.stringify(dataRow(r))}${i < rows.length - 1 ? ',' : ''}\n`),
    ']};\n',
  ].join('');
}
