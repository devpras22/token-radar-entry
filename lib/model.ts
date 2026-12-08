// The radar's value model: two fits on the snapshot's own figures, and the board they rank.
//
//   Value if launched  log(mcap) = a + b·log(TVL) + category effect
//                      ordinary least squares over every protocol that records a positive market cap
//                      (the tokens the snapshot knows), applied to each protocol that records none.
//                      A week's growth is offered to the fit, under one constraint: it may not lower a
//                      token's value. On this snapshot the unconstrained coefficient is negative, so it
//                      binds at zero and is reported beside the fit.
//   Launch odds        1 − exp( −e^(a + b·log(TVL) + w·growth7d + category effect) · (H(age+365) − H(age)) )
//                      a proportional-hazards fit (complementary log-log) over every dated protocol: its
//                      days tracked are the exposure, whether it records a token today the event, and
//                      H(t) = ln(1 + (t/scale)^shape) a log-logistic baseline whose two figures a profile
//                      search picks. a, b and the category effects are fitted; w is stated (+0.005 a
//                      point: a protocol up 20% in a week is 10% likelier to launch), because the one
//                      week in the snapshot gives growth a negative fitted sign (it was a falling week).
//                      The odds are the chance of a launch in the next 365 days, none having come yet.
//   Implied value      value if launched × launch odds.
//
// No protocol name is special-cased anywhere: the same functions score every row.

import { cloglog, concordance, ols } from './stats.ts';
import type { CloglogFit, Matrix } from './stats.ts';
import { ageDays, laneOf, offlistReason, recordsNoToken } from './snapshot.ts';
import type { Lane, Protocol, Snapshot } from './snapshot.ts';
import { farmPlan, stepText } from './farm.ts';
import type { FarmPlan } from './farm.ts';

/** Growth enters both fits within this band, in per cent: one week of +4,448% (a protocol rising from nothing) must not steer a fit. */
const GROWTH_FLOOR = -50;
const GROWTH_CAP = 100;
/** The weight a week's growth carries in the launch odds, a point of growth a unit: stated, not fitted. */
export const GROWTH_WEIGHT = 0.005;
/** A category with at least this many tokens of its own in the snapshot gets its own effect; the rest share one. */
const MIN_OWN_TOKENS = 5;
/** The horizon the launch odds are stated for, in days. */
export const HORIZON_DAYS = 365;
/** The ridge on the non-intercept terms of the odds fit: it keeps a rare category's coefficient finite. */
const ODDS_RIDGE = 1;
/** The profile search's grid for the log-logistic baseline: its scale in days and its shape. */
const SCALES = [60, 90, 120, 180, 240, 365, 548, 730, 1095, 1460, 2190];
const SHAPES = [0.4, 0.6, 0.8, 1, 1.25, 1.5, 2, 2.5, 3];
/** The odds band a board never leaves. */
const ODDS_FLOOR = 0.01;
const ODDS_CAP = 0.95;

/** The model's version label. */
export const MODEL_VERSION = 'radar-2';

const r4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const r6 = (n: number): number => Math.round(n * 1e6) / 1e6;

/** Seven-day growth as both fits read it: unreported is 0, and it is clipped to a band. */
export function growth(p: Protocol): number {
  return Math.min(GROWTH_CAP, Math.max(GROWTH_FLOOR, p.change_7d ?? 0));
}

/** One category group's term in a fit: its effect on the log scale and what it multiplies. */
export interface Effect {
  category: string | null;
  /** How the page names the group. */
  name: string;
  /** The coefficient on the log scale, against the reference category. */
  effect: number;
  se: number;
  /** exp(effect): the multiple against the reference category. */
  multiple: number;
  /** How many protocols in the fit's sample carry this effect. */
  n: number;
}

/** The category groups both fits share: which categories have an effect of their own and which pool. */
interface Groups {
  reference: string;
  /** Categories with an effect of their own, the reference first. */
  own: string[];
  /** The categories sharing one effect. */
  shared: string[];
}

/** Which categories get an effect of their own: those with MIN_OWN_TOKENS or more tokens in the snapshot, the largest as the reference. */
function groups(protocols: Protocol[]): Groups {
  const tokens = new Map<string, number>();
  for (const p of protocols) if (p.mcap_usd !== null && p.mcap_usd > 0 && p.category !== null) tokens.set(p.category, (tokens.get(p.category) ?? 0) + 1);
  const own = [...tokens.entries()].filter(([, n]) => n >= MIN_OWN_TOKENS).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([c]) => c);
  const reference = own[0] ?? 'Lending';
  const shared = [...tokens.keys()].filter((c) => !own.includes(c)).sort();
  return { reference, own, shared };
}

