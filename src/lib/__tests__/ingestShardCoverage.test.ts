import { describe, expect, it } from "vitest";
import {
  effectiveRunJobCap,
  resumeIndexForSlice,
  resumeIndexFromCursor,
  pickShardCursor,
  buildVisitIndex,
  orderSliceByVisitAge,
  visitOrderEnabled,
  estimateVisitCostSeconds,
  promoteNeverVisited,
  deferredQueueFrom,
  DEFERRALS_BEFORE_UNCONDITIONAL,
  visitOrderFallback,
  NEVER_VISITED_BUDGET_SECONDS,
  DETAIL_SECONDS_PER_BOARD_CAP,
  LIST_FETCH_SECONDS_PER_SOURCE,
  VISIT_HISTORY_RUNS,
  WORKFLOW_DEFAULT_RUN_CAP,
  JOBS_PER_SOURCE_MEASURED,
  SLOW_DAY_HEADROOM,
} from "../../../scripts/ingest";

/**
 * Coverage across runs (12 Dec 2026).
 *
 * The slice a fire walks comes from a fixed config file, so a cap that cuts the work list costs the tail in every
 * future cycle, not once. Measured on four shards under the 15,000 cap: 4,269 sources left, 4,057 of them holding
 * live jobs, 143,243 active jobs never re-fetched. These are the numbers that keep that from happening silently.
 */
describe("effectiveRunJobCap", () => {
  it("raises the workflow's own cap, from the measured jobs per source", () => {
    // 1,669 sources is a real shard: 33.1 jobs per source is 55,244, and 1.2 headroom takes it to 66,293.
    const raised = effectiveRunJobCap(WORKFLOW_DEFAULT_RUN_CAP, 1669, { capArgPresent: true });
    expect(raised).toBe(Math.ceil(1669 * JOBS_PER_SOURCE_MEASURED * SLOW_DAY_HEADROOM));
    expect(raised).toBe(66293);
  });

  it("leaves an operator's explicit cap exactly as given, even when it cannot cover the slice", () => {
    // A human asking for 300 rows gets 300 rows. Before this, a --cap 300 over 20,063 sources became 796,902.
    expect(effectiveRunJobCap(300, 20063, { capArgPresent: true })).toBe(300);
    expect(effectiveRunJobCap(300, 1669, { capArgPresent: true })).toBe(300);
    expect(effectiveRunJobCap(15001, 1669, { capArgPresent: true })).toBe(15001);
  });

  it("keeps a cap that is already large enough, and keeps it exactly", () => {
    expect(effectiveRunJobCap(80000, 1669, { capArgPresent: true })).toBe(80000);
    expect(effectiveRunJobCap(80000, 1669)).toBe(80000);
  });

  it("derives for a run with no cap argument, and for the workflow's own default value", () => {
    expect(effectiveRunJobCap(WORKFLOW_DEFAULT_RUN_CAP, 1669)).toBe(66293);
    expect(effectiveRunJobCap(50000, 1669)).toBe(66293); // the code default is below what the slice needs
  });

  it("changes nothing when there is no slice to cover", () => {
    expect(effectiveRunJobCap(15000, null)).toBe(15000);
    expect(effectiveRunJobCap(15000, 0)).toBe(15000);
    expect(effectiveRunJobCap(15000, undefined)).toBe(15000);
  });
});

describe("resumeIndexForSlice", () => {
  const slice = ["a", "b", "c", "d", "e"];

  it("resumes after the last source actually attempted", () => {
    expect(resumeIndexForSlice(slice, ["a", "b", "c"])).toBe(3);
  });

  it("resumes after the last attempted source even when the run skipped one in the middle", () => {
    // A paused source is dropped from the list; the cursor must still point past everything already covered.
    expect(resumeIndexForSlice(slice, ["a", "c"])).toBe(3);
  });

  it("returns 0 when nothing was attempted, and stays in range when the whole slice was", () => {
    expect(resumeIndexForSlice(slice, [])).toBe(0);
    expect(resumeIndexForSlice(slice, slice)).toBe(5);
  });
});

