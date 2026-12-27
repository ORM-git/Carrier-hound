// Row 82 offline evaluator, synthetic report fixtures only. Output is NOT a live baseline or production alert.
// The threshold values below exist only inside these tests; they are not proposed thresholds.
import { describe, expect, it } from "vitest";
import { evaluateRow82Report } from "@/lib/observability/row82AlertEvaluator";

const FINISHED = "2026-11-30T12:00:00+00:00"; // run_ingestion.py emits isoformat() with +00:00
const H = 3_600_000;
const ago = (h: number) => new Date(Date.parse(FINISHED) - h * H).toISOString();
const wd = (source: string, o: Record<string, unknown> = {}) =>
  ({ source, source_type: "workday", last_success_at: ago(1), cooldown_reason: "completed", next_eligible_at: ago(-2), ...o });
const report = (sources: unknown[], o: Record<string, unknown> = {}) =>
  ({ dry_run: false, finished_at: FINISHED, sources, deferred_sources: [], selected: 500, duplicate_skipped_count: 50, ...o });
const TEST_POLICY = { workdayFreshnessLag: { warningMs: 6 * H, criticalMs: 24 * H } };
const lagOf = (rep: unknown, policy: unknown = TEST_POLICY) => evaluateRow82Report(rep, policy).workday_freshness_lag;

describe("row 82 workday_freshness_lag", () => {
  it("1. computes nearest-rank p50/p95 from finished_at minus last_success_at", () => {
    const lag = lagOf(report([wd("a", { last_success_at: ago(1) }), wd("b", { last_success_at: ago(2) }), wd("c", { last_success_at: ago(3) }), wd("d", { last_success_at: ago(4) })]));
    expect(lag.status).toBe("healthy");
    expect(lag.samples.map((s) => s.lag_ms)).toEqual([1 * H, 2 * H, 3 * H, 4 * H]);
    expect(lag).toMatchObject({ p50_ms: 2 * H, p95_ms: 4 * H, sampled_at: "2026-11-30T12:00:00.000Z" });
  });

  it("2. excludes non-Workday sources, even if one carries last_success_at", () => {
    const lag = lagOf(report([wd("a"), { source: "gh:acme", source_type: "greenhouse", last_success_at: ago(100) }]));
    expect(lag.samples.map((s) => s.source)).toEqual(["a"]);
    expect(lag.p95_ms).toBe(1 * H); // a non-Workday 100h lag would have been p95
  });

  it("3. null or unparseable last_success_at is excluded and counted in excluded_sources", () => {
    const lag = lagOf(report([wd("a"), wd("b", { last_success_at: null }), wd("c", { last_success_at: "not-a-date" }), wd("d", { last_success_at: undefined })]));
    expect(lag).toMatchObject({ excluded_sources: 3, status: "healthy" });
    expect(lag.samples).toHaveLength(1);
  });

  it("4. deferred and cooldown sources are excluded; a completed board is not cooldown", () => {
    const lag = lagOf(report(
      [wd("ok"), wd("failed", { cooldown_reason: "HTTP 429", last_success_at: ago(50) }), wd("listed", { last_success_at: ago(50) })],
      { deferred_sources: [{ source: "listed", reason: "persisted cooldown: completed", next_eligible_at: ago(-1) }] }
    ));
    expect(lag.samples.map((s) => s.source)).toEqual(["ok"]);
    expect(lag).toMatchObject({ deferred_sources: 2, excluded_sources: 0 });
  });

  it("5. a dry-run report, including absent dry_run, is no_data with no zero lag", () => {
    for (const rep of [report([wd("a")], { dry_run: true }), (({ dry_run, ...rest }) => rest)(report([wd("a")]))]) {
      const r = evaluateRow82Report(rep, TEST_POLICY);
      expect(r.workday_freshness_lag).toMatchObject({ status: "no_data", p50_ms: null, p95_ms: null, samples: [] });
      expect(r.events).toEqual([]);
    }
  });

  it("6. missing or unparseable finished_at is invalid, never the wall clock", () => {
    for (const finished_at of [undefined, null, "", "yesterday"]) {
      expect(lagOf(report([wd("a")], { finished_at }))).toMatchObject({ status: "invalid", p50_ms: null });
    }
  });

  it("7. an empty eligible sample list is no_data, including only negative lags", () => {
    expect(lagOf(report([])).status).toBe("no_data");
    expect(lagOf(report([wd("a", { last_success_at: null })])).status).toBe("no_data");
    expect(lagOf(report([wd("future", { last_success_at: ago(-1) })])).status).toBe("no_data");
  });

  it("8. missing or invalid policy is invalid and no default threshold fires", () => {
    const stale = report([wd("a", { last_success_at: ago(10_000) })]);
    const bad = [undefined, null, {}, { workdayFreshnessLag: {} }, { workdayFreshnessLag: { warningMs: 0 } },
      { workdayFreshnessLag: { warningMs: -1 } }, { workdayFreshnessLag: { warningMs: "6h" } },
      { workdayFreshnessLag: { warningMs: NaN } }, { workdayFreshnessLag: { warningMs: 10, criticalMs: 5 } }];
    for (const policy of bad) {
      const r = evaluateRow82Report(stale, policy);
      expect(r.workday_freshness_lag.status).toBe("invalid");
      expect(r.events).toEqual([]);
    }
  });

  it("9. an explicit test threshold yields deterministic #854-shaped event candidates", () => {
    const rep = report([wd("fresh"), wd("warn", { last_success_at: ago(7) }), wd("crit", { last_success_at: ago(30) })]);
    const r = evaluateRow82Report(rep, TEST_POLICY);
    expect(r.workday_freshness_lag.status).toBe("degraded");
    expect(r.events).toEqual([
      { alert_id: "workday_freshness_lag:warn:2026-11-30T12:00:00.000Z", metric: "workday_freshness_lag", source: "warn",
        severity: "warning", state: "firing", value: 7 * H, threshold: 6 * H, sampled_at: "2026-11-30T12:00:00.000Z",
        reason: `freshness lag ${7 * H} ms exceeds warning threshold ${6 * H} ms` },
      { alert_id: "workday_freshness_lag:crit:2026-11-30T12:00:00.000Z", metric: "workday_freshness_lag", source: "crit",
        severity: "critical", state: "firing", value: 30 * H, threshold: 24 * H, sampled_at: "2026-11-30T12:00:00.000Z",
        reason: `freshness lag ${30 * H} ms exceeds critical threshold ${24 * H} ms` },
    ]);
    expect(evaluateRow82Report(rep, TEST_POLICY)).toEqual(r);
    expect(Object.keys(r.events[0]).sort()).toEqual(["alert_id", "metric", "reason", "sampled_at", "severity", "source", "state", "threshold", "value"]);
  });
});

