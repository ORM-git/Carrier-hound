import { describe, expect, it } from "vitest";
import { reportSourceRow } from "../../../../scripts/ingest";

/**
 * A board that came back much smaller was undiagnosable after the fact (main, 25 Dec 2026).
 *
 * The report showed `fetched 7,366, written 469, unchanged 6,897`, which sums exactly - so the fetch did not stop
 * early and discard a subset - and said nothing about the pages. The one shape that explains it, a last page returning
 * zero rows with HTTP 200, left no trace in ingest-report.json, and `pages` was not a key anywhere in the file.
 *
 * The adapter's page log already reached fetch_evidence; these cells pin that it reaches the JSON report too.
 */
const base = {
  sourceId: "s1", sourceName: "Acme", type: "greenhouse" as any,
  fetched: 3, normalized: 3, inserted: 1, updated: 2, skipped: 0, failed: 0,
};

describe("ingest-report.json carries the page log", () => {
  it("writes the adapter's pages and reported total onto the source row", () => {
    const row = reportSourceRow({
      ...base,
      pages: [
        { index: 0, status: "ok", httpStatus: 200, jobsReturned: 100 },
        { index: 1, status: "ok", httpStatus: 200, jobsReturned: 0 },
      ],
      reportedTotal: 100,
    } as any);
    expect(row.pages).toEqual([
      { index: 0, status: "ok", httpStatus: 200, jobsReturned: 100 },
      { index: 1, status: "ok", httpStatus: 200, jobsReturned: 0 },
    ]);
    expect(row.reportedTotal).toBe(100);
    // The truncation shape, readable: the last page answered 200 and returned nothing while the board's own total says
    // there were 100 rows.
    expect((row.pages as any[]).at(-1)).toMatchObject({ httpStatus: 200, jobsReturned: 0 });
  });

  it("answers empty and null for an adapter that reports neither, rather than omitting the keys", () => {
    const row = reportSourceRow(base as any);
    expect(row.pages).toEqual([]);
    expect(row.reportedTotal).toBeNull();
  });
});
