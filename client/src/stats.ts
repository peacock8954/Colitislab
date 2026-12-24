/* Exploratory statistics for ColitisLab graphs.
   Pure functions, no dependencies. P-values are computed from the standard
   t / F / chi-square distributions (regularised incomplete beta & gamma),
   Mann-Whitney is exact when there are no ties (normal approximation with
   tie correction otherwise), and Tukey HSD p-values use the studentised
   range distribution evaluated by numerical integration.
   These are for day-to-day exploration in the lab; confirm publication
   statistics (especially repeated-measures models) in Prism / R. */

export interface Descriptive {
  n: number;
  mean: number;
  sd: number;
  sem: number;
  median: number;
  min: number;
  max: number;
}

export function descriptive(values: number[]): Descriptive | null {
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return null;
  const sorted = [...v].sort((a, b) => a - b);
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd =
    v.length > 1
      ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / (v.length - 1))
      : 0;
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? (sorted[mid] as number)
      : ((sorted[mid - 1] as number) + (sorted[mid] as number)) / 2;
  return {
    n: v.length,
    mean,
    sd,
    sem: v.length > 1 ? sd / Math.sqrt(v.length) : 0,
    median,
    min: sorted[0] as number,
    max: sorted[sorted.length - 1] as number,
  };
}

export function stars(p: number | null | undefined): string {
  if (p === null || p === undefined || Number.isNaN(p)) return "";
  if (p < 0.0001) return "****";
  if (p < 0.001) return "***";
  if (p < 0.01) return "**";
  if (p < 0.05) return "*";
  return "ns";
}

export function formatP(p: number | null | undefined): string {
  if (p === null || p === undefined || Number.isNaN(p)) return "—";
  if (p <= 0) return "p < 1e-12";
  if (p < 0.0001) return `p = ${p.toExponential(2)}`;
  return `p = ${p.toFixed(4)}`;
}

/* ---------- distribution helpers ---------- */

function lnGamma(z: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.sin(Math.PI * z)) - lnGamma(1 - z);
  const zz = z - 1;
  let x = c[0] as number;
  for (let i = 1; i < c.length; i++) x += (c[i] as number) / (zz + i);
  const t = zz + c.length - 1.5;
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x);
}

/** Regularised incomplete beta I_x(a,b), continued-fraction evaluation. */
function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    lnGamma(a + b) - lnGamma(a) - lnGamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  const cf = (aa: number, bb: number, xx: number) => {
    const MAXIT = 200;
    const EPS = 3e-12;
    const FPMIN = 1e-300;
    const qab = aa + bb;
    const qap = aa + 1;
    const qam = aa - 1;
    let c = 1;
    let d = 1 - (qab * xx) / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= MAXIT; m++) {
      const m2 = 2 * m;
      let aaStep = (m * (bb - m) * xx) / ((qam + m2) * (aa + m2));
      d = 1 + aaStep * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aaStep / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      h *= d * c;
      aaStep = (-(aa + m) * (qab + m) * xx) / ((aa + m2) * (qap + m2));
      d = 1 + aaStep * d;
      if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aaStep / c;
      if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < EPS) break;
    }
    return h;
  };
  if (x < (a + 1) / (a + b + 2)) return (bt * cf(a, b, x)) / a;
  return 1 - (bt * cf(b, a, 1 - x)) / b;
}

/** Regularised upper incomplete gamma Q(a,x) = P(Gamma(a) > x). */
function gammaIncUpper(a: number, x: number): number {
  if (x <= 0) return 1;
  if (x < a + 1) {
    // Series for P(a,x), then Q = 1 - P.
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 0; n < 500; n++) {
      ap += 1;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    const p = sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
    return Math.min(1, Math.max(0, 1 - p));
  }
  // Continued fraction for Q(a,x) directly.
  const FPMIN = 1e-300;
  let b = x + 1 - a;
  let c = 1 / FPMIN;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    c = b + an / c;
    if (Math.abs(c) < FPMIN) c = FPMIN;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  const q = Math.exp(-x + a * Math.log(x) - lnGamma(a)) * h;
  return Math.min(1, Math.max(0, q));
}

