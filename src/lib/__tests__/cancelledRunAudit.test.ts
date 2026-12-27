import { describe, expect, it } from "vitest";
import { summarizeCancelledRun } from "../../../scripts/audit-cancelled-runs";

describe("summarizeCancelledRun", () => {
  const run = { id: 7, name: "Scaled Job Ingestion & Cleanup Pipeline", event: "workflow_dispatch",
    head_branch: "main", created_at: "2026-12-12T05:17:53Z", run_started_at: "2026-12-12T05:17:53Z",
    updated_at: "2026-12-12T05:49:41Z" };

  it("flags a run-level cancel: every cancelled job in the same second", () => {
    // 12 Dec 2026, the 05:17 fire: eleven shards cancelled at 05:49:24, one had already succeeded.
    const jobs = [
      { conclusion: "cancelled", completed_at: "2026-12-12T05:49:24Z" },
      { conclusion: "cancelled", completed_at: "2026-12-12T05:49:24Z" },
      { conclusion: "success", completed_at: "2026-12-12T05:18:10Z" },
    ];
    const r = summarizeCancelledRun(run, jobs);
    expect(r.cancelled_in_one_second).toBe(true);
    expect(r.jobs_cancelled).toBe(2);
    expect(r.jobs_completed).toBe(1);
    expect(r.cancelled_at).toBe("2026-12-12T05:49:24Z");
  });

  it("does not call scattered job cancels a run-level cancel", () => {
    const jobs = [
      { conclusion: "cancelled", completed_at: "2026-12-12T05:20:00Z" },
      { conclusion: "cancelled", completed_at: "2026-12-12T05:49:24Z" },
    ];
    expect(summarizeCancelledRun(run, jobs).cancelled_in_one_second).toBe(false);
  });

  it("reports no cancelled_at when no job recorded one", () => {
    const r = summarizeCancelledRun(run, [{ conclusion: "cancelled", completed_at: null }]);
    expect(r.cancelled_at).toBeNull();
    expect(r.cancelled_in_one_second).toBe(false);
  });
});
