import { describe, expect, it } from "vitest";
import { decideSourceHealthGate, annotationError } from "@/lib/observability/sourceHealthGate";
import {
  evaluateBlockedBoards,
  evaluateDegradedReads,
  degradedReadsOfRun,
  evaluateSourceFreshness,
  evaluateSourceHealth,
  type IngestRunSnapshot,
  type SourceFreshnessResult,
  type SourceHealthResult,
} from "@/lib/observability/sourceHealth";

const NOW = "2026-12-12T05:15:00.000Z";

/** The gate's freshness half, in the shapes evaluateSourceFreshness produces. */
function freshness(over: Partial<SourceFreshnessResult> = {}): SourceFreshnessResult {
  return {
    status: "not_configured",
    referenceTime: NOW,
    staleSources: [],
    neverSeenSources: [],
    unknownSources: [],
    insufficientEvidenceSources: [],
    ...over,
  };
}

function health(over: Partial<SourceHealthResult> = {}): SourceHealthResult {
  return { status: "healthy", ...over };
}

describe("the gate's exit code, which is what the cron workflow reads", () => {
  // The defect this pins: the script's catch-all `status !== "healthy"` branch caught the amber verdict it had
  // just printed, attempted an unavailable alert and exited 2, so the job stayed red while nothing had failed.
  it("an incomplete verdict with freshness not configured exits 2, with a notice and no alert", () => {
    const d = decideSourceHealthGate({
      health: health({ status: "incomplete", reason: "4 of the last 6 cycles did not complete; none failed." }),
      freshness: freshness(),
    });
    expect(d.exitCode).toBe(2);
    expect(d.alert).toBeUndefined();
    expect(d.error).toContain("[SOURCE-HEALTH-UNAVAILABLE] per-source freshness not_configured");
    expect(d.notice).not.toContain("the job passes");
    expect(d.notice).toContain("incomplete");
    expect(d.notice).toContain("4 of the last 6 cycles did not complete");
  });

  it("an incomplete verdict with freshness healthy also exits 0", () => {
    const d = decideSourceHealthGate({
      health: health({ status: "incomplete", reason: "intermittent: 2 of the last 6 cycles did not complete; none failed" }),
      freshness: freshness({ status: "healthy" }),
    });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(d.notice).toContain("intermittent");
  });

  it("an incomplete verdict whose freshness cannot be judged is still unavailable evidence: exit 2, no alert", () => {
    const d = decideSourceHealthGate({
      health: health({ status: "incomplete", reason: "2 of the last 6 cycles did not complete" }),
      freshness: freshness({ status: "insufficient_evidence", insufficientEvidenceSources: ["linkedin"] }),
    });
    expect(d.exitCode).toBe(2);
    expect(d.alert).toBeUndefined();
    expect(d.error).toContain("insufficient_evidence");
    expect(d.error).toContain("linkedin");
  });

  it("a degraded verdict exits 1 and alerts, whatever freshness says", () => {
    for (const f of [freshness(), freshness({ status: "healthy" }), freshness({ status: "degraded" })]) {
      const d = decideSourceHealthGate({ health: health({ status: "degraded", reason: "Cycle c had failing shard(s): 0." }), freshness: f });
      expect(d.exitCode).toBe(1);
      expect(d.alert?.kind).toBe("degraded");
      expect(d.error).toContain("failing shard");
    }
  });

  it("a stale per-source record exits 1 on its own, even when the cycle verdict is healthy", () => {
    const d = decideSourceHealthGate({
      health: health(),
      freshness: freshness({
        status: "degraded",
        staleSources: [{ source: "linkedin", lastSuccessAt: "2026-12-10T00:00:00.000Z" }],
      }),
    });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
    expect(d.alert?.summary).toContain("linkedin");
  });

  it("no data, invalid input and in-progress cycles stay unavailable: exit 2 with an alert", () => {
    for (const status of ["no_data", "invalid", "in_progress"] as const) {
      const d = decideSourceHealthGate({ health: health({ status, reason: `${status} reason` }), freshness: freshness() });
      expect(d.exitCode).toBe(2);
      expect(d.alert?.kind).toBe("unavailable");
    }
  });

  it("healthy freshness that is short of evidence exits 2 without an email attempt", () => {
    for (const status of ["insufficient_evidence", "invalid"] as const) {
      const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status }) });
      expect(d.exitCode).toBe(2);
      expect(d.alert).toBeUndefined();
    }
  });

  it("a clean run exits 0 and names the sources it judged when freshness is configured", () => {
    const unconfigured = decideSourceHealthGate({ health: health(), freshness: freshness() });
    expect(unconfigured.exitCode).toBe(2);
    expect(unconfigured.error).toContain("[SOURCE-HEALTH-UNAVAILABLE] per-source freshness not_configured");
    expect(unconfigured.message).toBeUndefined();
    expect(unconfigured.notice).toBeUndefined();

    const configured = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), expectedSourceCount: 3 });
    expect(configured.exitCode).toBe(0);
    expect(configured.message).toContain("all 3 configured sources were visited inside the freshness window");
    // The line must say what was proven, not that the source is healthy: the badge is read weeks later by someone who
    // sees only this text.
    expect(configured.message).not.toContain("healthy for");
  });
});