export function normalCdf(z: number): number {
  // Via the incomplete gamma: Phi(z) = 0.5 * erfc(-z / sqrt(2)).
  const x = (z * z) / 2;
  const q = gammaIncUpper(0.5, x); // erfc(|z|/sqrt(2))
  return z >= 0 ? 1 - 0.5 * q : 0.5 * q;
}

function tTwoSidedP(t: number, df: number): number {
  if (!Number.isFinite(t)) return 0;
  const x = df / (df + t * t);
  return Math.min(1, betaInc(df / 2, 0.5, x));
}

function fUpperP(f: number, df1: number, df2: number): number {
  if (!Number.isFinite(f)) return 0;
  if (f <= 0) return 1;
  const x = df2 / (df2 + df1 * f);
  return Math.min(1, betaInc(df2 / 2, df1 / 2, x));
}

function chiSquareUpperP(x: number, df: number): number {
  if (x <= 0) return 1;
  return gammaIncUpper(df / 2, x / 2);
}

/** Inverse t CDF (two-sided critical value) by bisection, for 95% CIs. */
function tCritical(df: number, alpha = 0.05): number {
  let lo = 0;
  let hi = 100;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    if (tTwoSidedP(mid, df) > alpha) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/* ---------- two-group tests ---------- */

export interface WelchResult {
  t: number;
  df: number;
  p: number;
  diff: number;
  ciLow: number;
  ciHigh: number;
}

export function welchT(a: number[], b: number[]): WelchResult | null {
  const da = descriptive(a);
  const db = descriptive(b);
  if (!da || !db || da.n < 2 || db.n < 2) return null;
  const diff = da.mean - db.mean;
  const va = (da.sd * da.sd) / da.n;
  const vb = (db.sd * db.sd) / db.n;
  const se = Math.sqrt(va + vb);
  if (se === 0) {
    return {
      t: diff === 0 ? 0 : Number.POSITIVE_INFINITY,
      df: da.n + db.n - 2,
      p: diff === 0 ? 1 : 0,
      diff,
      ciLow: diff,
      ciHigh: diff,
    };
  }
  const t = diff / se;
  const df = ((va + vb) ** 2) / (va ** 2 / (da.n - 1) + vb ** 2 / (db.n - 1));
  const crit = tCritical(df);
  return { t, df, p: tTwoSidedP(t, df), diff, ciLow: diff - crit * se, ciHigh: diff + crit * se };
}

export interface MannWhitneyResult {
  u: number;
  p: number;
  method: "exact" | "normal approximation (tie-corrected)";
}

export function mannWhitney(a: number[], b: number[]): MannWhitneyResult | null {
  const n1 = a.length;
  const n2 = b.length;
  if (n1 < 1 || n2 < 1) return null;
  const combined = [
    ...a.map((v) => ({ v, group: 0 })),
    ...b.map((v) => ({ v, group: 1 })),
  ].sort((x, y) => x.v - y.v);
  // Average ranks, tracking ties.
  const ranks = new Array<number>(combined.length);
  let hasTies = false;
  let tieCorrection = 0;
  let i = 0;
  while (i < combined.length) {
    let j = i;
    while (j + 1 < combined.length && (combined[j + 1] as { v: number }).v === (combined[i] as { v: number }).v) j++;
    if (j > i) {
      hasTies = true;
      const t = j - i + 1;
      tieCorrection += t ** 3 - t;
    }
    const avgRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k++) ranks[k] = avgRank;
    i = j + 1;
  }
  let rankSum1 = 0;
  combined.forEach((item, idx) => {
    if (item.group === 0) rankSum1 += ranks[idx] as number;
  });
  const u1 = rankSum1 - (n1 * (n1 + 1)) / 2;
  const u = Math.min(u1, n1 * n2 - u1);

  if (!hasTies && n1 * n2 <= 900) {
    // Exact distribution of U by dynamic programming over probabilities:
    // dp[i][j][u] built iteratively; counts normalised at the end.
    const maxU = n1 * n2;
    // Standard recurrence: f(i,j,u) = f(i-1,j,u-j) + f(i,j-1,u), counts.
    const f: number[][][] = Array.from({ length: n1 + 1 }, () =>
      Array.from({ length: n2 + 1 }, () => new Array<number>(maxU + 1).fill(0)),
    );
    ((f[0] as number[][])[0] as number[])[0] = 1;
    for (let ii = 0; ii <= n1; ii++) {
      for (let jj = 0; jj <= n2; jj++) {
        if (ii === 0 && jj === 0) continue;
        for (let uu = 0; uu <= maxU; uu++) {
          let total = 0;
          if (ii > 0 && uu - jj >= 0) total += ((f[ii - 1] as number[][])[jj] as number[])[uu - jj] as number;
          if (jj > 0) total += ((f[ii] as number[][])[jj - 1] as number[])[uu] as number;
          ((f[ii] as number[][])[jj] as number[])[uu] = total;
        }
      }
    }
    const dist = (f[n1] as number[][])[n2] as number[];
    const totalWays = dist.reduce((s, x) => s + x, 0);
    const tail = dist.slice(0, Math.floor(u) + 1).reduce((s, x) => s + x, 0);
    const p = Math.min(1, (2 * tail) / totalWays);
    return { u, p, method: "exact" };
  }

  const n = n1 + n2;
  const meanU = (n1 * n2) / 2;
  const varU = ((n1 * n2) / 12) * (n + 1 - tieCorrection / (n * (n - 1)));
  if (varU <= 0) return { u, p: 1, method: "normal approximation (tie-corrected)" };
  const z = (Math.abs(u1 - meanU) - 0.5) / Math.sqrt(varU);
  const p = Math.min(1, 2 * (1 - normalCdf(Math.max(0, z))));
  return { u, p, method: "normal approximation (tie-corrected)" };
}

