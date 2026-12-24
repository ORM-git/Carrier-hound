import { describe, expect, it } from "vitest";
import { countSourcesFetched, countSourcesWritten } from "../../../scripts/lib/ingestCoverage";

// Row 324: the shard coverage line counted `fetched > 0` and printed it as "returned rows", so a source that answered
// with rows and stored none - every posting already held, a parser that produced nothing writable, a write that failed
// after the fetch - was reported as productive. It is the number that gets quoted as coverage, and it was wrong in our
// favour. "Returned" and "wrote" are two questions; these cells pin that the line answers both.
describe("ingest coverage counts (row 324)", () => {
  it("does not count a source that fetched rows and wrote none as having written", () => {
    const rows = [{ fetched: 5, inserted: 0, updated: 0 }];
    expect(countSourcesFetched(rows)).toBe(1);
    expect(countSourcesWritten(rows)).toBe(0);
  });

  it("counts a source that wrote without fetching, because the write is the fact the line reports", () => {
    const rows = [{ fetched: 0, inserted: 3, updated: 0 }];
    expect(countSourcesFetched(rows)).toBe(0);
    expect(countSourcesWritten(rows)).toBe(1);
  });

  it("reads the report's own per-source shape, where inserted and updated are already folded into written", () => {
    const rows = [{ fetched: 9, written: 0 }, { fetched: 0, written: 2 }, { fetched: 4, written: 1 }];
    expect(countSourcesFetched(rows)).toBe(2);
    expect(countSourcesWritten(rows)).toBe(2);
  });

  it("treats a missing or null count as nothing, not as a write", () => {
    const rows = [{}, { fetched: null, inserted: null, updated: null }];
    expect(countSourcesFetched(rows)).toBe(0);
    expect(countSourcesWritten(rows)).toBe(0);
  });
});