describe("row 82 undefined metrics", () => {
  it("10. collision rate, repost rate and coverage stay no_data, never 0% or events", () => {
    const reps = [report([wd("a")]), report([wd("a")], { duplicate_skipped_count: 0 }), report([], { dry_run: true })];
    for (const rep of reps) {
      const r = evaluateRow82Report(rep, TEST_POLICY);
      for (const m of [r.apply_url_collision_rate, r.repost_rate, r.country_occupation_coverage]) {
        expect(m).toMatchObject({ status: "no_data", defined: false, value: null });
        expect(m.value).not.toBe(0);
      }
      expect(r.events.every((e) => e.metric === "workday_freshness_lag")).toBe(true);
    }
  });
});

describe("11. negative controls", () => {
  it("run-level selected is not used as a collision denominator", () => {
    // 50 / 500 = 10% would be the wrong answer the contract forbids.
    const r = evaluateRow82Report(report([wd("a")], { selected: 500, duplicate_skipped_count: 50 }), TEST_POLICY);
    expect(r.apply_url_collision_rate.value).toBeNull();
    expect(r.apply_url_collision_rate.value).not.toBe(0.1);
  });
  it("no invented threshold: a huge lag without policy fires nothing", () => {
    expect(evaluateRow82Report(report([wd("a", { last_success_at: ago(10_000) })]), undefined).events).toEqual([]);
  });
  it("no non-Workday freshness lag sample is emitted", () => {
    const r = lagOf(report([{ source: "lv:x", source_type: "lever", last_success_at: ago(1) }]));
    expect(r).toMatchObject({ status: "no_data", samples: [], excluded_sources: 0 });
  });
  it("dry-run output is not a zero lag", () => {
    const r = lagOf(report([wd("a", { last_success_at: FINISHED })], { dry_run: true }));
    expect(r.p50_ms).toBeNull();
    expect(r.status).not.toBe("healthy");
  });
});