/* ---------- multi-group tests ---------- */

export interface AnovaResult {
  f: number;
  df1: number;
  df2: number;
  p: number;
  msWithin: number;
}

export function oneWayAnova(groups: number[][]): AnovaResult | null {
  const gs = groups.filter((g) => g.length > 0);
  if (gs.length < 2) return null;
  const all = gs.flat();
  const grand = all.reduce((a, b) => a + b, 0) / all.length;
  let ssBetween = 0;
  let ssWithin = 0;
  for (const g of gs) {
    const d = descriptive(g);
    if (!d) continue;
    ssBetween += g.length * (d.mean - grand) ** 2;
    ssWithin += g.reduce((s, x) => s + (x - d.mean) ** 2, 0);
  }
  const df1 = gs.length - 1;
  const df2 = all.length - gs.length;
  if (df2 <= 0) return null;
  const msWithin = ssWithin / df2;
  if (msWithin === 0) {
    return {
      f: ssBetween === 0 ? 0 : Number.POSITIVE_INFINITY,
      df1,
      df2,
      p: ssBetween === 0 ? 1 : 0,
      msWithin,
    };
  }
  const f = ssBetween / df1 / msWithin;
  return { f, df1, df2, p: fUpperP(f, df1, df2), msWithin };
}

export interface KruskalResult {
  h: number;
  df: number;
  p: number;
}

export function kruskalWallis(groups: number[][]): KruskalResult | null {
  const gs = groups.filter((g) => g.length > 0);
  if (gs.length < 2) return null;
  const combined: { v: number; group: number }[] = [];
  gs.forEach((g, gi) => g.forEach((v) => combined.push({ v, group: gi })));
  combined.sort((x, y) => x.v - y.v);
  const n = combined.length;
  const rankSums = new Array<number>(gs.length).fill(0);
  let tieCorrection = 0;
  let i = 0;
  while (i < combined.length) {
    let j = i;
    while (j + 1 < combined.length && (combined[j + 1] as { v: number }).v === (combined[i] as { v: number }).v) j++;
    if (j > i) {
      const t = j - i + 1;
      tieCorrection += t ** 3 - t;
    }
    const avgRank = (i + 1 + (j + 1)) / 2;
    for (let k = i; k <= j; k++) {
      const gi = (combined[k] as { group: number }).group;
      rankSums[gi] = (rankSums[gi] as number) + avgRank;
    }
    i = j + 1;
  }
  let h = (12 / (n * (n + 1))) *
    gs.reduce((s, g, gi) => s + ((rankSums[gi] as number) ** 2) / g.length, 0) -
    3 * (n + 1);
  const denom = 1 - tieCorrection / (n ** 3 - n);
  if (denom > 0) h /= denom;
  const df = gs.length - 1;
  return { h: Math.max(0, h), df, p: chiSquareUpperP(Math.max(0, h), df) };
}

