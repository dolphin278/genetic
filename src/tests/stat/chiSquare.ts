// Exact chi-square tail quantiles for the statistical suites. Each assertion
// runs at alpha = 1e-6; the Wilson–Hilferty approximation these replace was
// 4x conservative at df = 2 (true tail 2.68e-7) and drifted with df, so the
// quantile is now solved from the regularized incomplete gamma function.
// Chi-square with k degrees is Gamma(k/2, 2): P(X <= x) = P(k/2, x/2)
// (DLMF 8.2.4, https://dlmf.nist.gov/8.2#E4).

/** ln Γ(a) for a > 0 (Lanczos, g = 7, n = 9; relative error ~1e-15). */
function lnGamma(a: number): number {
  const c = [
    0.9999999999998099, 676.5203681218851, -1259.1392167224028, 771.3234287776531,
    -176.61503916999186, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6,
    1.5056327351493116e-7,
  ];
  if (a < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * a)) - lnGamma(1 - a);
  const z = a - 1;
  let s = c[0]!;
  for (let i = 1; i < 9; i++) s += c[i]! / (z + i);
  const t = z + 7.5;
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(s);
}

/** Lower regularized gamma P(a, x) by its power series (DLMF 8.11.4); accurate for x < a + 1. */
function lowerSeries(a: number, x: number): number {
  let term = 1 / a;
  let sum = term;
  for (let n = 1; n < 100_000; n++) {
    term *= x / (a + n);
    sum += term;
    if (term < sum * 1e-17) break;
  }
  return sum * Math.exp(-x + a * Math.log(x) - lnGamma(a));
}

/** Upper regularized gamma Q(a, x) by its continued fraction (modified Lentz); accurate for x >= a + 1. */
function upperFraction(a: number, x: number): number {
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 100_000; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const delta = d * c;
    h *= delta;
    if (Math.abs(delta - 1) < 1e-16) break;
  }
  return h * Math.exp(-x + a * Math.log(x) - lnGamma(a));
}

/** P(X > x) for X ~ chi-square(df). */
export function chiSquareUpperTail(df: number, x: number): number {
  const a = df / 2;
  const h = x / 2;
  if (h <= 0) return 1;
  return h < a + 1 ? 1 - lowerSeries(a, h) : upperFraction(a, h);
}

/** P(X < x) for X ~ chi-square(df). */
export function chiSquareLowerTail(df: number, x: number): number {
  const a = df / 2;
  const h = x / 2;
  if (h <= 0) return 0;
  return h < a + 1 ? lowerSeries(a, h) : 1 - upperFraction(a, h);
}

/** The x where a monotone tail equals p, by bisection on [lo, hi] to double precision. */
function solve(tail: (x: number) => number, p: number, increasing: boolean, hi: number): number {
  let lo = 0;
  for (let i = 0; i < 2000 && hi - lo > hi * 1e-15; i++) {
    const mid = (lo + hi) / 2;
    if (tail(mid) < p === increasing) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Upper critical value: P(X >= c) = alpha for X ~ chi-square(df). */
export function chiSquareCritical(df: number, alpha = 1e-6): number {
  const hi = df + 100 * Math.sqrt(2 * df) + 200;
  return solve((x) => chiSquareUpperTail(df, x), alpha, false, hi);
}

/** Two-sided bounds [lo, hi] with alpha/2 in each tail of chi-square(df). */
export function chiSquareBounds(df: number, alpha = 1e-6): readonly [lo: number, hi: number] {
  const hi = df + 100 * Math.sqrt(2 * df) + 200;
  return [
    solve((x) => chiSquareLowerTail(df, x), alpha / 2, true, hi),
    chiSquareCritical(df, alpha / 2),
  ];
}
