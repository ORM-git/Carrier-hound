import { describe, expect, it } from "vitest";
import {
  FACET_SNAPSHOT_TABLE,
  readFacetSnapshot,
  usableSnapshotRows,
  writeFacetSnapshot,
} from "@/lib/cache/jobFunctionFacetSnapshot";

/** The smallest stand-in for the service-role client: one table, one row, and a record of what was written. */
function fakeSupabase(opts: { row?: any; readError?: any; writeError?: any } = {}) {
  const written: any[] = [];
  const client: any = {
    from: (table: string) => {
      expect(table).toBe(FACET_SNAPSHOT_TABLE);
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({ data: opts.row ?? null, error: opts.readError ?? null }),
        upsert: async (rows: any[]) => {
          written.push(rows[0]);
          return { error: opts.writeError ?? null };
        },
      };
      return q;
    },
  };
  return { client, written };
}

const goodRows = [
  { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 1200 },
  { category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer", jobs: "800" },
  { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 90 },
];

describe("the job-function facet snapshot row", () => {
  it("reads a usable row and normalizes the bigint a driver may hand back as a string", async () => {
    const { client } = fakeSupabase({ row: { rows: goodRows, computed_at: "2026-12-23T05:00:00.000Z" } });
    const snapshot = await readFacetSnapshot(client);
    expect(snapshot?.rows).toHaveLength(3);
    expect(snapshot?.rows[1]).toEqual({ category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer", jobs: 800 });
    expect(snapshot?.computedAt).toBe(Date.parse("2026-12-23T05:00:00.000Z"));
  });

  it("treats an empty snapshot as a miss, because an empty one would hide every option in the sheet", async () => {
    const { client } = fakeSupabase({ row: { rows: [], computed_at: "2026-12-23T05:00:00.000Z" } });
    expect(await readFacetSnapshot(client)).toBeNull();
    expect(usableSnapshotRows([])).toBeNull();
  });

  it("treats a malformed row as a miss rather than serving counts it cannot trust", async () => {
    const { client } = fakeSupabase({ row: { rows: [{ category: "Software/Internet/AI", section: "Backend Engineering", pill: null }], computed_at: "2026-12-23T05:00:00.000Z" } });
    expect(await readFacetSnapshot(client)).toBeNull();
    expect(usableSnapshotRows([{ category: "", section: "Backend Engineering", pill: null, jobs: 3 }])).toBeNull();
    expect(usableSnapshotRows([{ category: "X", section: "Y", pill: null, jobs: "not a number" }])).toBeNull();
    expect(usableSnapshotRows([{ category: "X", section: "Y", pill: null, jobs: -1 }])).toBeNull();
  });

  it("skips the rows the RPC returns for jobs with no job function, and keeps the rest (23 Dec)", async () => {
    // The shape that stopped the first refresh run: job_function_facet_counts groups the LEFT JOIN, so every active job
    // the classifier has not placed contributes a row with a null category or a null section. 356 rows came back and the
    // writer rejected all of them as one malformed payload.
    const liveShaped = [
      { category: null, section: null, pill: null, jobs: 40 },
      { category: "Software/Internet/AI", section: null, pill: null, jobs: 7 },
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 1200 },
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer", jobs: "800" },
    ];
    const rows = usableSnapshotRows(liveShaped);
    expect(rows, "an unclassified job must not throw away every real count").toHaveLength(2);
    expect(rows?.map((r) => r.section)).toEqual(["Backend Engineering", "Backend Engineering"]);
    // And it is the same discard the route performs, so the numbers a reader sees cannot move.
    const { client } = fakeSupabase();
    expect(await writeFacetSnapshot(client, liveShaped)).toBe(true);
  });

  it("still rejects the payload for a real malformation, so the guard has not been weakened", async () => {
    // A usable row beside a broken one: the broken one is not an unclassified job, it is a count the sheet must not
    // trust, and one of those still voids the payload.
    expect(usableSnapshotRows([
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 1200 },
      { category: "Sales", section: "Inside Sales", pill: null, jobs: "many" },
    ])).toBeNull();
    expect(usableSnapshotRows([
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: 7, jobs: 1200 },
    ])).toBeNull();
    // A payload that is empty after the discard is still a miss, not an empty sheet.
    expect(usableSnapshotRows([{ category: null, section: null, pill: null, jobs: 40 }])).toBeNull();
  });

  it("treats a read error as a miss", async () => {
    const { client } = fakeSupabase({ row: null, readError: { message: "relation does not exist" } });
    expect(await readFacetSnapshot(client)).toBeNull();
  });

  it("writes the single row with its count, its byte size and a fresh timestamp", async () => {
    const { client, written } = fakeSupabase();
    expect(await writeFacetSnapshot(client, goodRows)).toBe(true);
    expect(written).toHaveLength(1);
    expect(written[0].id).toBe(1);
    expect(written[0].row_count).toBe(3);
    expect(written[0].payload_bytes).toBeGreaterThan(0);
    expect(Number.isFinite(Date.parse(written[0].computed_at))).toBe(true);
  });

  it("refuses to write an empty or malformed snapshot, so a bad RPC answer never blanks the sheet", async () => {
    const { client, written } = fakeSupabase();
    expect(await writeFacetSnapshot(client, [])).toBe(false);
    expect(await writeFacetSnapshot(client, null)).toBe(false);
    expect(written).toHaveLength(0);
  });

  it("refuses a payload over the size cap instead of letting the table CHECK reject it", async () => {
    const { client, written } = fakeSupabase();
    const huge = Array.from({ length: 4000 }, (_, i) => ({ category: `Category ${i}`, section: `Section ${"x".repeat(40)} ${i}`, pill: `Pill ${"y".repeat(40)} ${i}`, jobs: i }));
    expect(await writeFacetSnapshot(client, huge)).toBe(false);
    expect(written).toHaveLength(0);
  });

  it("reports a failed write instead of claiming the row was stored", async () => {
    const { client } = fakeSupabase({ writeError: { message: "permission denied for table" } });
    expect(await writeFacetSnapshot(client, goodRows)).toBe(false);
  });
});