/** CDF of the studentised range Q for k groups and df error degrees of freedom. */
export function studentizedRangeCdf(q: number, k: number, df: number): number {
  if (q <= 0) return 0;
  // P(Q <= q) = integral over s = sqrt(chi2_df / df) of f_S(s) * G(q s) ds,
  // G(w) = k * integral phi(z) [Phi(z) - Phi(z - w)]^(k-1) dz.
  const phi = (z: number) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
  const g = (w: number) => {
    const zMin = -7;
    const zMax = 7;
    const steps = 140;
    const h = (zMax - zMin) / steps;
    let sum = 0;
    for (let sIdx = 0; sIdx <= steps; sIdx++) {
      const z = zMin + sIdx * h;
      const inner = Math.max(0, normalCdf(z) - normalCdf(z - w));
      const term = phi(z) * inner ** (k - 1);
      const weight = sIdx === 0 || sIdx === steps ? 1 : sIdx % 2 ? 4 : 2;
      sum += weight * term;
    }
    return k * (sum * h) / 3;
  };
  if (!Number.isFinite(df)) return Math.min(1, g(q));
  // Density of S = sqrt(X/df), X ~ chi-square(df).
  const logConst =
    Math.log(2) + (df / 2) * Math.log(df / 2) - lnGamma(df / 2);
  const fS = (s: number) =>
    s <= 0 ? 0 : Math.exp(logConst + (df - 1) * Math.log(s) - (df * s * s) / 2);
  const sMax = 3.5;
  const steps = 140;
  const h = sMax / steps;
  let sum = 0;
  for (let sIdx = 0; sIdx <= steps; sIdx++) {
    const s = sIdx * h;
    const term = fS(s) * g(q * s);
    const weight = sIdx === 0 || sIdx === steps ? 1 : sIdx % 2 ? 4 : 2;
    sum += weight * term;
  }
  return Math.min(1, Math.max(0, (sum * h) / 3));
}

export interface TukeyPair {
  i: number;
  j: number;
  diff: number;
  q: number;
  p: number;
  ciLow: number;
  ciHigh: number;
}

export function tukeyHsd(groups: number[][]): TukeyPair[] {
  const anova = oneWayAnova(groups);
  if (!anova || anova.msWithin <= 0) return [];
  const k = groups.length;
  const df = anova.df2;
  // 95% studentised-range critical value by bisection.
  let lo = 0;
  let hi = 20;
  for (let iter = 0; iter < 28; iter++) {
    const mid = (lo + hi) / 2;
    if (studentizedRangeCdf(mid, k, df) < 0.95) lo = mid;
    else hi = mid;
  }
  const qCrit = (lo + hi) / 2;
  const pairs: TukeyPair[] = [];
  for (let i = 0; i < k; i++) {
    for (let j = i + 1; j < k; j++) {
      const di = descriptive(groups[i] as number[]);
      const dj = descriptive(groups[j] as number[]);
      if (!di || !dj) continue;
      const diff = di.mean - dj.mean;
      const se = Math.sqrt((anova.msWithin / 2) * (1 / di.n + 1 / dj.n));
      const q = se > 0 ? Math.abs(diff) / se : 0;
      const p = 1 - studentizedRangeCdf(q, k, df);
      pairs.push({
        i,
        j,
        diff,
        q,
        p: Math.min(1, Math.max(0, p)),
        ciLow: diff - qCrit * se,
        ciHigh: diff + qCrit * se,
      });
    }
  }
  return pairs;
}
