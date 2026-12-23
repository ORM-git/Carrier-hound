import { describe, expect, it, vi } from "vitest";
import {
  FACET_SNAPSHOT_TABLE,
  readFacetSnapshot,
  usableSnapshotRows,
  writeFacetSnapshot,
} from "@/lib/cache/jobFunctionFacetSnapshot";

/** The smallest stand-in for the service-role client: one table, one row, and a record of what was written. */
function fakeSupabase(opts: { row?: any; readError?: any; writeError?: any; storedRowCount?: number | null } = {}) {
  const written: any[] = [];
  const client: any = {
    from: (table: string) => {
      expect(table).toBe(FACET_SNAPSHOT_TABLE);
      const q: any = {
        select: () => q,
        eq: () => q,
        maybeSingle: async () => ({
          data: opts.row ?? (opts.storedRowCount === undefined || opts.storedRowCount === null ? null : { row_count: opts.storedRowCount }),
          error: opts.readError ?? null,
        }),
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

  it("refuses a well-formed payload that has lost rows against the stored row, and says so loudly (23 Dec)", async () => {
    // The failure nobody notices: every row validates, so the write would succeed and the sheet would quietly lose
    // sections until the next refresh. 200 rows against a stored 356 is well below the 80% floor.
    const rows = Array.from({ length: 200 }, (_, i) => ({ category: `Category ${i}`, section: `Section ${i}`, pill: null, jobs: i + 1 }));
    const { client, written } = fakeSupabase({ storedRowCount: 356 });
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((msg: any) => { errors.push(String(msg)); });
    try {
      expect(await writeFacetSnapshot(client, rows)).toBe(false);
      // Loud, not silent: the refresh job exits 1 on a false, and the reason names both numbers.
      expect(errors.join(" ")).toContain("200 rows");
      expect(errors.join(" ")).toContain("356");
      expect(written).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("accepts a payload that keeps the row count, and the first write when there is no row to compare", async () => {
    const rows = Array.from({ length: 356 }, (_, i) => ({ category: `Category ${i}`, section: `Section ${i}`, pill: null, jobs: i + 1 }));
    // 285 clears the 80% floor of 356 (284.8), so real growth and small drift both pass.
    const keep = rows.slice(0, 285);
    const stored = fakeSupabase({ storedRowCount: 356 });
    expect(await writeFacetSnapshot(stored.client, keep)).toBe(true);
    expect(stored.written).toHaveLength(1);
    // No previous row is not "below the threshold": the first write must land.
    const first = fakeSupabase();
    expect(await writeFacetSnapshot(first.client, rows)).toBe(true);
    expect(first.written).toHaveLength(1);
  });

  it("lets a real shrink through when the ratio is lowered for that run", async () => {
    // Real shrinkage is not distinguished from a bad payload, so the lever is the ratio. 0 accepts any non-empty payload.
    const rows = Array.from({ length: 100 }, (_, i) => ({ category: `Category ${i}`, section: `Section ${i}`, pill: null, jobs: i + 1 }));
    const { client, written } = fakeSupabase({ storedRowCount: 356 });
    const previous = process.env.FACET_SNAPSHOT_MIN_ROW_RATIO;
    process.env.FACET_SNAPSHOT_MIN_ROW_RATIO = "0";
    const logged: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((msg: any) => { logged.push(String(msg)); });
    try {
      expect(await writeFacetSnapshot(client, rows)).toBe(true);
      expect(written).toHaveLength(1);
      // An override that leaves no trace is how a guard stops meaning anything: the run says so, with the numbers.
      const said = logged.join(" ");
      expect(said).toContain("OVERRIDDEN");
      expect(said).toContain("ratio=0");
      expect(said).toContain("stored=356");
      expect(said).toContain("incoming=100");
    } finally {
      logSpy.mockRestore();
      if (previous === undefined) delete process.env.FACET_SNAPSHOT_MIN_ROW_RATIO;
      else process.env.FACET_SNAPSHOT_MIN_ROW_RATIO = previous;
    }
  });

  it("does not announce an override when the ratio is the default", async () => {
    const logged: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((msg: any) => { logged.push(String(msg)); });
    try {
      const { client } = fakeSupabase({ storedRowCount: 3 });
      expect(await writeFacetSnapshot(client, goodRows)).toBe(true);
      expect(logged.join(" ")).not.toContain("OVERRIDDEN");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("reports a failed write instead of claiming the row was stored", async () => {
    const { client } = fakeSupabase({ writeError: { message: "permission denied for table" } });
    expect(await writeFacetSnapshot(client, goodRows)).toBe(false);
  });
});
