import { describe, expect, it } from "vitest";
import { DRAIN_MAX_ROWS, MAX_EXPIRY_ROWS_PER_RUN, drainPages, runJobCleanup } from "../../../scripts/cleanup";

/**
 * The live expiry pass used to read one page of 1,000 rows per run, so against a backlog that keeps being fed it
 * could never catch up: the corpus held 287,753 active rows past the 45-day rule on 15 Dec 2026 and a run could
 * clear 1,000 of them. The dry run was fixed to page so its report tells the truth; the live pass kept the cap.
 *
 * These tests drive the real runJobCleanup against a paged fake, so the read shape - not a helper - is what is
 * asserted: the live pass must read past the first page, and it must still stop at a per-run bound rather than
 * holding the run open over the whole corpus.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** A corpus of `total` active rows, all old enough to break the 45-day rule, served 1,000 at a time. */
function fakeCorpus(total: number) {
  const calls: Array<[number, number]> = [];
  const orders: Array<[string, boolean]> = [];
  const updated: string[][] = [];
  const rows = Array.from({ length: total }, (_, i) => ({
    id: `job-${i}`,
    title: `Role ${i}`,
    company: "Acme",
    source: "greenhouse",
    source_type: "ats",
    last_seen_at: daysAgo(90),
    posted_at: daysAgo(90),
    expires_at: null,
  }));

  let served = 0;
  const page = (from: number, to: number) => {
    calls.push([from, to]);
    return { data: rows.slice(from, to + 1), error: null };
  };

  const supabase: any = {
    from: () => ({
      select: () => ({
        eq: () => ({
          // Both range and order hang off .or(), so the chain still works with the order step missing: that way
          // removing the order fails the order assertion rather than the fake's shape.
          or: () => {
            // The expiry read orders by (posted_at, id) and then continues from a cursor, so the chain carries
            // order twice plus is/gt, and the page comes off .limit.
            const chain: any = {
              order: (column: string, opts?: { ascending?: boolean }) => {
                orders.push([column, opts?.ascending !== false]);
                return chain;
              },
              or: () => chain,
              is: () => chain,
              gt: () => chain,
              range: async (from: number, to: number) => page(from, to),
              // The read continues from a keyset cursor, so successive limit() calls have to move through the
              // corpus: a fake that always returns the first 1,000 rows would never end the set.
              limit: async () => {
                const from = served;
                const slice = rows.slice(from, from + 1000);
                served += slice.length;
                calls.push([from, from + slice.length - 1]);
                return { data: slice, error: null };
              },
            };
            return chain;
          },
        }),
        or: () => ({
          lt: () => ({
            order: (column: string, opts?: { ascending?: boolean }) => {
              orders.push([column, opts?.ascending !== false]);
              return {
                range: async () => ({ data: [], error: null }),
                limit: async () => ({ data: [], error: null }),
              };
            },
            range: async () => ({ data: [], error: null }),
            limit: async () => ({ data: [], error: null }),
          }),
        }),
      }),
      update: () => ({
        in: async (_column: string, ids: string[]) => {
          updated.push(ids);
          return { error: null };
        },
      }),
      delete: () => ({ in: async () => ({ error: null }) }),
    }),
  };
  return { supabase, calls, updated, rows, orders };
}

describe("the live expiry pass", () => {
  it("reads past the first page instead of stopping at 1,000 rows", async () => {
    const { supabase, calls, updated, orders } = fakeCorpus(2_500);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(2_500);
    expect(calls.map(([from]) => from)).toEqual([0, 1000, 2000]);
    const written = updated.flat();
    expect(written).toHaveLength(2_500);
    expect(new Set(written).size).toBe(2_500);
    // Paging with .range over an unordered result is not paging: every page read has to name its order, and the
    // expiry select is rebuilt per page, so this is more than the single purge read at the end.
    expect(orders.length).toBeGreaterThan(1);
    // (posted_at, id) is the total order the keyset cursor continues in: a preserved row costs its slot once.
    for (const order of orders) expect(["posted_at", "id"]).toContain(order[0]);
    expect(orders.slice(0, 2).map((o) => o[0])).toEqual(["posted_at", "id"]);
  });

  it("stops at the per-run bound rather than draining the whole corpus in one run", async () => {
    const { supabase, calls, updated } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(MAX_EXPIRY_ROWS_PER_RUN);
    expect(calls).toHaveLength(MAX_EXPIRY_ROWS_PER_RUN / 1000);
    expect(updated.flat()).toHaveLength(MAX_EXPIRY_ROWS_PER_RUN);
  });

  it("leaves the dry run reporting the whole backlog, because that number is a decision aid", async () => {
    const { supabase, updated } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(25_000);
    expect(result.truncated).toBeUndefined();
    expect(updated).toHaveLength(0);
  });

  it("says so when the dry run stops at its bound, instead of reporting a capped number as complete", async () => {
    // The reviewer's defect: the dry run reads through drainPages, which stops at a row bound. A backlog above it
    // would have been reported as a complete count - the same silent truncation the paging was written to end.
    const { supabase } = fakeCorpus(2_500);
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true, drainMaxRows: 2_000 });

    expect(result.markedExpired).toBe(2_000);
    expect(result.truncated).toBe(true);
    expect(result.truncationBound).toBe(2_000);
  });

  it("carries the bound it reached, so a live run that hits its budget is visible too", async () => {
    const { supabase } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(MAX_EXPIRY_ROWS_PER_RUN);
    expect(result.truncated).toBe(true);
    expect(result.truncationBound).toBe(MAX_EXPIRY_ROWS_PER_RUN);
  });

  it("defaults the dry-run bound above every backlog measured so far", () => {
    // 287,753 active rows past the 45-day rule on 15 Dec 2026. The default has to sit above that or the dry run
    // would truncate on today's corpus and only the flag would save it.
    expect(DRAIN_MAX_ROWS).toBeGreaterThan(287_753);
  });
});

describe("drainPages", () => {
  const corpus = (total: number) => async (from: number) => ({
    data: Array.from({ length: Math.max(0, Math.min(1000, total - from)) }, (_, i) => ({ id: from + i })),
    error: null,
  });

  it("reports truncation when the bound stops it, and not when the set simply ends", async () => {
    const cut = await drainPages<any>(corpus(5_000), 1000, 2_000);
    expect(cut.rows).toHaveLength(2_000);
    expect(cut.truncated).toBe(true);

    const whole = await drainPages<any>(corpus(5_000), 1000, 50_000);
    expect(whole.rows).toHaveLength(5_000);
    expect(whole.truncated).toBe(false);
  });
});
