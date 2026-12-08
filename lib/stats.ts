// Dense least squares, ridge and a complementary log-log fit: everything the radar's two models need,
// written for the Node standard library alone (no linear algebra package exists there).

export type Matrix = number[][];

/** Solves A x = b by Gauss-Jordan elimination with partial pivoting. Null when A is singular. */
export function solve(A: Matrix, b: number[]): number[] | null {
  const n = b.length;
  const m = A.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[piv]![c]!)) piv = r;
    if (!(Math.abs(m[piv]![c]!) > 1e-13)) return null;
    if (piv !== c) [m[c], m[piv]] = [m[piv]!, m[c]!];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  return m.map((row, i) => row[n]! / row[i]!);
}

/** The inverse of a square matrix, column by column through solve(). Null when singular. */
export function invert(A: Matrix): Matrix | null {
  const n = A.length;
  const cols: number[][] = [];
  for (let j = 0; j < n; j++) {
    const e = new Array<number>(n).fill(0);
    e[j] = 1;
    const col = solve(A, e);
    if (col === null) return null;
    cols.push(col);
  }
  return A.map((_, i) => cols.map((col) => col[i]!));
}

/** X' X, with `penalty[j]` added to the diagonal (a ridge on column j; 0 for none). */
function crossProducts(X: Matrix, w: number[], penalty: number[]): Matrix {
  const k = X[0]!.length;
  const out = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < X.length; i++) {
    const row = X[i]!;
    for (let a = 0; a < k; a++) {
      const wa = w[i]! * row[a]!;
      for (let b = a; b < k; b++) out[a]![b]! += wa * row[b]!;
    }
  }
  for (let a = 0; a < k; a++) {
    out[a]![a]! += penalty[a]!;
    for (let b = 0; b < a; b++) out[a]![b] = out[b]![a]!;
  }
  return out;
}

function crossMoment(X: Matrix, w: number[], z: number[]): number[] {
  const out = new Array<number>(X[0]!.length).fill(0);
  for (let i = 0; i < X.length; i++) {
    const wz = w[i]! * z[i]!;
    const row = X[i]!;
    for (let a = 0; a < out.length; a++) out[a]! += wz * row[a]!;
  }
  return out;
}

export interface LinearFit {
  beta: number[];
  /** Standard error of each coefficient (the ridge ignored). */
  se: number[];
  n: number;
  k: number;
  r2: number;
  /** The residual standard error, in the units of y. */
  sigma: number;
  fitted: number[];
  resid: number[];
}

/** Ordinary least squares y = X beta + e, with an optional ridge on given columns. */
export function ols(X: Matrix, y: number[], penalty: number[] = new Array<number>(X[0]!.length).fill(0)): LinearFit | null {
  const n = y.length;
  const k = X[0]!.length;
  const ones = new Array<number>(n).fill(1);
  const XtX = crossProducts(X, ones, penalty);
  const beta = solve(XtX, crossMoment(X, ones, y));
  if (beta === null) return null;
  const fitted = X.map((row) => row.reduce((s, v, j) => s + v * beta[j]!, 0));
  const resid = y.map((v, i) => v - fitted[i]!);
  const mean = y.reduce((s, v) => s + v, 0) / n;
  const tss = y.reduce((s, v) => s + (v - mean) ** 2, 0);
  const rss = resid.reduce((s, v) => s + v * v, 0);
  const sigma = Math.sqrt(rss / Math.max(1, n - k));
  const inv = invert(XtX.map((row, i) => row.map((v, j) => (i === j ? v - penalty[i]! : v))));
  const se = beta.map((_, j) => {
    const v = inv === null ? NaN : inv[j]![j]!;
    return v > 0 ? sigma * Math.sqrt(v) : NaN;
  });
  return { beta, se, n, k, r2: tss > 0 ? 1 - rss / tss : 0, sigma, fitted, resid };
}

export interface CloglogFit {
  beta: number[];
  se: number[];
  /** The maximised log-likelihood, ridge aside. */
  logLik: number;
  iterations: number;
  converged: boolean;
  fitted: number[];
}

/** The linear predictor is capped here: exp(exp(6.55)) is 700, the last hazard whose survival exp(-700) still prints. */
const ETA_CAP = 6.55;