describe("resumeIndexFromCursor", () => {
  const slice = ["a", "b", "c", "d", "e"];

  it("resumes after the source the last visit stopped at", () => {
    expect(resumeIndexFromCursor(slice, "c")).toBe(3);
  });

  it("follows the id when a config change shifts the slice", () => {
    // A source was inserted above the old resume point: a stored count of 3 would now land on "c" and skip nothing,
    // but a count of 4 stored before the insert would land on "d" and skip "c" forever. The id follows its source.
    const shifted = ["x", "a", "b", "c", "d", "e"];
    expect(resumeIndexFromCursor(shifted, "c")).toBe(4);
  });

  it("starts at the top when the source is gone, and when there is no cursor", () => {
    expect(resumeIndexFromCursor(slice, "gone")).toBe(0);
    expect(resumeIndexFromCursor(slice, null)).toBe(0);
    expect(resumeIndexFromCursor(slice, "")).toBe(0);
    expect(resumeIndexFromCursor([], "a")).toBe(0);
  });
});

describe("pickShardCursor", () => {
  const row = (finished_at: string, shard_id: number, last_source_id: string | null, slice_size = 1669) => ({
    finished_at,
    per_source_counts: { coverage: { shard_id, shard_progress: { last_source_id, slice_size } } },
  });

  it("takes the newest progress for this shard only", () => {
    const rows = [row("2026-12-12T10:00:00Z", 5, "lever:acme"), row("2026-12-12T08:00:00Z", 4, "lever:other"), row("2026-12-11T10:00:00Z", 5, "lever:older")];
    expect(pickShardCursor(rows, 5)).toEqual({ lastSourceId: "lever:acme", sliceSize: 1669, from: "2026-12-12T10:00:00Z" });
  });

  it("starts at the top when there is no progress for this shard, or no shard", () => {
    expect(pickShardCursor([row("2026-12-12T10:00:00Z", 4, "lever:other")], 5)).toEqual({ lastSourceId: null, sliceSize: null, from: null });
    expect(pickShardCursor([], 5)).toEqual({ lastSourceId: null, sliceSize: null, from: null });
    expect(pickShardCursor([row("2026-12-12T10:00:00Z", 5, "lever:acme")], null)).toEqual({ lastSourceId: null, sliceSize: null, from: null });
  });

  it("starts at the top rather than trusting a corrupt cursor", () => {
    const rows = [{ finished_at: "2026-12-12T10:00:00Z", per_source_counts: { coverage: { shard_id: 5, shard_progress: { last_source_id: 42, slice_size: -1 } } } }];
    expect(pickShardCursor(rows, 5)).toEqual({ lastSourceId: null, sliceSize: null, from: "2026-12-12T10:00:00Z" });
    expect(pickShardCursor([{ finished_at: "x", per_source_counts: null }], 5)).toEqual({ lastSourceId: null, sliceSize: null, from: null });
  });
});

/**
 * Visit order (13 Dec 2026).
 *
 * 502 keka boards were appended to the config in twelve hours and 467 of them had never been attempted, because the
 * slice walked in config order and the deadline cuts its tail. These are the numbers behind ordering a slice by when
 * each source was last attempted instead.
 */
describe("visitOrderEnabled", () => {
  it("is on unless something says off", () => {
    expect(visitOrderEnabled(undefined)).toBe(true);
    expect(visitOrderEnabled("")).toBe(true);
    expect(visitOrderEnabled("on")).toBe(true);
    expect(visitOrderEnabled("true")).toBe(true);
    expect(visitOrderEnabled("off")).toBe(false);
    expect(visitOrderEnabled(" OFF ")).toBe(false);
    expect(visitOrderEnabled("false")).toBe(false);
    expect(visitOrderEnabled("0")).toBe(false);
  });
});

