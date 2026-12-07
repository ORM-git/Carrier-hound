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
const T: AlertThresholds = { maxFreshnessLagP90Hours: 72, maxDuplicateRate: 0.05, maxRepostRate: 0.2, minJobsPerCoverageCell: 10 };

describe("row 82 alert metrics", () => {
  it("is versioned", () => {
    expect(ALERT_METRICS_VERSION).toBe("alert-metrics-v1");
  });

  it("freshness lag: p50, p90 and p99 in hours; null and future dates are unknown, never zero", () => {
    const r = freshnessLagQuantiles(NOW, [hoursAgo(10), hoursAgo(20), hoursAgo(30), null, "junk", hoursAgo(-5)]);
    expect(r.count).toBe(3);
    expect(r.unknown).toBe(3);
    expect(r.p50).toBeCloseTo(20);
    expect(r.p90).toBeCloseTo(28);
    expect(r.p99).toBeCloseTo(29.8);
    expect(freshnessLagQuantiles(NOW, [])).toEqual({ count: 0, unknown: 0, p50: null, p90: null, p99: null });
  });

  it("duplicate rate counts extra copies within a dedupe group; unhashable rows are excluded from groups", () => {
    const r = duplicateAndRepostRates([
      { dedupeHash: "a", repostCount: 0 }, { dedupeHash: "a", repostCount: 0 }, { dedupeHash: "a", repostCount: 1 },
      { dedupeHash: "b", repostCount: 0 }, { dedupeHash: null, repostCount: 0 },
    ]);
    expect(r).toEqual({ total: 5, duplicateCopies: 2, duplicateRate: 2 / 5, reposted: 1, repostRate: 1 / 5, unhashable: 1 });
    expect(duplicateAndRepostRates([]).duplicateRate).toBe(0);
  });

  it("repost rate is null (unknown, never 0%) when no row has a repost count, and ignores unknown rows otherwise", () => {
    expect(duplicateAndRepostRates([{ dedupeHash: "a", repostCount: null }]).repostRate).toBeNull();
    expect(duplicateAndRepostRates([
      { dedupeHash: "a", repostCount: 1 }, { dedupeHash: "b", repostCount: 0 }, { dedupeHash: "c", repostCount: null },
    ]).repostRate).toBe(1 / 2);
    const rates = duplicateAndRepostRates([{ dedupeHash: "a", repostCount: null }]);
    const freshness = freshnessLagQuantiles(NOW, []);
    expect(evaluateAlerts({ freshness, rates, coverage: [] }, { ...T, maxRepostRate: -1 })).toEqual([]);
  });

  it("tracked coverage cells with no rows are zero and alert; keys cannot collide across country/category", () => {
    const m = coverageMatrix([{ countryCode: "IN", category: "ai" }], [
      { countryCode: "IN", category: "ai" }, { countryCode: "US", category: "SDE" },
    ]);
    expect(m).toEqual([{ countryCode: "IN", category: "ai", count: 1 }, { countryCode: "US", category: "SDE", count: 0 }]);
    const alerts = evaluateAlerts({ freshness: freshnessLagQuantiles(NOW, []), rates: duplicateAndRepostRates([]), coverage: m }, T);
    expect(alerts.map((a) => a.detail)).toEqual(["IN/ai: 1 jobs below minimum 10", "US/SDE: 0 jobs below minimum 10"]);
    expect(coverageMatrix([{ countryCode: "AB", category: "C" }, { countryCode: "A", category: "BC" }])).toHaveLength(2);
  });

  it("per-source freshness: one stale source alerts even when the overall p90 is fine", () => {
    const fresh = Array.from({ length: 20 }, () => hoursAgo(1));
    const alerts = evaluateAlerts({
      freshness: freshnessLagQuantiles(NOW, fresh),
      freshnessBySource: { greenhouse: freshnessLagQuantiles(NOW, fresh), workday: freshnessLagQuantiles(NOW, [hoursAgo(200)]) },
      rates: duplicateAndRepostRates([]), coverage: [],
    }, T);
    expect(alerts.map((a) => a.detail)).toEqual(["workday: p90 freshness lag 200.0h over 72h"]);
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
      "coverage_below_minimum", "duplicate_rate_exceeded", "freshness_lag_p90_exceeded", "repost_rate_exceeded",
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