describe("the 12 December shape, from ingest_runs rows to the exit code", () => {
  // Four dispatches were cancelled two seconds after creation and wrote no ingest_runs row, so the check saw four
  // cycles that never finished and no shard that failed. The classifier was right; the exit code was not.
  const at = (hoursAgo: number) => new Date(Date.parse(NOW) - hoursAgo * 60 * 60 * 1000).toISOString();
  const gapCycle = (id: string, hoursAgo: number): IngestRunSnapshot[] => [
    { started_at: at(hoursAgo), finished_at: at(hoursAgo), status: "success", coverage: { cycle_id: id, shard_id: 0, expected_shards: 2 } },
  ];
  const wholeCycle = (id: string, hoursAgo: number): IngestRunSnapshot[] =>
    [0, 1].map((shard_id) => ({
      started_at: at(hoursAgo),
      finished_at: at(hoursAgo),
      status: "success",
      coverage: { cycle_id: id, shard_id, expected_shards: 2 },
    }));

  const policy = { maxFailuresInWindow: 1, staleAfterHours: 12 };
  const rows = [
    ...wholeCycle("ok-new", 1),
    ...gapCycle("gap-1", 2),
    ...gapCycle("gap-2", 3),
    ...gapCycle("gap-3", 4),
    ...gapCycle("gap-4", 5),
    ...wholeCycle("ok-old", 6),
  ];

  it("classifies as incomplete but cannot pass without freshness configuration", () => {
    const verdict = evaluateSourceHealth(rows, policy, NOW);
    expect(verdict.status).toBe("incomplete");
    expect(verdict.reason).toContain("did not complete");
    // The old sentence said "4 of the last 6 cycles failed" about cycles where nothing failed.
    expect(verdict.reason).not.toContain("cycles failed");

    const f = evaluateSourceFreshness(rows, { expectedSources: [], sourceStaleAfterHours: 24 }, NOW);
    expect(f.status).toBe("not_configured");
    const d = decideSourceHealthGate({ health: verdict, freshness: f });
    expect(d.exitCode).toBe(2);
    expect(d.alert).toBeUndefined();
  });

  it("still fails when the newest cycle has a shard that actually failed", () => {
    // A failed shard in the newest cycle is red on the consecutive rule, and isIncompleteOnly must not rescue it.
    const withFailure: IngestRunSnapshot[] = [
      { started_at: at(1), finished_at: at(1), status: "failed", coverage: { cycle_id: "new", shard_id: 0, expected_shards: 2 } },
      { started_at: at(1), finished_at: at(1), status: "success", coverage: { cycle_id: "new", shard_id: 1, expected_shards: 2 } },
      ...gapCycle("gap-1", 2),
      ...wholeCycle("ok-old", 3),
    ];
    const verdict = evaluateSourceHealth(withFailure, policy, NOW);
    expect(verdict.status).toBe("degraded");
    expect(verdict.reason).toContain("failing shard");
    const f = evaluateSourceFreshness(withFailure, { expectedSources: [], sourceStaleAfterHours: 24 }, NOW);
    const d = decideSourceHealthGate({ health: verdict, freshness: f });
    expect(d.exitCode).toBe(1);
    expect(d.alert?.kind).toBe("degraded");
  });

  it("still fails when two cycles inside the window have failing shards", () => {
    const flapping = rows.map((r) =>
      r.coverage?.cycle_id === "gap-2" || r.coverage?.cycle_id === "gap-3" ? { ...r, status: "failed" } : r
    );
    const verdict = evaluateSourceHealth(flapping, policy, NOW);
    expect(verdict.status).toBe("degraded");
    expect(verdict.reason).toContain("failed");
    expect(decideSourceHealthGate({ health: verdict, freshness: freshness() }).exitCode).toBe(1);
  });

  it("still fails when the gaps outlive the staleness window", () => {
    const chronic = [...gapCycle("gap-1", 2), ...gapCycle("gap-2", 3), ...wholeCycle("ok-old", 40)];
    const verdict = evaluateSourceHealth(chronic, policy, NOW);
    expect(verdict.status).toBe("degraded");
    expect(verdict.reason).toContain("Last success is older than");
    const d = decideSourceHealthGate({
      health: verdict,
      freshness: evaluateSourceFreshness(chronic, { expectedSources: [], sourceStaleAfterHours: 24 }, NOW),
    });
    expect(d.exitCode).toBe(1);
  });
});