describe("buildVisitIndex", () => {
  const row = (started_at: string, counts: Record<string, unknown>) => ({ started_at, per_source_counts: counts });

  it("keeps the newest attempt per source and ignores the bookkeeping keys", () => {
    const index = buildVisitIndex([
      row("2026-12-13T00:38:00Z", { "keka-shreenm": 73, "lever-acme": 0, coverage: { shard_id: 8 }, ai_enrichment: { rows: 3 } }),
      row("2026-12-12T22:01:00Z", { "keka-shreenm": 70, "ashby-beta": 4 }),
    ]);
    expect(index.get("keka-shreenm")).toBe("2026-12-13T00:38:00Z");
    expect(index.get("lever-acme")).toBe("2026-12-13T00:38:00Z");
    expect(index.get("ashby-beta")).toBe("2026-12-12T22:01:00Z");
    expect(index.has("coverage")).toBe(false);
    expect(index.has("ai_enrichment")).toBe(false);
  });

  it("reads a row with no counts, or no time, as nothing at all", () => {
    const index = buildVisitIndex([
      { started_at: "2026-12-13T00:38:00Z", per_source_counts: null },
      { per_source_counts: { "keka-x": 1 } },
      null,
    ]);
    expect(index.size).toBe(0);
  });

  it("falls back to finished_at on a row that carries no started_at", () => {
    expect(buildVisitIndex([{ finished_at: "2026-12-12T10:00:00Z", per_source_counts: { "lever-acme": 2 } }]).get("lever-acme"))
      .toBe("2026-12-12T10:00:00Z");
  });
});

describe("orderSliceByVisitAge", () => {
  const slice = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];

  it("puts never-attempted sources first, in config order", () => {
    const index = new Map([["b", "2026-12-13T00:00:00Z"], ["d", "2026-12-12T00:00:00Z"]]);
    expect(orderSliceByVisitAge(slice, index).map((s) => s.id)).toEqual(["a", "c", "d", "b"]);
  });

  it("then orders the rest longest wait first", () => {
    const index = new Map([
      ["a", "2026-12-13T06:00:00Z"],
      ["b", "2026-12-11T00:00:00Z"],
      ["c", "2026-12-12T00:00:00Z"],
      ["d", "2026-12-13T00:00:00Z"],
    ]);
    expect(orderSliceByVisitAge(slice, index).map((s) => s.id)).toEqual(["b", "c", "d", "a"]);
  });

  it("keeps config order between two sources visited in the same run", () => {
    const index = new Map([
      ["d", "2026-12-12T00:00:00Z"],
      ["c", "2026-12-12T00:00:00Z"],
      ["b", "2026-12-13T00:00:00Z"],
      ["a", "2026-12-13T00:00:00Z"],
    ]);
    expect(orderSliceByVisitAge(slice, index).map((s) => s.id)).toEqual(["c", "d", "a", "b"]);
  });

  it("returns a permutation: nothing added, nothing lost, nothing duplicated", () => {
    const index = new Map([["b", "2026-12-12T00:00:00Z"]]);
    const ordered = orderSliceByVisitAge(slice, index);
    expect(ordered).toHaveLength(slice.length);
    expect(new Set(ordered.map((s) => s.id))).toEqual(new Set(slice.map((s) => s.id)));
  });

  it("handles an empty slice and an empty index", () => {
    expect(orderSliceByVisitAge([], new Map())).toEqual([]);
    expect(orderSliceByVisitAge(slice, new Map()).map((s) => s.id)).toEqual(["a", "b", "c", "d"]);
  });

  it("reads the window as ten visits per shard", () => {
    // Raised from 36 on 22 Dec: three visits per shard covered ~72 h against a ~24 h cycle and a queue that needs
    // several cycles, so 71% of shard 11's "never-visited" sources had been visited before the window. The number is
    // pinned deliberately - a shorter window here would quietly turn served sources back into backlog.
    expect(VISIT_HISTORY_RUNS).toBe(120);
    expect(VISIT_HISTORY_RUNS).toBeGreaterThanOrEqual(12 * 4);
  });
});

/**
 * The cap on the never-visited block (13 Dec 2026).
 *
 * Promoting every never-visited source to the front of a slice is right for a keka board, whose postings arrive with
 * their bodies, and wrong for a bamboo board, whose postings each need a detail request at 1/second. Measured: 9
 * postings 9.0 s, 4 postings 4.0 s, 4 postings 4.0 s. 600 never-visited bamboo boards would be 600 x 33 s = 19,800 s
 * against a 6,000 s deadline, so the block is capped by cost, not by count.
 */
