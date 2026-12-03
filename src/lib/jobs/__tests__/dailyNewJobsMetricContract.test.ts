// Row 39 contract, synthetic fixtures only. Results are NOT live job counts.
import { describe, expect, it } from "vitest";
import {
  computeDailyNewJobsMetrics,
  type DailyNewJobsMetrics,
  type FetchObservation,
  type JobRow,
} from "@/lib/jobs/dailyNewJobsMetricContract";

const W = { startInclusive: "2026-11-25T00:00:00Z", endExclusive: "2026-11-26T00:00:00Z" };
const row = (id: string, o: Partial<JobRow> = {}): JobRow => ({
  id, sourceId: "gh:acme", sourceJobId: id, createdAt: "2026-11-25T08:00:00Z",
  isActive: true, status: "active", canonicalKey: id, ...o,
});
const seen = (r: JobRow, seenAt = "2026-11-25T09:00:00Z"): FetchObservation =>
  ({ sourceId: r.sourceId, sourceJobId: r.sourceJobId, seenAt });
const run = (rows: JobRow[], obs: FetchObservation[] = []) => computeDailyNewJobsMetrics(rows, obs, W);

// Mutants for the negative controls: plausible but wrong simplifications.
const collapseRepostsIntoArrivals = (m: DailyNewJobsMetrics) => ({ ...m, retainedArrivals: m.retainedArrivals + m.reposts, reposts: 0 });
const collapseByTitleWithoutCanonicalRule = (rows: JobRow[], titles: Record<string, string>) =>
  run(rows.map((r) => ({ ...r, canonicalKey: r.canonicalKey ?? titles[r.id] })));

const expectRepostSeparate = (m: DailyNewJobsMetrics) => {
  expect(m.retainedArrivals).toBe(0);
  expect(m.reposts).toBe(1);
};

describe("row 39 daily new jobs metric contract", () => {
  it("1. a refresh of yesterday's job is an update, not a new retained arrival", () => {
    const old = row("1", { createdAt: "2026-11-24T10:00:00Z" });
    const m = run([old], [seen(old)]);
    expect(m).toMatchObject({ fetchObservations: 1, updates: 1, visibleListingsCreated: 0, retainedArrivals: 0 });
  });

  it("2. the same source identity resent today is one creation plus updates, not double-counted", () => {
    const r = row("1");
    const m = run([r], [seen(r, "2026-11-25T08:00:00Z"), seen(r, "2026-11-25T12:00:00Z"), seen(r, "2026-11-25T18:00:00Z")]);
    expect(m).toMatchObject({ fetchObservations: 3, updates: 2, visibleListingsCreated: 1, retainedArrivals: 1 });
  });

  it("3. the same role on two boards: visible count says 2, contract says 1 arrival + 1 cross-board duplicate", () => {
    const gh = row("gh-1", { canonicalKey: "acme|engineer" });
    const lv = row("lv-abc", { sourceId: "lv:acme", createdAt: "2026-11-25T09:00:00Z", canonicalKey: "acme|engineer" });
    const m = run([gh, lv]);
    expect(m.visibleListingsCreated).toBe(2); // where the current visible-listing count double-counts
    expect(m).toMatchObject({ retainedArrivals: 1, crossBoardDuplicates: 1, reposts: 0 });
  });

  it("4. a repost under a new source identity is reported apart from first arrivals", () => {
    const expired = row("1", { createdAt: "2026-11-20T08:00:00Z", isActive: false, status: "expired", canonicalKey: "acme|engineer" });
    const repost = row("2", { canonicalKey: "acme|engineer" });
    const m = run([expired, repost]);
    expect(m.visibleListingsCreated).toBe(1); // where the current visible-listing count counts a repost as new
    expectRepostSeparate(m);

    const sameBoardNewId = run([row("1", { createdAt: "2026-11-20T08:00:00Z", canonicalKey: "k" }), row("2", { canonicalKey: "k" })]);
    expectRepostSeparate(sameBoardNewId);
  });

  it("5. inactive or expired rows created in the window are not retained arrivals", () => {
    const m = run([
      row("a", { isActive: false, status: "expired" }),
      row("b", { isActive: true, status: "expired" }),
      row("c", { isActive: false, status: "active" }),
    ]);
    expect(m).toMatchObject({ visibleListingsCreated: 0, retainedArrivals: 0, crossBoardDuplicates: 0, reposts: 0 });
  });

  it("6. UTC window is [start inclusive, end exclusive)", () => {
    const m = run([
      row("before", { createdAt: "2026-11-24T23:59:59.999Z" }),
      row("start", { createdAt: "2026-11-25T00:00:00Z" }),
      row("ist", { createdAt: "2026-11-25T05:30:00+05:30" }), // = 00:00Z, inside
      row("last", { createdAt: "2026-11-25T23:59:59.999Z" }),
      row("end", { createdAt: "2026-11-26T00:00:00Z" }),
    ]);
    expect(m.retainedArrivals).toBe(3);
    expect(() => computeDailyNewJobsMetrics([], [], { startInclusive: W.endExclusive, endExclusive: W.startInclusive })).toThrow(/startInclusive/);
    expect(() => computeDailyNewJobsMetrics([], [], { startInclusive: "today", endExclusive: W.endExclusive })).toThrow(/invalid instant/);
  });

  describe("7. negative controls", () => {
    it("collapsing reposts into first arrivals fails the repost test", () => {
      const m = run([row("1", { createdAt: "2026-11-20T08:00:00Z", isActive: false, status: "expired", canonicalKey: "k" }), row("2", { canonicalKey: "k" })]);
      expect(() => expectRepostSeparate(collapseRepostsIntoArrivals(m))).toThrow();
    });

    it("without a canonical rule, cross-board rows stay separate; collapsing by title fails", () => {
      const rows = [row("gh-1", { canonicalKey: null }), row("lv-abc", { sourceId: "lv:acme", canonicalKey: null })];
      const expectNoCollapse = (m: DailyNewJobsMetrics) => expect(m).toMatchObject({ retainedArrivals: 2, crossBoardDuplicates: 0 });
      expectNoCollapse(run(rows));
      expect(() => expectNoCollapse(collapseByTitleWithoutCanonicalRule(rows, { "gh-1": "engineer", "lv-abc": "engineer" }))).toThrow();
    });
  });

  it("invariant: visible listings created = arrivals + cross-board duplicates + reposts", () => {
    const m = run([
      row("new"),
      row("gh", { canonicalKey: "x" }), row("lv", { sourceId: "lv:acme", createdAt: "2026-11-25T09:00:00Z", canonicalKey: "x" }),
      row("old", { createdAt: "2026-11-01T00:00:00Z", isActive: false, status: "expired", canonicalKey: "y" }), row("re", { canonicalKey: "y" }),
    ]);
    expect(m.visibleListingsCreated).toBe(4);
    expect(m.retainedArrivals + m.crossBoardDuplicates + m.reposts).toBe(m.visibleListingsCreated);
  });
});