/**
 * A window holding only runs still in flight (13 Dec 2026).
 *
 * Since a run writes its ingest_runs row when it starts, the health cron can sample a window whose only rows are
 * status "running" with finished_at null. That is not evidence of a problem and it is not evidence of health: the run
 * is happening and freshness has not been judged. The exit code stays the unavailable one, and the line must say so,
 * because "Source health is healthy" printed by a gate that judged nothing is the worst of the three outcomes.
 */
describe("a window of only in-flight runs", () => {
  it("says the run is in flight and freshness was not judged, and never prints the healthy line", () => {
    const d = decideSourceHealthGate({
      health: {
        status: "in_progress",
        reason: "No completed ingest run in the window; the newest run is still in flight.",
      },
      freshness: freshness({ status: "insufficient_evidence" }),
      expectedSourceCount: 3,
    });
    expect(d.exitCode).toBe(2);
    expect(d.message).toBeUndefined();
    expect(String(d.error)).toContain("in flight");
    expect(String(d.error)).toContain("freshness has not been judged");
    expect(String(d.notice)).toContain("in progress");
    expect(d.alert?.kind).toBe("unavailable");
  });

  it("keeps the healthy line for a window that actually judged both questions", () => {
    const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), expectedSourceCount: 3 });
    expect(d.exitCode).toBe(0);
    expect(String(d.message)).toContain("Source health is healthy");
  });
});

// =============================================================================
// BLOCKED BOARDS (21 Dec 2026)
//
// Rippling sat at zero for three days with this gate green. The run row carried the count the whole time
// (`per_source_counts.summary.blocked`) and nothing read it, so "lost 32 boards" and "lost none" produced the same
// green line. These tests pin the reader and the verdict, including the case where a row cannot answer at all.
// =============================================================================
function run(over: Partial<IngestRunSnapshot> & { per_source_counts?: any } = {}): IngestRunSnapshot {
  return {
    started_at: "2026-12-21T01:50:00.000Z",
    finished_at: "2026-12-21T03:30:00.000Z",
    status: "warning",
    ...over,
  } as IngestRunSnapshot;
}