/** A protocol's category columns: one per own category but the reference, then the shared column. */
function categoryColumns(p: Protocol, g: Groups): number[] {
  return [...g.own.filter((c) => c !== g.reference).map((c) => (p.category === c ? 1 : 0)), p.category !== null && g.own.includes(p.category) ? 0 : 1];
}

/** The effects of one fit as the page lists them; `withGrowth` says whether a growth column sits before the category columns. */
function effectsOf(g: Groups, sample: Protocol[], beta: number[], se: number[], withGrowth: boolean): { effects: Effect[]; shared: Effect } {
  const first = withGrowth ? 3 : 2;
  const count = (cat: string | null): number => sample.filter((p) => p.category === cat).length;
  const make = (category: string | null, name: string, j: number, n: number): Effect => ({ category, name, effect: r4(beta[j]!), se: r4(se[j]!), multiple: r4(Math.exp(beta[j]!)), n });
  const rest = g.own.filter((c) => c !== g.reference);
  return {
    effects: rest.map((c, i) => make(c, c, first + i, count(c))),
    shared: make(null, 'smaller categories', first + rest.length, sample.filter((p) => g.shared.includes(p.category ?? '')).length),
  };
}

/** The category effect a protocol carries in a fit: 0 for the reference, its own, or the shared one. */
export function categoryEffect(p: Protocol, model: { reference: string; effects: Effect[]; shared: Effect }): number {
  if (p.category === model.reference) return 0;
  return (model.effects.find((e) => e.category === p.category) ?? model.shared).effect;
}

export interface ValueModel {
  n: number;
  k: number;
  r2: number;
  /** Residual standard error on the log scale. */
  sigma: number;
  intercept: number;
  intercept_se: number;
  ln_tvl: number;
  ln_tvl_se: number;
  /** The coefficient growth carries in the model: 0 when the constraint binds. */
  growth: number;
  /** The coefficient the unconstrained fit gives growth, and its standard error. */
  growth_unconstrained: number;
  growth_unconstrained_se: number;
  growth_binds: boolean;
  reference: string;
  effects: Effect[];
  shared: Effect;
  shared_categories: string[];
}

/**
 * Fits value if launched: ordinary least squares of log market cap on log TVL and category effects,
 * over every protocol that records a positive market cap, with growth constrained to zero or more.
 */
export function fitValue(protocols: Protocol[]): ValueModel {
  const sample = protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const g = groups(protocols);
  const base = (p: Protocol): number[] => [1, Math.log(Math.max(p.tvl_usd, 1))];
  const y = sample.map((p) => Math.log(p.mcap_usd!));
  const free = ols(sample.map((p) => [...base(p), growth(p), ...categoryColumns(p, g)]), y);
  if (free === null) throw new Error('value fit: the design matrix is singular');
  const growth_binds = free.beta[2]! < 0;
  const used = growth_binds ? ols(sample.map((p) => [...base(p), ...categoryColumns(p, g)]), y) : free;
  if (used === null) throw new Error('value fit: the constrained design matrix is singular');
  const { effects, shared } = effectsOf(g, sample, used.beta, used.se, !growth_binds);
  return {
    n: used.n,
    k: used.k,
    r2: r4(used.r2),
    sigma: r4(used.sigma),
    intercept: r4(used.beta[0]!),
    intercept_se: r4(used.se[0]!),
    ln_tvl: r4(used.beta[1]!),
    ln_tvl_se: r4(used.se[1]!),
    growth: growth_binds ? 0 : r6(used.beta[2]!),
    growth_unconstrained: r6(free.beta[2]!),
    growth_unconstrained_se: r6(free.se[2]!),
    growth_binds,
    reference: g.reference,
    effects,
    shared,
    shared_categories: g.shared,
  };
}

/** The fitted log market cap and the category effect it carries. */
export function logValue(p: Protocol, model: ValueModel): { log_value: number; category_effect: number } {
  const category_effect = categoryEffect(p, model);
  return { log_value: model.intercept + model.ln_tvl * Math.log(Math.max(p.tvl_usd, 1)) + model.growth * growth(p) + category_effect, category_effect };
}