describe("estimateVisitCostSeconds", () => {
  it("charges the detail pass to the families that fetch a body per posting", () => {
    for (const type of ["bamboohr", "oracle", "paylocity", "smartrecruiters"]) {
      expect(estimateVisitCostSeconds({ type })).toBeCloseTo(JOBS_PER_SOURCE_MEASURED, 5);
    }
  });

  it("charges a board's detail pass no more than its own budget allows", () => {
    expect(estimateVisitCostSeconds({ type: "bamboohr" })).toBeLessThanOrEqual(DETAIL_SECONDS_PER_BOARD_CAP);
  });

  it("charges a list fetch to the families whose postings carry their bodies", () => {
    for (const type of ["keka", "greenhouse", "lever", "ashby", "breezy"]) {
      expect(estimateVisitCostSeconds({ type })).toBe(LIST_FETCH_SECONDS_PER_SOURCE);
    }
  });
});

describe("promoteNeverVisited", () => {
  const board = (id: string, type: string) => ({ id, type });

  it("promotes every keka board in a slice: they cost a list fetch each", () => {
    const slice = Array.from({ length: 446 }, (_, i) => board(`keka-${i}`, "keka"));
    const { promoted, deferred, seconds } = promoteNeverVisited(slice, new Map());
    expect(promoted).toHaveLength(446);
    expect(deferred).toHaveLength(0);
    expect(seconds).toBe(446 * LIST_FETCH_SECONDS_PER_SOURCE);
    expect(seconds).toBeLessThanOrEqual(NEVER_VISITED_BUDGET_SECONDS);
  });

  it("caps a bamboo block at the budget, and defers the rest rather than dropping them", () => {
    const slice = Array.from({ length: 600 }, (_, i) => board(`bamboo-${i}`, "bamboohr"));
    const { promoted, deferred, seconds } = promoteNeverVisited(slice, new Map());
    expect(promoted.length).toBe(Math.floor(NEVER_VISITED_BUDGET_SECONDS / 33));
    expect(promoted.length + deferred.length).toBe(600);
    expect(seconds).toBeLessThanOrEqual(NEVER_VISITED_BUDGET_SECONDS);
    // 1,800 s of a 6,000 s deadline, at 33 s a board: 54 boards a visit, so 600 boards clear in 12 visits.
    expect(Math.ceil(600 / promoted.length)).toBe(12);
  });

  it("never promotes nothing, even when one board costs more than the budget", () => {
    const { promoted, deferred } = promoteNeverVisited([board("bamboo-0", "bamboohr"), board("bamboo-1", "bamboohr")], new Map(), 10);
    expect(promoted).toHaveLength(1);
    expect(deferred).toHaveLength(1);
  });

  it("leaves already-visited sources out of the promotion entirely", () => {
    const slice = [board("keka-0", "keka"), board("keka-1", "keka")];
    const { promoted } = promoteNeverVisited(slice, new Map([["keka-1", "2026-12-13T00:00:00Z"]]));
    expect(promoted.map((s) => s.id)).toEqual(["keka-0"]);
  });

  it("keeps the whole slice inside a 100-minute deadline with the block at its worst case", () => {
    // Worst case the parent's numbers describe: a slice of nothing but never-visited bamboo boards.
    const worst = 600 * 33;
    expect(worst).toBeGreaterThan(6000); // it would not fit, which is the reason the cap exists
    const { promoted } = promoteNeverVisited(
      Array.from({ length: 600 }, (_, i) => board(`bamboo-${i}`, "bamboohr")),
      new Map()
    );
    expect(promoted.length * 33).toBeLessThanOrEqual(1800);
    expect(1800).toBeLessThan(6000);
  });
});

