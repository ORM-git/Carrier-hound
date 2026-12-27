/**
 * Row 82: source-health alert metrics (duplicate/repost rates, freshness-lag quantiles,
 * country-occupation coverage). OFFLINE CONTRACT, unwired: nothing imports this outside
 * its test. These pure functions turn already-stored rows into alert candidates; they do
 * NOT deliver anything. Alert delivery (email/webhook) and live baselines are verified
 * separately - a computed alert here is not a delivered alert.
 */
export const ALERT_METRICS_VERSION = "alert-metrics-v1";

export interface QuantileResult {
  count: number; // rows with a known value
  unknown: number; // rows skipped because the value is unknown (null/invalid)
  p50: number | null; // hours, null when count = 0
  p95: number | null;
}

function quantile(sorted: number[], q: number): number {
  const idx = (sorted.length - 1) * q;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

/** Lag in hours between posted_at and now. Null/invalid/future dates are unknown, not zero. */
export function freshnessLagQuantiles(nowIso: string, postedAts: readonly (string | null)[]): QuantileResult {
  const now = Date.parse(nowIso);
  if (Number.isNaN(now)) throw new Error("nowIso must be an ISO timestamp");
  const lags: number[] = [];
  let unknown = 0;
  for (const p of postedAts) {
    const t = p === null ? NaN : Date.parse(p);
    if (Number.isNaN(t) || t > now) { unknown++; continue; }
    lags.push((now - t) / 3_600_000);
  }
  lags.sort((a, b) => a - b);
  return {
    count: lags.length,
    unknown,
    p50: lags.length ? quantile(lags, 0.5) : null,
    p95: lags.length ? quantile(lags, 0.95) : null,
  };
}

export interface DupRepostRow {
  dedupeHash: string | null;
  repostCount: number;
}

export interface DupRepostRates {
  total: number;
  duplicateCopies: number; // rows beyond the first within a dedupe group
  duplicateRate: number; // duplicateCopies / total
  reposted: number; // rows with repostCount > 0
  repostRate: number; // reposted / total
  unhashable: number; // rows without a dedupe hash (excluded from duplicate math, still in total)
}

export function duplicateAndRepostRates(rows: readonly DupRepostRow[]): DupRepostRates {
  const groups = new Map<string, number>();
  let reposted = 0;
  let unhashable = 0;
  for (const r of rows) {
    if (r.dedupeHash) groups.set(r.dedupeHash, (groups.get(r.dedupeHash) ?? 0) + 1);
    else unhashable++;
    if (r.repostCount > 0) reposted++;
  }
  let duplicateCopies = 0;
  groups.forEach((n) => { duplicateCopies += n - 1; });
  const total = rows.length;
  return {
    total,
    duplicateCopies,
    duplicateRate: total ? duplicateCopies / total : 0,
    reposted,
    repostRate: total ? reposted / total : 0,
    unhashable,
  };
}

export interface CoverageCell {
  countryCode: string; // "unknown" when the row has no country code
  category: string; // "unknown" when the row has no category
  count: number;
}

export function coverageMatrix(rows: readonly { countryCode: string | null; category: string | null }[]): CoverageCell[] {
  const cells = new Map<string, CoverageCell>();
  for (const r of rows) {
    const countryCode = r.countryCode ?? "unknown";
    const category = r.category ?? "unknown";
    const key = `${countryCode}${category}`;
    const cell = cells.get(key) ?? { countryCode, category, count: 0 };
    cell.count++;
    cells.set(key, cell);
  }
  // Deterministic ASCII sort (localeCompare is environment-dependent).
  const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return Array.from(cells.values()).sort((a, b) => cmp(a.countryCode, b.countryCode) || cmp(a.category, b.category));
}

export type AlertKind = "freshness_lag_p95_exceeded" | "duplicate_rate_exceeded" | "repost_rate_exceeded" | "coverage_below_minimum";
export interface AlertThresholds {
  maxFreshnessLagP95Hours: number;
  maxDuplicateRate: number; // 0..1
  maxRepostRate: number; // 0..1
  minJobsPerCoverageCell: number; // tracked cells (country+category both known) below this alert
}
export interface AlertCandidate {
  kind: AlertKind;
  value: number;
  threshold: number;
  detail: string;
}

export function evaluateAlerts(
  args: { freshness: QuantileResult; rates: DupRepostRates; coverage: readonly CoverageCell[] },
  t: AlertThresholds,
): AlertCandidate[] {
  const out: AlertCandidate[] = [];
  if (args.freshness.p95 !== null && args.freshness.p95 > t.maxFreshnessLagP95Hours) {
    out.push({ kind: "freshness_lag_p95_exceeded", value: args.freshness.p95, threshold: t.maxFreshnessLagP95Hours, detail: `p95 freshness lag ${args.freshness.p95.toFixed(1)}h over ${t.maxFreshnessLagP95Hours}h` });
  }
  if (args.rates.duplicateRate > t.maxDuplicateRate) {
    out.push({ kind: "duplicate_rate_exceeded", value: args.rates.duplicateRate, threshold: t.maxDuplicateRate, detail: `duplicate rate ${(args.rates.duplicateRate * 100).toFixed(1)}% over ${(t.maxDuplicateRate * 100).toFixed(1)}%` });
  }
  if (args.rates.repostRate > t.maxRepostRate) {
    out.push({ kind: "repost_rate_exceeded", value: args.rates.repostRate, threshold: t.maxRepostRate, detail: `repost rate ${(args.rates.repostRate * 100).toFixed(1)}% over ${(t.maxRepostRate * 100).toFixed(1)}%` });
  }
  for (const c of args.coverage) {
    if (c.countryCode === "unknown" || c.category === "unknown") continue; // untracked cells never alert
    if (c.count < t.minJobsPerCoverageCell) {
      out.push({ kind: "coverage_below_minimum", value: c.count, threshold: t.minJobsPerCoverageCell, detail: `${c.countryCode}/${c.category}: ${c.count} jobs below minimum ${t.minJobsPerCoverageCell}` });
    }
  }
  return out;
}