export interface OddsModel {
  n: number;
  events: number;
  horizon_days: number;
  scale_days: number;
  shape: number;
  concordance: number;
  pseudo_r2: number;
  log_lik: number;
  intercept: number;
  intercept_se: number;
  ln_tvl: number;
  ln_tvl_se: number;
  /** The weight growth carries: stated. */
  growth: number;
  /** The coefficient the fit would give growth, and its standard error. */
  growth_fitted: number;
  growth_fitted_se: number;
  reference: string;
  effects: Effect[];
  shared: Effect;
  /** The age given to a protocol whose tracking day the snapshot does not name: the median of the dated ones that record no token. */
  unknown_age_days: number;
}

/** The log-logistic cumulative baseline hazard H(t) = ln(1 + (t/scale)^shape). */
export function cumulativeHazard(t: number, scale: number, shape: number): number {
  return Math.log1p(Math.pow(Math.max(t, 0) / scale, shape));
}

/**
 * Fits launch odds: a complementary log-log regression of "records a token" on log TVL and category,
 * each protocol's days tracked as its exposure and growth at its stated weight, over every dated
 * protocol. The baseline's scale and shape are chosen from a grid by the likelihood.
 */
export function fitOdds(protocols: Protocol[], asOf: string): OddsModel {
  const dated = (p: Protocol): number | null => {
    const a = ageDays(asOf, p.listed_at);
    return a === null || a < 1 ? null : a;
  };
  const sample = protocols.filter((p) => dated(p) !== null && p.tvl_usd > 0);
  const g = groups(protocols);
  const X: Matrix = sample.map((p) => [1, Math.log(Math.max(p.tvl_usd, 1)), ...categoryColumns(p, g)]);
  const y = sample.map((p) => (recordsNoToken(p) ? 0 : 1));
  const ages = sample.map((p) => dated(p)!);
  const stated = sample.map((p) => GROWTH_WEIGHT * growth(p));
  const ridge = X[0]!.map((_, j) => (j === 0 ? 0 : ODDS_RIDGE));
  let best: { fit: CloglogFit; scale: number; shape: number } | null = null;
  for (const scale of SCALES) {
    for (const shape of SHAPES) {
      const fit = cloglog(X, y, ages.map((a, i) => cumulativeHazard(a, scale, shape) + stated[i]!), ridge, best === null ? -Infinity : best.fit.logLik - 60);
      if (fit !== null && fit.converged && (best === null || fit.logLik > best.fit.logLik)) best = { fit, scale, shape };
    }
  }
  if (best === null) throw new Error('odds fit: no baseline converged');
  const { fit, scale, shape } = best;
  const nullFit = cloglog(sample.map(() => [1]), y, ages.map((a) => cumulativeHazard(a, scale, shape)));
  const free = cloglog(sample.map((p) => [1, Math.log(Math.max(p.tvl_usd, 1)), growth(p), ...categoryColumns(p, g)]), y, ages.map((a) => cumulativeHazard(a, scale, shape)), [0, ODDS_RIDGE, 0, ...new Array<number>(categoryColumns(sample[0]!, g).length).fill(ODDS_RIDGE)]);
  const { effects, shared } = effectsOf(g, sample, fit.beta, fit.se, false);
  const noTokenAges = protocols.filter((p) => recordsNoToken(p) && dated(p) !== null).map((p) => dated(p)!).sort((a, b) => a - b);
  return {
    n: sample.length,
    events: y.reduce((s, v) => s + v, 0),
    horizon_days: HORIZON_DAYS,
    scale_days: scale,
    shape,
    concordance: r4(concordance(fit.fitted, y)),
    pseudo_r2: r4(nullFit === null ? 0 : 1 - fit.logLik / nullFit.logLik),
    log_lik: r4(fit.logLik),
    intercept: r4(fit.beta[0]!),
    intercept_se: r4(fit.se[0]!),
    ln_tvl: r4(fit.beta[1]!),
    ln_tvl_se: r4(fit.se[1]!),
    growth: GROWTH_WEIGHT,
    growth_fitted: free === null ? NaN : r6(free.beta[2]!),
    growth_fitted_se: free === null ? NaN : r6(free.se[2]!),
    reference: g.reference,
    effects,
    shared,
    unknown_age_days: noTokenAges.length > 0 ? noTokenAges[Math.floor(noTokenAges.length / 2)]! : 365,
  };
}

