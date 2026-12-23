import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

/**
 * The ingest_runs record is the only table the source-health gate reads, so a run that throws must still
 * leave a row saying it failed. Before this, a throwing shard wrote nothing at all and was indistinguishable
 * from a shard that never ran, and a failed insert was swallowed by an empty catch.
 */
type Row = Record<string, any>;

function makeSupabase(
  behaviour: { error?: { message: string } | null; throw?: Error; updateMatches?: number } = {}
) {
  const inserted: Row[] = [];
  const updated: Row[] = [];
  const supabase = {
    from(table: string) {
      return {
        insert(rows: Row[]) {
          if (behaviour.throw) throw behaviour.throw;
          if (table === "ingest_runs") inserted.push(...rows);
          // .select('id') after an insert returns the new rows, which is how insertRunStart learns its id.
          return {
            select: () => Promise.resolve({ data: rows.map((_, i) => ({ id: `run-${i + 1}` })), error: behaviour.error ?? null }),
            then: (onFulfilled: any) => Promise.resolve({ error: behaviour.error ?? null }).then(onFulfilled),
          };
        },
        update(row: Row) {
          const matches = behaviour.updateMatches ?? 1;
          return {
            eq(_column: string, _value: string) {
              return {
                select: () => {
                  if (matches > 0 && table === "ingest_runs") updated.push(row);
                  return Promise.resolve({
                    data: matches > 0 ? [{ id: "run-1" }] : [],
                    error: behaviour.error ?? null,
                  });
                },
              };
            },
          };
        },
      };
    },
  };
  return { supabase, inserted, updated };
}

function summary(over: Row = {}): Row {
  return {
    startedAt: "2026-12-11T06:43:12.652Z",
    completedAt: "2026-12-11T07:46:57.864Z",
    durationSeconds: 3825,
    totalInserted: 12,
    totalUpdated: 40,
    totalFailed: 0,
    totalWarnings: 0,
    writeErrorBudgetExceeded: false,
    sources: [
      { sourceId: "greenhouse:acme", type: "greenhouse", inserted: 10, updated: 30 },
      { sourceId: "lever:other", type: "lever", inserted: 2, updated: 10 },
    ],
    ...over,
  };
}

