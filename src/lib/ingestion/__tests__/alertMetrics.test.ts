import { describe, expect, it } from "vitest";
import {
  ALERT_METRICS_VERSION,
  coverageMatrix,
  duplicateAndRepostRates,
  evaluateAlerts,
  freshnessLagQuantiles,
  type AlertThresholds,
} from "../alertMetrics";

const NOW = "2026-11-30T12:00:00.000Z";
const hoursAgo = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
const T: AlertThresholds = { maxFreshnessLagP95Hours: 72, maxDuplicateRate: 0.05, maxRepostRate: 0.2, minJobsPerCoverageCell: 10 };

describe("row 82 alert metrics (offline contract, unwired)", () => {
  it("is versioned", () => {
    expect(ALERT_METRICS_VERSION).toBe("alert-metrics-v1");
  });

  it("freshness lag: median and p95 in hours; null and future dates are unknown, never zero", () => {
    const r = freshnessLagQuantiles(NOW, [hoursAgo(10), hoursAgo(20), hoursAgo(30), null, "junk", hoursAgo(-5)]);
    expect(r.count).toBe(3);
    expect(r.unknown).toBe(3);
    expect(r.p50).toBeCloseTo(20);
    expect(r.p95).toBeCloseTo(29);
    expect(freshnessLagQuantiles(NOW, [])).toEqual({ count: 0, unknown: 0, p50: null, p95: null });
  });

  it("duplicate rate counts extra copies within a dedupe group; unhashable rows are excluded from groups", () => {
    const r = duplicateAndRepostRates([
      { dedupeHash: "a", repostCount: 0 }, { dedupeHash: "a", repostCount: 0 }, { dedupeHash: "a", repostCount: 1 },
      { dedupeHash: "b", repostCount: 0 }, { dedupeHash: null, repostCount: 0 },
    ]);
    expect(r).toEqual({ total: 5, duplicateCopies: 2, duplicateRate: 2 / 5, reposted: 1, repostRate: 1 / 5, unhashable: 1 });
    expect(duplicateAndRepostRates([]).duplicateRate).toBe(0);
  });

  it("coverage matrix groups by country and category with unknown buckets", () => {
    const m = coverageMatrix([
      { countryCode: "IN", category: "ai" }, { countryCode: "IN", category: "ai" },
      { countryCode: "US", category: null }, { countryCode: null, category: "ai" },
    ]);
    expect(m).toEqual([
      { countryCode: "IN", category: "ai", count: 2 },
      { countryCode: "US", category: "unknown", count: 1 },
      { countryCode: "unknown", category: "ai", count: 1 },
    ]);
  });

  it("evaluateAlerts fires only over thresholds; unknown coverage cells never alert", () => {
    const freshness = freshnessLagQuantiles(NOW, [hoursAgo(1), hoursAgo(200)]);
    const rates = duplicateAndRepostRates([{ dedupeHash: "a", repostCount: 0 }, { dedupeHash: "a", repostCount: 1 }]);
    const coverage = [
      { countryCode: "IN", category: "ai", count: 3 },
      { countryCode: "unknown", category: "ai", count: 0 },
      { countryCode: "US", category: "eng", count: 50 },
    ];
    const alerts = evaluateAlerts({ freshness, rates, coverage }, T);
    expect(alerts.map((a) => a.kind).sort()).toEqual([
      "coverage_below_minimum", "duplicate_rate_exceeded", "freshness_lag_p95_exceeded", "repost_rate_exceeded",
    ]);
    expect(alerts.find((a) => a.kind === "coverage_below_minimum")?.detail).toContain("IN/ai");
  });

  it("evaluateAlerts is quiet inside thresholds", () => {
    const freshness = freshnessLagQuantiles(NOW, [hoursAgo(1), hoursAgo(2)]);
    const rates = duplicateAndRepostRates([{ dedupeHash: "a", repostCount: 0 }, { dedupeHash: "b", repostCount: 0 }]);
    const coverage = [{ countryCode: "IN", category: "ai", count: 100 }];
    expect(evaluateAlerts({ freshness, rates, coverage }, T)).toEqual([]);
  });
});