describe("the deferral carry-over (22 Dec)", () => {
  const board = (id: string, type: string) => ({ id, type });

  it("promotes a source that has been deferred twice, whatever the budget says", () => {
    // Two bamboo boards already waited two visits; the budget cannot fit either of them from zero.
    const slice = [board("bamboo-0", "bamboohr"), board("bamboo-1", "bamboohr")];
    const carryOver = new Map([["bamboo-1", DEFERRALS_BEFORE_UNCONDITIONAL]]);
    const { promoted } = promoteNeverVisited(slice, new Map(), 10, carryOver);
    expect(promoted.map((s) => s.id)).toContain("bamboo-1");
  });

  it("serves the longest wait first, not config position", () => {
    // keka-2 sits last in config order and has waited longest, so it is promoted ahead of keka-0 and keka-1.
    const slice = [board("keka-0", "keka"), board("keka-1", "keka"), board("keka-2", "keka")];
    const carryOver = new Map([["keka-2", 1]]);
    const { promoted } = promoteNeverVisited(slice, new Map(), LIST_FETCH_SECONDS_PER_SOURCE, carryOver);
    expect(promoted.map((s) => s.id)).toEqual(["keka-2"]);
  });

  it("serves the cheaper board first among sources that have waited the same number of visits", () => {
    // The budget is spent in seconds, so a run of detail-bearing boards at the front eats the whole block and a cheap
    // list-only board behind them waits on their cost. Measured on shard 11 on 22 Dec: 83 promoted against 307
    // deferred, which at 1.5 s each would have been 124 s of an 1,800 s budget.
    const slice = [board("bamboo-0", "bamboohr"), board("ashby-0", "ashby")];
    const carryOver = new Map([["bamboo-0", 1], ["ashby-0", 1]]);
    const { promoted } = promoteNeverVisited(slice, new Map(), LIST_FETCH_SECONDS_PER_SOURCE, carryOver);
    expect(promoted.map((s) => s.id)).toEqual(["ashby-0"]);
  });

  it("never lets cost outrank the wait: a cheaper board that has waited less still goes second", () => {
    const slice = [board("ashby-0", "ashby"), board("bamboo-0", "bamboohr")];
    const carryOver = new Map([["ashby-0", 0], ["bamboo-0", 1]]);
    const { promoted } = promoteNeverVisited(slice, new Map(), LIST_FETCH_SECONDS_PER_SOURCE, carryOver);
    expect(promoted.map((s) => s.id)).toEqual(["bamboo-0"]);
  });

  it("keeps config order between sources that have waited the same number of visits", () => {
    const slice = [board("keka-0", "keka"), board("keka-1", "keka")];
    const { promoted } = promoteNeverVisited(slice, new Map(), LIST_FETCH_SECONDS_PER_SOURCE, new Map([["keka-0", 1], ["keka-1", 1]]));
    expect(promoted.map((s) => s.id)).toEqual(["keka-0"]);
  });

  it("counts a deferral for every source it defers, so the next visit knows its wait", () => {
    const slice = Array.from({ length: 5 }, (_, i) => board(`keka-${i}`, "keka"));
    const { queue } = promoteNeverVisited(slice, new Map(), LIST_FETCH_SECONDS_PER_SOURCE, new Map([["keka-0", 1]]));
    expect(queue).toEqual([
      { id: "keka-1", deferred: 1 },
      { id: "keka-2", deferred: 1 },
      { id: "keka-3", deferred: 1 },
      { id: "keka-4", deferred: 1 },
    ]);
  });

  it("never counts a visited source, so a board cannot re-enter the queue by being served", () => {
    const slice = [board("keka-0", "keka")];
    const { promoted, queue } = promoteNeverVisited(slice, new Map([["keka-0", "2026-12-20T00:00:00Z"]]), 10, new Map([["keka-0", 5]]));
    expect(promoted).toHaveLength(0);
    expect(queue).toHaveLength(0);
  });

  it("reads the queue from the last visit to the same shard, not from another shard's row", () => {
    const rows = [
      { finished_at: "2026-12-21T07:20:00Z", per_source_counts: { coverage: { shard_id: 11, shard_progress: { deferred_queue: [{ id: "ashby-defense-unicorns", deferred: 2 }] } } } },
      { finished_at: "2026-12-21T09:38:00Z", per_source_counts: { coverage: { shard_id: 0, shard_progress: { deferred_queue: [{ id: "greenhouse-other", deferred: 1 }] } } } },
    ];
    const waits = deferredQueueFrom(rows, 11);
    expect(waits.get("ashby-defense-unicorns")).toBe(2);
    expect(waits.has("greenhouse-other")).toBe(false);
  });

  it("reads nothing from a run that recorded no queue, which is every run before this change", () => {
    const rows = [{ finished_at: "2026-12-20T00:00:00Z", per_source_counts: { coverage: { shard_id: 11, shard_progress: { slice_size: 1728 } } } }];
    expect(deferredQueueFrom(rows, 11).size).toBe(0);
  });
});

describe("visitOrderFallback", () => {
  it("says so only when the order was asked for and the history read returned nothing", () => {
    expect(visitOrderFallback(true, 0)).toBe(true);
    expect(visitOrderFallback(true, 1)).toBe(false);
    expect(visitOrderFallback(false, 0)).toBe(false);
  });
});