describe("blocked boards: the count on the row the gate never read", () => {
  it("names the boards the newest completed cycle lost", () => {
    const reading = evaluateBlockedBoards([
      run({
        per_source_counts: {
          coverage: {
            cycle_id: "c-1",
            blocked: [{ name: "TrustLayer", type: "rippling", message: "HTTP error 403" }],
          },
          summary: { failed: 0, warnings: 0, blocked: 1, warning_reasons: ["1 board(s) blocked"] },
        },
      }),
    ]);
    expect(reading.status).toBe("blocked");
    expect(reading.count).toBe(1);
    expect(reading.boards[0]).toEqual({ name: "TrustLayer", type: "rippling", reason: "HTTP error 403" });
  });

  it("sums every row of the cycle, not just the newest", () => {
    const reading = evaluateBlockedBoards([
      run({
        per_source_counts: { coverage: { cycle_id: "c-1", blocked: [] }, summary: { blocked: 0 } },
      }),
      run({
        started_at: "2026-12-21T01:50:00.000Z",
        finished_at: "2026-12-21T02:30:00.000Z",
        per_source_counts: {
          coverage: { cycle_id: "c-1", blocked: [{ name: "MarketOnce", type: "rippling", message: "403" }] },
          summary: { blocked: 27 },
        },
      }),
    ]);
    expect(reading.status).toBe("blocked");
    expect(reading.count).toBe(27);
    expect(reading.boards.map((b) => b.name)).toEqual(["MarketOnce"]);
  });

  it("a row that carries no blocked count is unknown, never 'nothing lost'", () => {
    const reading = evaluateBlockedBoards([
      run({ per_source_counts: { coverage: { cycle_id: "c-2", blocked: [] }, summary: { blocked: 0 } } }),
      run({ finished_at: "2026-12-21T03:29:00.000Z", per_source_counts: { coverage: { cycle_id: "c-2" } } }),
    ]);
    expect(reading.status).toBe("unknown");
    expect(reading.rowsWithoutAnswer).toBe(1);
    expect(reading.rowsWithAnswer).toBe(1);
    expect(reading.reason).toContain("carry no blocked count");
  });

  it("a cycle that answered and lost nothing reads none", () => {
    const reading = evaluateBlockedBoards([
      run({ per_source_counts: { coverage: { cycle_id: "c-3", blocked: [] }, summary: { blocked: 0 } } }),
    ]);
    expect(reading.status).toBe("none");
    expect(reading.count).toBe(0);
  });

  // Rewritten 21 Dec: the row has to be FRESH to be in flight. A `running` row older than the job timeout is one a
  // dead process left open (see staleRun.ts), and treating it as in-flight is what let a hung fire make this gate say
  // "in progress" for hours. The property this cell documents - an in-flight row is not the cycle's answer - is now
  // pinned by a row that could still be running.
  it("a fresh in-flight row is not the cycle's answer", () => {
    const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString();
    const reading = evaluateBlockedBoards([
      run({ status: "running", finished_at: null, started_at: tenMinutesAgo, per_source_counts: { coverage: { cycle_id: "c-4" } } }),
      run({ per_source_counts: { coverage: { cycle_id: "c-4", blocked: [] }, summary: { blocked: 0 } } }),
    ]);
    expect(reading.status).toBe("none");
  });

  it("a stale in-flight row is read as a row, not skipped as running", () => {
    const hoursAgo = new Date(Date.now() - 6 * 60 * 60_000).toISOString();
    // Alone: a fresh running row would leave nothing to judge (no_data); a stale one is a row that cannot answer,
    // which is `unknown` - the distinction this rule exists to make.
    const staleAlone = evaluateBlockedBoards([
      run({ status: "running", finished_at: null, started_at: hoursAgo, per_source_counts: { coverage: { cycle_id: "c-4" } } }),
    ]);
    expect(staleAlone.status).toBe("unknown");
    expect(staleAlone.rowsWithoutAnswer).toBe(1);

    const freshAlone = evaluateBlockedBoards([
      run({ status: "running", finished_at: null, started_at: new Date(Date.now() - 60_000).toISOString(), per_source_counts: { coverage: { cycle_id: "c-5" } } }),
    ]);
    expect(freshAlone.status).toBe("no_data");
  });

  // Agent decision, 28 Dec 2026: a bot challenge is a condition of the world, not a failure of our sweep. It is named
  // and reported - and it does not fail the run on its own, because an always-red gate carries no information.
  it("blocked boards are named in a notice and do not fail the gate", () => {
    const reading = evaluateBlockedBoards([
      run({
        per_source_counts: {
          coverage: { cycle_id: "c-1", blocked: [{ name: "TrustLayer", type: "rippling", message: "403" }] },
          summary: { blocked: 32 },
        },
      }),
    ]);
    const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), blockedBoards: reading });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(d.warnings?.join(" ")).toContain("32 board(s) were turned away");
    expect(d.warnings?.join(" ")).toContain("TrustLayer");
  });

  // Observed 21 Dec: the newest completed row was a python shard cycle (50788454007-python) whose rows carry no
  // blocked count, so the gate printed "unknown" while a full run twenty minutes earlier held 27 blocked, all
  // rippling. A gate that says it cannot tell while the answer sits one cycle back is worse than silence: it looks
  // like it checked. The reading now takes the newest cycle that can answer and names the one it fell back past.
  it("reads the newest cycle that can answer, not a newer one that cannot", () => {
    const reading = evaluateBlockedBoards([
      run({
        started_at: "2026-12-21T09:50:00.000Z",
        finished_at: "2026-12-21T10:04:00.000Z",
        per_source_counts: {
          coverage: { cycle_id: "full-cycle", blocked: [{ name: "rippling-acme", type: "rippling", message: "403" }] },
          summary: { blocked: 27 },
        },
      }),
      run({
        started_at: "2026-12-21T10:20:00.000Z",
        finished_at: "2026-12-21T10:31:00.000Z",
        per_source_counts: { coverage: { cycle_id: "50788454007-python", shard_id: "python" } },
      }),
    ]);
    expect(reading.status).toBe("blocked");
    expect(reading.count).toBe(27);
    expect(reading.cycleId).toBe("full-cycle");
    expect(reading.asOf).toBe("2026-12-21T10:04:00.000Z");
    expect(reading.fellBackFrom).toEqual({
      cycleId: "50788454007-python",
      asOf: "2026-12-21T10:31:00.000Z",
      skippedCycles: 1,
    });
    const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), blockedBoards: reading });
    expect(d.exitCode).toBe(0);
    expect(d.alert).toBeUndefined();
    expect(d.warnings?.join(" ")).toContain("27 board(s) were turned away");
    // The count must never read as a fact about the last fire.
    expect(d.warnings?.join(" ")).toContain("50788454007-python");
    expect(d.warnings?.join(" ")).toContain("not the last fire's");
  });

  it("a newer cycle that can answer is read with no fallback note", () => {
    const reading = evaluateBlockedBoards([
      run({
        started_at: "2026-12-21T09:50:00.000Z",
        finished_at: "2026-12-21T10:04:00.000Z",
        per_source_counts: { coverage: { cycle_id: "old", blocked: [{ name: "rippling-old", type: "rippling" }] }, summary: { blocked: 9 } },
      }),
      run({
        started_at: "2026-12-21T10:20:00.000Z",
        finished_at: "2026-12-21T10:31:00.000Z",
        per_source_counts: { coverage: { cycle_id: "new", blocked: [] }, summary: { blocked: 0 } },
      }),
    ]);
    expect(reading.status).toBe("none");
    expect(reading.cycleId).toBe("new");
    expect(reading.fellBackFrom).toBeUndefined();
  });

  it("an unreadable cycle is stated, not silently green", () => {
    const reading = evaluateBlockedBoards([run({ per_source_counts: { coverage: { cycle_id: "c-9" } } })]);
    const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }), blockedBoards: reading });
    expect(d.exitCode).toBe(0);
    expect(d.notice).toContain("blocked boards: unknown");
    expect(d.message).toContain("Blocked boards are unknown");
  });

  // Observed 21 Dec: eleven runs spread over 21 hours all carried cycle id 50583093315-1. Grouping by id alone read
  // 137 lost boards for a run that lost 32. A fire's shards start within minutes; fires are two hours apart.
  it("does not sum a day of fires that share one cycle id", () => {
    const readings = [
      ["2026-12-21T04:08:00.000Z", 32],
      ["2026-12-21T01:50:00.000Z", 2],
      ["2026-12-21T00:08:00.000Z", 42],
      ["2026-12-20T21:44:00.000Z", 20],
      ["2026-12-20T20:02:00.000Z", 41],
    ].map(([started, blocked]) =>
      run({
        started_at: String(started),
        finished_at: String(started),
        per_source_counts: { coverage: { cycle_id: "50583093315-1", blocked: [] }, summary: { blocked } },
      })
    );
    const reading = evaluateBlockedBoards(readings);
    expect(reading.status).toBe("blocked");
    // The 04:08 row only: 01:50 is 2h18m earlier, which is the next fire, not this one. Without the window this
    // read 137.
    expect(reading.count).toBe(32);
    expect(reading.rowsWithAnswer).toBe(1);
  });

  it("a caller that has not been taught to read it cannot change the gate by omission", () => {
    const d = decideSourceHealthGate({ health: health(), freshness: freshness({ status: "healthy" }) });
    expect(d.exitCode).toBe(0);
    expect(d.notice).toBeUndefined();
  });

  // ---------------------------------------------------------------------------
  // The column, not only the JSONB (21 Dec 2026). migration 20261221a added `blocked_boards` and scripts/ingest.ts
  // writes it, and nothing read it: the gate parsed the JSONB only. These cells give the two sources DIFFERENT values
  // on purpose - with the same value on both, a passing assertion cannot say which one was read.
  // ---------------------------------------------------------------------------
  it("the blocked_boards column wins when the row carries one", () => {
    const reading = evaluateBlockedBoards([
      run({
        blocked_boards: [{ name: "FromColumn", type: "wpjobs", reason: "HTTP error 403 (Forbidden)" }],
        per_source_counts: {
          coverage: { cycle_id: "c-col", blocked: [{ name: "FromJsonb", type: "rippling", message: "403" }] },
          summary: { blocked: 9 },
        },
      }),
    ]);
    expect(reading.status).toBe("blocked");
    expect(reading.count).toBe(1);
    expect(reading.boards.map((b) => b.name)).toEqual(["FromColumn"]);
    expect(reading.boards[0].reason).toBe("HTTP error 403 (Forbidden)");
  });

  it("a row written before the migration still answers from the JSONB", () => {
    const reading = evaluateBlockedBoards([
      run({
        // No blocked_boards key at all: the shape of every row written before 20261221a.
        per_source_counts: {
          coverage: { cycle_id: "c-jsonb", blocked: [{ name: "FromJsonb", type: "rippling", message: "403" }] },
          summary: { blocked: 27 },
        },
      }),
    ]);
    expect(reading.status).toBe("blocked");
    expect(reading.count).toBe(27);
    expect(reading.boards.map((b) => b.name)).toEqual(["FromJsonb"]);
  });

  it("an empty column is the run saying it lost none, and it outranks a stale JSONB", () => {
    const reading = evaluateBlockedBoards([
      run({
        blocked_boards: [],
        per_source_counts: {
          coverage: { cycle_id: "c-empty", blocked: [{ name: "FromJsonb", type: "rippling", message: "403" }] },
          summary: { blocked: 5 },
        },
      }),
    ]);
    expect(reading.status).toBe("none");
    expect(reading.count).toBe(0);
    expect(reading.boards).toEqual([]);
  });
});