describe("recordIngestRun", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.resetModules();
  });
  afterEach(() => {
    warn.mockRestore();
  });

  async function load() {
    const mod = await import("../../../scripts/ingest");
    // detectSchemaCapabilities is what normally flips these; the unit under test only reads them.
    return mod;
  }

  it("writes a failed row when the run is recorded because it threw", async () => {
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase, inserted } = makeSupabase();
    const ok = await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
      forcedStatus: "failed",
    });
    expect(ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].status).toBe("failed");
    expect(inserted[0].started_at).toBe("2026-12-11T06:43:12.652Z");
    expect(inserted[0].per_source_counts.coverage).toMatchObject({ expected_shards: expect.any(Number) });
  });

  it("logs the insert error instead of swallowing it", async () => {
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase } = makeSupabase({ error: { message: "relation does not exist" } });
    const ok = await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(ok).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("ingest_runs record NOT written"));
  });

  it("does not claim success when schema detection failed", async () => {
    // One thrown probe leaves every capability flag false: no ingest_runs row, no source_id keys, no
    // employer identity. The run used to report success anyway. This is the test that pins the fix.
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    mod.__setSchemaDetectionErrorForTests("probe threw: connection reset");
    const { supabase, inserted } = makeSupabase();
    const ok = await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(ok).toBe(true);
    expect(inserted[0].status).toBe("warning");
    expect(inserted[0].error).toContain("schema detection failed");
    mod.__setSchemaDetectionErrorForTests(null);
  });

  it("reports success when detection was clean", async () => {
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    mod.__setSchemaDetectionErrorForTests(null);
    const { supabase, inserted } = makeSupabase();
    await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(inserted[0].status).toBe("success");
    expect(inserted[0].error).toBeUndefined();
  });

  it("does not claim success when a feature degraded, and names it", async () => {
    // A swallowed exception used to leave a feature off and the run green. Anything in the collector has
    // to reach the record, or the same bug simply moves house.
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    mod.__setSchemaDetectionErrorForTests(null);
    mod.__setDegradedFeatureForTests("job locations", "writeJobLocations returned 503");
    const { supabase, inserted } = makeSupabase();
    await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(inserted[0].status).toBe("warning");
    expect(inserted[0].error).toContain("job locations: writeJobLocations returned 503");
    mod.__setDegradedFeatureForTests("job locations", null);
  });

  it("a summary with warnings is recorded as warning, not success", async () => {
    // The chain the commit message cites, asserted as a value: warnings -> totalWarnings -> status.
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    mod.__setSchemaDetectionErrorForTests(null);
    const { supabase, inserted } = makeSupabase();
    await mod.recordIngestRun(supabase as any, summary({ totalWarnings: 1 }) as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(inserted[0].status).toBe("warning");
  });

  it("a preload that throws reports the degradation on the source, not just in a log line", async () => {
    // Deleting the reporting line used to leave every suite green while detail reuse fell back silently.
    const mod = await load();
    mod.__setSourceIdColumnForTests(true);
    const throwing = { from: () => { throw new Error("boom"); } };
    const stats: Record<string, any> = { fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
    const source = { id: "s1", name: "Acme", type: "smartrecruiters", target: "acme" } as any;
    const known = await mod.preloadKnownJobs(throwing as any, source, stats as any);
    expect(known.size).toBe(0);
    expect(stats.warnings).toBe(1);
    expect(String(stats.error)).toContain("boom");
  });

  it("a preload that works leaves the source untouched", async () => {
    const mod = await load();
    mod.__setSourceIdColumnForTests(true);
    // The refresh salt is pinned: the preload withholds about one stored detail in ten from reuse, and the salt is the
    // run's own identity, so CI (GITHUB_RUN_ID set) and a laptop (unset) put the same job id on different sides of that
    // coin. Without this the cell says 1 locally and 0 on CI, on the same bytes. "unit-test" keeps a1.
    const prevCycle = process.env.CYCLE_ID;
    const prevRun = process.env.GITHUB_RUN_ID;
    process.env.CYCLE_ID = "unit-test";
    delete process.env.GITHUB_RUN_ID;
    try {
      const rows = [{ source_job_id: "a1", description: "x" }];
      const ok = { from: () => ({ select: () => ({ eq: () => ({ gte: () => ({ limit: () => Promise.resolve({ data: rows, error: null }) }) }) }) }) };
      const stats: Record<string, any> = { fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
      const source = { id: "s1", name: "Acme", type: "smartrecruiters", target: "acme" } as any;
      const known = await mod.preloadKnownJobs(ok as any, source, stats as any);
      expect(known.size).toBe(1);
      expect(stats.warnings).toBeUndefined();
    } finally {
      if (prevCycle === undefined) delete process.env.CYCLE_ID; else process.env.CYCLE_ID = prevCycle;
      if (prevRun === undefined) delete process.env.GITHUB_RUN_ID; else process.env.GITHUB_RUN_ID = prevRun;
    }
  });

  it("a row marked for refresh stays in the known map, marked, instead of disappearing", async () => {
    const mod = await load();
    mod.__setSourceIdColumnForTests(true);
    // The salt decides which rows are re-read on this visit. "test-cycle" marks a1 (checked against the hash rule), so
    // this cell is about the mark surviving the preload, not about which row the coin picks.
    const prevCycle = process.env.CYCLE_ID;
    const prevRun = process.env.GITHUB_RUN_ID;
    process.env.CYCLE_ID = "test-cycle";
    delete process.env.GITHUB_RUN_ID;
    try {
      const rows = [{ id: "j1", source_job_id: "a1", description: null }];
      const ok = { from: () => ({ select: () => ({ eq: () => ({ gte: () => ({ limit: () => Promise.resolve({ data: rows, error: null }) }) }) }) }) };
      const stats: Record<string, any> = { fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
      const source = { id: "s1", name: "Acme", type: "smartrecruiters", target: "acme" } as any;
      const known = await mod.preloadKnownJobs(ok as any, source, stats as any);
      // Dropped from the map, a refresh row was indistinguishable from a posting the feed had never seen - and sorted
      // first, spending the budget ahead of a row with no body at all (23 Dec, design review).
      expect(known.size).toBe(1);
      expect(known.get("a1")?.refresh).toBe(true);
    } finally {
      if (prevCycle === undefined) delete process.env.CYCLE_ID; else process.env.CYCLE_ID = prevCycle;
      if (prevRun === undefined) delete process.env.GITHUB_RUN_ID; else process.env.GITHUB_RUN_ID = prevRun;
    }
  });

  it("the fetch context production builds runs the preload for an adapter that opts in", async () => {
    // The seam: this drives the function the call site calls, so deleting the preload from it fails
    // here instead of leaving a test green on a path production never takes.
    const mod = await load();
    mod.__setSourceIdColumnForTests(true);
    const throwing = { from: () => { throw new Error("boom"); } };
    const stats: Record<string, any> = { fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
    const source = { id: "s1", name: "Acme", type: "smartrecruiters", target: "acme" } as any;
    const ctx = await mod.prepareFetchContext({ preloadsKnownJobs: true }, throwing as any, source, stats as any);
    expect(ctx.knownJobs?.size).toBe(0);
    expect(stats.warnings).toBe(1);
    expect(String(stats.error)).toContain("boom");
    expect(typeof ctx.timeoutMs).toBe("number");
  });

  it("the fetch context never touches the jobs table for an adapter that does not opt in", async () => {
    const mod = await load();
    mod.__setSourceIdColumnForTests(true);
    const exploding = { from: () => { throw new Error("jobs table must not be queried"); } };
    const stats: Record<string, any> = { fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
    const source = { id: "s1", name: "Acme", type: "greenhouse", target: "acme" } as any;
    const ctx = await mod.prepareFetchContext({}, exploding as any, source, stats as any);
    expect(ctx.knownJobs).toBeUndefined();
    expect(stats.warnings).toBeUndefined();
  });

  it("smartrecruiters still declares the detail-reuse opt-in", async () => {
    // The flag is what makes the preload happen at all; dropping it turns detail reuse off silently.
    const { getAdapter } = await import("../../../scripts/adapters/index");
    expect((getAdapter("smartrecruiters") as any).preloadsKnownJobs).toBe(true);
  });

  it("a second schema detection does not inherit the first one's failure", async () => {
    // Both slots are module state. A process that detects twice used to keep the first run's reason,
    // so a healthy database could report a degradation it did not have.
    const mod = await load();
    const opts = { isDryRun: false, isShardedRun: true, isScheduledRun: true };

    // Throws on the first capability probe (inside the guarded block), then behaves: probeJobsColumn
    // runs outside that guard and is allowed to abort the run, so it must not be the one that throws.
    let calls = 0;
    const okChain = { select: () => okChain, limit: () => Promise.resolve({ data: [], error: null }) };
    const flaky = { from: () => { calls += 1; if (calls === 1) throw new Error("probe boom"); return okChain; } };
    await mod.detectSchemaCapabilities(flaky as any);
    mod.__setIngestRunsCapabilityForTests(true);
    const first = makeSupabase();
    await mod.recordIngestRun(first.supabase as any, summary() as any, opts);
    expect(first.inserted[0].status).toBe("warning");
    expect(String(first.inserted[0].error)).toContain("probe boom");

    // Same process, second detection, healthy database: the stale reason must be gone.
    const chain = { select: () => chain, limit: () => Promise.resolve({ data: [], error: null }) };
    const healthy = { from: () => chain };
    await mod.detectSchemaCapabilities(healthy as any);
    const second = makeSupabase();
    await mod.recordIngestRun(second.supabase as any, summary() as any, opts);
    expect(second.inserted[0].status).toBe("success");
    expect(second.inserted[0].error).toBeUndefined();
  });

  it("does not write anything on a dry run", async () => {
    const mod = await load();
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase, inserted } = makeSupabase();
    const ok = await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: true,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(ok).toBe(false);
    expect(inserted).toHaveLength(0);
  });
});

/**
 * The start row (13 Dec 2026).
 *
 * ingest_runs was written only when a run ended, so "no run has recorded" and "no run is happening" were the same
 * evidence. A run that was writing tens of thousands of rows stayed invisible for its whole hour. The start row closes
 * that, and the thing it must not do is read as a completed run anywhere.
 */
describe("insertRunStart", () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.resetModules();
  });
  afterEach(() => {
    warn.mockRestore();
  });

  it("writes a running row with no finish time, marked in flight, and returns its id", async () => {
    const mod = await import("../../../scripts/ingest");
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase, inserted } = makeSupabase();
    const id = await mod.insertRunStart(supabase as any, {
      startedAt: "2026-12-13T04:17:00.000Z",
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(id).toBe("run-1");
    expect(inserted).toHaveLength(1);
    const row = inserted[0];
    expect(row.status).toBe("running");
    expect(row.finished_at).toBeNull();
    expect(row.started_at).toBe("2026-12-13T04:17:00.000Z");
    expect(row.per_source_counts.coverage.in_flight).toBe(true);
  });

  it("writes nothing on a dry run, so a rehearsal leaves no row that looks like a run", async () => {
    const mod = await import("../../../scripts/ingest");
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase, inserted } = makeSupabase();
    const id = await mod.insertRunStart(supabase as any, {
      startedAt: "2026-12-13T04:17:00.000Z",
      isDryRun: true,
      isShardedRun: true,
      isScheduledRun: true,
    });
    expect(id).toBeNull();
    expect(inserted).toHaveLength(0);
  });

  it("records the end of the run by updating that row, not by adding a second one", async () => {
    const mod = await import("../../../scripts/ingest");
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase, inserted, updated } = makeSupabase();
    const ok = await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
      runId: "run-1",
    });
    expect(ok).toBe(true);
    expect(updated).toHaveLength(1);
    expect(updated[0].status).not.toBe("running");
    expect(updated[0].finished_at).toBeTruthy();
    expect(inserted).toHaveLength(0);
  });

  it("still writes a row when the start row is gone, so a run is never unrecorded", async () => {
    const mod = await import("../../../scripts/ingest");
    mod.__setIngestRunsCapabilityForTests(true);
    const { supabase, inserted, updated } = makeSupabase({ updateMatches: 0 });
    const ok = await mod.recordIngestRun(supabase as any, summary() as any, {
      isDryRun: false,
      isShardedRun: true,
      isScheduledRun: true,
      runId: "run-gone",
    });
    expect(ok).toBe(true);
    expect(updated).toHaveLength(0);
    expect(inserted).toHaveLength(1);
  });
});