/** The chance, 0 to 1, that a protocol still recording no token launches one within the horizon. */
export function launchOdds(p: Protocol, age: number | null, model: OddsModel): { odds: number; hazard_multiplier: number; age_used: number } {
  const age_used = age ?? model.unknown_age_days;
  const linear = model.intercept + model.ln_tvl * Math.log(Math.max(p.tvl_usd, 1)) + model.growth * growth(p) + categoryEffect(p, model);
  const hazard_multiplier = Math.exp(linear);
  const between = cumulativeHazard(age_used + model.horizon_days, model.scale_days, model.shape) - cumulativeHazard(age_used, model.scale_days, model.shape);
  const odds = Math.min(ODDS_CAP, Math.max(ODDS_FLOOR, 1 - Math.exp(-hazard_multiplier * between)));
  return { odds, hazard_multiplier, age_used };
}

/** One scored protocol: every number the page shows for it. */
export interface Scored {
  slug: string;
  name: string;
  lane: Lane;
  /** Why an off-list protocol is off the watchlist. */
  offlist_reason: string | null;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  age_days: number | null;
  age_used: number;
  symbol: string | null;
  mcap_usd: number | null;
  value_if_launched_usd: number;
  log_value: number;
  category_effect: number;
  launch_odds: number;
  hazard_multiplier: number;
  implied_value_usd: number;
  rank: number | null;
  plan: FarmPlan | null;
  farm_steps: string[];
}

/** Scores every protocol; ranks the two launch lanes (the watchlist and the early ones) together by implied value. */
export function scoreAll(snapshot: Snapshot, value: ValueModel, odds: OddsModel): Scored[] {
  const watchlist = new Set(snapshot.watchlist);
  const scored = snapshot.protocols.map((p): Scored => {
    const lane = laneOf(p, watchlist, snapshot.floor_usd);
    const age = ageDays(snapshot.as_of, p.listed_at);
    const { log_value, category_effect } = logValue(p, value);
    const o = launchOdds(p, age, odds);
    const v = Math.exp(log_value);
    const plan = lane === 'trades' ? null : farmPlan(p, snapshot.as_of, age);
    return {
      slug: p.slug,
      name: p.name,
      lane,
      offlist_reason: lane === 'offlist' ? offlistReason(p) : null,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      change_7d: p.change_7d,
      age_days: age,
      age_used: o.age_used,
      symbol: p.symbol,
      mcap_usd: p.mcap_usd,
      value_if_launched_usd: Math.round(v),
      log_value,
      category_effect,
      launch_odds: o.odds,
      hazard_multiplier: o.hazard_multiplier,
      implied_value_usd: Math.max(1, Math.round(v * o.odds)),
      rank: null,
      plan,
      farm_steps: plan === null ? [] : plan.steps.map(stepText),
    };
  });
  const launchers = scored.filter((s) => s.lane === 'watchlist' || s.lane === 'early').sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || (a.slug < b.slug ? -1 : 1));
  launchers.forEach((s, i) => {
    s.rank = i + 1;
  });
  return scored;
}

/** The gate's board.json rows: the two launch lanes, ranked. */
export function boardRows(scored: Scored[]): object[] {
  return scored
    .filter((s) => s.rank !== null)
    .sort((a, b) => a.rank! - b.rank!)
    .map((s) => ({
      rank: s.rank,
      slug: s.slug,
      name: s.name,
      lane: s.lane,
      category: s.category,
      chains: s.chains,
      tvl_usd: s.tvl_usd,
      change_7d: s.change_7d,
      age_days: s.age_days,
      value_if_launched_usd: s.value_if_launched_usd,
      launch_odds: r4(s.launch_odds),
      implied_value_usd: s.implied_value_usd,
      farm: s.plan === null ? null : { chain: s.plan.chain, fee_usd: s.plan.fee_usd, capital_usd: s.plan.capital_usd, minutes: s.plan.minutes, days: s.plan.days },
      farm_steps: s.farm_steps,
    }));
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(rows: { rank: number; slug: string; implied_value_usd: number; farm_steps: string[] }[], snapshot: Snapshot): string | null {
  const slugs = new Set(rows.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (rows.length < 100 || rows.length > 4000) return `the board holds ${rows.length} rows`;
  const ranks = rows.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < rows.length; i++) if (rows[i]!.implied_value_usd > rows[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (rows.length >= 2 && rows[0]!.implied_value_usd === rows[rows.length - 1]!.implied_value_usd) return `all ${rows.length} rows share one implied value`;
  for (const r of rows) {
    if (r.implied_value_usd <= 0 || !Number.isSafeInteger(r.implied_value_usd)) return `${r.slug} has implied value ${r.implied_value_usd}`;
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.trim().length < 20 || s.trim().length > 600) return `${r.slug} has a farm step of ${s.trim().length} characters`;
  }
  return null;
}
