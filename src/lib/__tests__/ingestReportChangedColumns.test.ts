import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { changedColumnReport, writeIngestReport } from "../../../scripts/ingest";

/**
 * The report artifact names the columns that differed (17 Dec).
 *
 * The run already accumulates a count per compared column and prints the top five of them per source, and nothing kept
 * the numbers: they lived only in a job log that expires, which is the wrong home for the one figure that says whether
 * an update write was a real payload change or an unstable field. The artifact the workflow uploads is the right home,
 * and it has to carry all of them rather than the printed five - a long flat tail is a different diagnosis from one
 * column dominating. `not-live` is split out because it is a row-cleanup marker, not a payload diff.
 *
 * These cases pin the shape, and pin that a source with nothing to report is left exactly as it was: the report's other
 * keys are read by eye, and an entry that grows a key for every source would be noise.
 */
function summaryWith(sources: any[]) {
  return {
    startedAt: "2026-12-17T00:00:00.000Z",
    completedAt: "2026-12-17T00:10:00.000Z",
    durationSeconds: 600,
    dryRun: false,
    totalFetched: 10,
    totalInserted: 4,
    totalUpdated: 6,
    totalUnchanged: 0,
    totalSkipped: 0,
    totalDuplicateSkipped: 0,
    totalWarnings: 0,
    totalFailed: 0,
    sources,
  } as any;
}

const progress = {
  sources_attempted: 1,
  slice_size: 1,
  sources_with_rows: 1,
  sources_left: 0,
  next_index: 1,
  jobs_fetched: 10,
  jobs_written: 10,
} as any;

const sourceRow = (extra: Record<string, unknown> = {}) => ({
  sourceId: "s1",
  sourceName: "Acme",
  type: "greenhouse",
  fetched: 10,
  inserted: 4,
  updated: 6,
  unchanged: 0,
  skipped: 0,
  failed: 0,
  warnings: 0,
  ...extra,
});

function writeAndRead(summary: any) {
  const dir = mkdtempSync(join(tmpdir(), "ingest-report-"));
  try {
    const path = writeIngestReport(summary, progress, dir);
    expect(path).toBeTruthy();
    return JSON.parse(readFileSync(path as string, "utf8"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("changedColumnReport", () => {
  it("keeps every content column, biggest first, and splits not-live out", () => {
    expect(
      changedColumnReport({ title: 2, last_seen_at: 0, salary_text: 5, skills: 1, "not-live": 40 }),
    ).toEqual({
      changed_columns: { salary_text: 5, title: 2, skills: 1, last_seen_at: 0 },
      not_live: 40,
    });
  });

  it("does not put not-live among the content columns", () => {
    const report = changedColumnReport({ "not-live": 7, title: 3 });
    expect(Object.keys(report.changed_columns || {})).toEqual(["title"]);
    expect(report.not_live).toBe(7);
  });

  it("reports only not_live for a source whose only change was a cleanup", () => {
    expect(changedColumnReport({ "not-live": 12 })).toEqual({ not_live: 12 });
  });

  it("says nothing at all for a source with no counts", () => {
    expect(changedColumnReport(undefined)).toEqual({});
    expect(changedColumnReport({})).toEqual({});
    expect(changedColumnReport({ "not-live": 0 })).toEqual({});
  });
});

describe("the ingest report artifact", () => {
  it("carries each source's changed columns beside the totals it already had", () => {
    const report = writeAndRead(
      summaryWith([
        sourceRow({ changedColumns: { title: 2, posted_at: 7, salary_text: 5, skills: 4, category: 3, "not-live": 9 } }),
      ]),
    );

    // All six, not the printed five, and ordered by count.
    expect(Object.keys(report.sources[0].changed_columns)).toEqual([
      "posted_at",
      "salary_text",
      "skills",
      "category",
      "title",
    ]);
    expect(report.sources[0].changed_columns.posted_at).toBe(7);
    expect(report.sources[0].not_live).toBe(9);
    expect("not-live" in report.sources[0].changed_columns).toBe(false);
    // The totals the artifact already carried are untouched by the addition.
    expect(report.sources[0].written).toBe(10);
    expect(report.sources[0].errors).toBe(0);
    expect(report.totals.written).toBe(10);
  });

  it("reports the deadlock retry count it was given, not a constant", () => {
    // A cell that only asserted the key at 0 would pass on a hard-coded zero (reviewer, 25 Dec 2026). This one hands
    // the writer a count and reads it back, so the value is pinned and not just the shape.
    const report = writeAndRead(summaryWith([sourceRow({ deadlockRetried: 2 })]));
    expect(report.sources[0].deadlock_retried).toBe(2);
  });

  it("gives a source with nothing to report the block fields, empty rather than absent", () => {
    const report = writeAndRead(summaryWith([sourceRow()]));

    expect(report.sources[0]).toEqual({
      source_id: "s1",
      name: "Acme",
      type: "greenhouse",
      fetched: 10,
      written: 10,
      unchanged: 0,
      skipped: 0,
      warnings: 0,
      errors: 0,
      // Every row names the block state and the message now: a source that is neither blocked nor erroring says so
      // with 0 and null, so a reader never has to guess which shape it got. The totals above are unchanged.
      blocked: 0,
      // Always present, null when there is no kind: a row that sometimes has a field and sometimes does not makes
      // every reader guess which shape it got. The split is declared/inferred and nothing else.
      block_kind: null,
      error: null,
      // And the first per-row write failure's reason, null on a source whose writes all landed (21 Dec): `error` is the
      // source-level verdict, so a run that could only say "300 errors" now says what the first one was. Same rule as
      // the two above - always present, so a reader never has to guess which shape it got.
      write_error_sample: null,
      // Write contention is its own count, and it is always present for the same reason (22 Dec): a shard that hit a
      // lock storm must not read like a clean one just because the number only lived in a log line. It is not a
      // warning and not a failure, so it sits beside `errors` rather than inside it.
      contended: 0,
      still_contended: 0,
      // The adapter's page log and the total the board reported (25 Dec), so a truncation is readable rather than
      // inferred. Both are always present: a source that reports no pages says so with an empty list and a null
      // total, the same rule as the fields above.
      pages: [],
      reportedTotal: null,
      // A statement Postgres aborted as a deadlock loser and the retry then wrote (25 Dec): always present, 0 when no
      // deadlock happened, so the artifact says the run saw none rather than leaving the reader to guess.
      deadlock_retried: 0,
      // The read verdict this board earned this run (28 Dec 2026): always present, null when the run built no evidence.
      // Null is not false - "the run could not say" and "the board was not read whole" are different facts, and a
      // reader that flattened them would count an unjudged board as a failed one.
      read_complete: null,
      read_reason: null,
    });
  });
});