describe("annotationError", () => {
  it("turns the verdict into a workflow command so the run page carries the reason", () => {
    expect(annotationError("[SOURCE-HEALTH-ALERT] radar payload is 3.2h behind")).toBe(
      "::error::[SOURCE-HEALTH-ALERT] radar payload is 3.2h behind",
    );
  });

  it("escapes what would break the command", () => {
    // A raw newline ends a workflow command, so a multi-line reason would arrive as its first line only. A bare %
    // is the escape character itself.
    expect(annotationError("a\nb")).toBe("::error::a%0Ab");
    expect(annotationError("50% of boards")).toBe("::error::50%25 of boards");
    expect(annotationError("a\rb")).toBe("::error::a%0Db");
  });
});

describe("degraded reads: a board read through a fallback is not a board read the normal way (29 Dec 2026)", () => {
  it("counts the boards a cycle read through a fallback, across its shards", () => {
    const reading = evaluateDegradedReads([
      run({
        started_at: "2026-12-29T02:54:00.000Z",
        finished_at: "2026-12-29T04:39:00.000Z",
        per_source_counts: {
          coverage: {
            cycle_id: "c-deg",
            degraded_reads: { "rippling: v1 list (ats.rippling.com answers a Cloudflare challenge)": 49 },
          },
        },
      }),
      run({
        started_at: "2026-12-29T02:56:00.000Z",
        finished_at: "2026-12-29T04:41:00.000Z",
        per_source_counts: {
          coverage: {
            cycle_id: "c-deg",
            degraded_reads: { "rippling: v1 list (ats.rippling.com answers a Cloudflare challenge)": 12 },
          },
        },
      }),
    ]);
    expect(reading.status).toBe("degraded");
    expect(reading.boards).toBe(61);
    expect(reading.reads[0].key).toContain("rippling");
    expect(reading.cycleId).toBe("c-deg");
  });

  it("says none when the cycle answered and recorded no fallback", () => {
    const reading = evaluateDegradedReads([
      run({ per_source_counts: { coverage: { cycle_id: "c-none", shard_id: 3 } } }),
    ]);
    expect(reading.status).toBe("none");
    expect(reading.boards).toBe(0);
  });

  it("says unknown, never none, when the row cannot answer", () => {
    const reading = evaluateDegradedReads([run({ per_source_counts: { summary: { failed: 0 } } })]);
    expect(reading.status).toBe("unknown");
  });

  it("says no_data with no runs at all", () => {
    expect(evaluateDegradedReads([]).status).toBe("no_data");
  });

  it("a row with no coverage block is not an answer", () => {
    expect(degradedReadsOfRun(run({ per_source_counts: { summary: { failed: 0 } } }))).toBeNull();
    expect(degradedReadsOfRun(run({ per_source_counts: { coverage: {} } }))).toEqual({ reads: [], boards: 0 });
  });
});