/** One observation of a cloglog fit at a linear predictor eta: the hazard e = exp(eta), the survival s = exp(-e), and the weight and the response IRLS works with. */
function cloglogTerms(eta: number, y: number, offset: number): { logLik: number; w: number; z: number } {
  const e = Math.exp(Math.min(eta, ETA_CAP));
  const s = Math.exp(-e);
  const oneMinus = -Math.expm1(-e);
  const dmu = e * s;
  return { logLik: y === 1 ? Math.log(Math.max(oneMinus, 1e-300)) : -e, w: (dmu * dmu) / (oneMinus * s), z: eta - offset + (y - (1 - s)) / dmu };
}

/**
 * A complementary log-log regression P(y = 1) = 1 - exp(-exp(X beta + offset)), the grouped form of a
 * proportional-hazards model: the offset carries the exposure. Fitted by iteratively reweighted least
 * squares with step halving; `penalty` is a ridge on the columns it names, which keeps a coefficient
 * finite where a category separates perfectly.
 */
/** An optional `floor`: a fit whose log-likelihood is still below it after twenty iterations is abandoned (a profile search needs no hopeless candidate). */
export function cloglog(X: Matrix, y: number[], offset: number[], penalty: number[] = new Array<number>(X[0]!.length).fill(0), floor = -Infinity): CloglogFit | null {
  const n = y.length;
  const k = X[0]!.length;
  const etaOf = (beta: number[], i: number): number => X[i]!.reduce((s, v, j) => s + v * beta[j]!, 0) + offset[i]!;
  const logLik = (beta: number[]): number => {
    let ll = 0;
    for (let i = 0; i < n; i++) ll += cloglogTerms(etaOf(beta, i), y[i]!, offset[i]!).logLik;
    return ll;
  };
  let beta = new Array<number>(k).fill(0);
  let ll = logLik(beta);
  if (!Number.isFinite(ll)) return null;
  let converged = false;
  let iterations = 0;
  for (let iter = 1; iter <= 100 && !converged; iter++) {
    iterations = iter;
    const w = new Array<number>(n).fill(0);
    const z = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) {
      const t = cloglogTerms(etaOf(beta, i), y[i]!, offset[i]!);
      w[i] = t.w;
      z[i] = t.z;
    }
    const step = solve(crossProducts(X, w, penalty), crossMoment(X, w, z));
    if (step === null || step.some((v) => !Number.isFinite(v))) return null;
    let t = 1;
    let next = step;
    let nextLl = -Infinity;
    for (let tries = 0; tries < 40; tries++) {
      next = beta.map((b, j) => b + t * (step[j]! - b));
      nextLl = logLik(next);
      if (nextLl >= ll - 1e-9) break;
      t /= 2;
    }
    if (!Number.isFinite(nextLl) || nextLl < ll - 1e-9) return null;
    const gain = nextLl - ll;
    beta = next;
    ll = nextLl;
    if (Math.abs(gain) < 1e-11) converged = true;
    if (iter >= 20 && ll < floor) return null;
  }
  const w = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) w[i] = cloglogTerms(etaOf(beta, i), y[i]!, offset[i]!).w;
  const inv = invert(crossProducts(X, w, new Array<number>(k).fill(0)));
  const se = beta.map((_, j) => {
    const v = inv === null ? NaN : inv[j]![j]!;
    return v > 0 ? Math.sqrt(v) : NaN;
  });
  const fitted = X.map((_, i) => 1 - Math.exp(-Math.exp(Math.min(etaOf(beta, i), ETA_CAP))));
  return { beta, se, logLik: ll, iterations, converged, fitted };
}

/** Ranks of values, ties given their average rank: what a concordance needs. */
export function ranks(values: number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Array<number>(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    const r = (i + j) / 2 + 1;
    for (let t = i; t <= j; t++) out[order[t]![1]] = r;
    i = j + 1;
  }
  return out;
}

/** Somers' D concordance between a score and a 0/1 outcome: pairs it orders right less those it orders wrong, over all pairs. */
export function concordance(score: number[], y: number[]): number {
  const hi = score.filter((_, i) => y[i] === 1);
  const lo = score.filter((_, i) => y[i] === 0);
  let right = 0;
  let wrong = 0;
  for (const a of hi) {
    for (const b of lo) {
      if (a > b) right++;
      else if (a < b) wrong++;
    }
  }
  const pairs = right + wrong;
  return pairs > 0 ? (right - wrong) / pairs : 0;
}
