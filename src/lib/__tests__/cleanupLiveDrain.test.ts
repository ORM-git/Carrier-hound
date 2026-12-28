import { describe, expect, it } from "vitest";
import { MAX_EXPIRY_ROWS_PER_RUN, runJobCleanup } from "../../../scripts/cleanup";

/**
 * The live expiry pass used to read one page of 1,000 rows per run, so against a backlog that keeps being fed it
 * could never catch up: the corpus held 287,753 active rows past the 45-day rule on 15 Dec 2026 and a run could
 * clear 1,000 of them.
 *
 * These tests drive the real runJobCleanup against a paged fake, so the read shape - not a helper - is what is
 * asserted: the live pass must read past the first page, and it must still stop at a per-run bound rather than
 * holding the run open over the whole corpus.
 *
 * The dry run reads that same bound and reports the backlog as a COUNT. It used to drain up to 500,000 candidates to
 * describe the whole set, and on 19 Dec 2026 a deep page hit the database's two-minute statement timeout at about row
 * 189,000, failing both the expiry and purge stages. A dry run acts on none of those rows, so it has no use for them.
 */

const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/** A corpus of `total` active rows, all old enough to break the 45-day rule, served 1,000 at a time. */
function fakeCorpus(total: number) {
  const calls: Array<[number, number]> = [];
  const orders: Array<[string, boolean]> = [];
  const updated: string[][] = [];
  const countFilters: string[] = [];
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

  /**
   * A head count: PostgREST answers with a number and no rows. The dry run's backlog total comes from here, so this
   * fake has to answer it the same way - a fake that returned rows would hide the very read this change removed.
   */
  const counted = (filter: string) => {
    countFilters.push(filter);
    const node: any = {
      then: (resolve: (value: any) => any) => resolve({ count: rows.length, error: null }),
      eq: () => node,
      or: () => node,
      lt: () => node,
    };
    return node;
  };

  const readChain: any = {
    // Both range and order hang off .or(), so the chain still works with the order step missing: that way
    // removing the order fails the order assertion rather than the fake's shape.
    order: (column: string, opts?: { ascending?: boolean }) => {
      orders.push([column, opts?.ascending !== false]);
      return readChain;
    },
    or: () => readChain,
    is: () => readChain,
    // The dated phase asks for `last_seen_at is not null`. The fake has to model that method or it fails on the
    // chain shape rather than on the read.
    not: () => readChain,
    gt: () => readChain,
    range: async (from: number, to: number) => page(from, to),
    // The read continues from a keyset cursor, so successive limit() calls have to move through the corpus: a fake
    // that always returns the first 1,000 rows would never end the set.
    limit: async () => {
      const from = served;
      const slice = rows.slice(from, from + 1000);
      served += slice.length;
      calls.push([from, from + slice.length - 1]);
      return { data: slice, error: null };
    },
  };

  const supabase: any = {
    from: () => ({
      select: (_columns: string, options?: { count?: string; head?: boolean }) => {
        if (options?.head) {
          return {
            eq: () => ({ or: (filter: string) => counted(filter) }),
            or: (filter: string) => counted(filter),
          };
        }
        return {
          eq: () => ({ or: () => readChain }),
          or: () => ({
            lt: () => ({
              order: () => ({
                range: async () => ({ data: [], error: null }),
                limit: async () => ({ data: [], error: null }),
              }),
            }),
          }),
        };
      },
      // The write carries its bucket's guard and asks for the ids it wrote, so the fake has to answer a chain that
      // ends in .select('id') - not a promise that resolves straight off .in().
      update: () => ({
        in: (_column: string, ids: string[]) => {
          const node: any = {
            lt: () => node,
            lte: () => node,
            gte: () => node,
            eq: () => node,
            select: async () => {
              updated.push(ids);
              return { data: ids.map((id) => ({ id })), error: null };
            },
          };
          return node;
        },
      }),
      delete: () => ({ in: async () => ({ error: null }) }),
    }),
  };
  return { supabase, calls, updated, rows, orders, countFilters };
}

describe("the live expiry pass", () => {
  it("reads past the first page instead of stopping at 1,000 rows", async () => {
    const { supabase, calls, updated, orders } = fakeCorpus(2_500);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(2_500);
    // Four reads, not three: the null phase is asked first and comes back empty (this corpus is all dated), and only
    // a dated page may end the set. That handover read is the one extra request the phase protocol costs per run.
    expect(calls.map(([from]) => from)).toEqual([0, 1000, 2000, 2500]);
    // The same fact from the read's own count rather than the fake's call log (26 Dec 2026): three pages, and the
    // third came back short, so the run stopped because the set ended rather than because the bound did.
    expect(result.expiryPagesRead, "three dated pages for 2,500 rows, plus the empty null-phase read").toBe(4);
    expect(result.expiryReachedEnd).toBe(true);
    const written = updated.flat();
    expect(written).toHaveLength(2_500);
    expect(new Set(written).size).toBe(2_500);
    // Paging with .range over an unordered result is not paging: every page read has to name its order, and the
    // expiry select is rebuilt per page, so this is more than the single purge read at the end.
    expect(orders.length).toBeGreaterThan(1);
    // (last_seen_at, id) is the total order the keyset cursor continues in, and the one a bounded read reaches the
    // stale rows in: a preserved row costs its slot once.
    for (const order of orders) expect(["last_seen_at", "id"]).toContain(order[0]);
    expect(orders.slice(0, 2).map((o) => o[0])).toEqual(["last_seen_at", "id"]);
  });

  it("stops at the per-run bound rather than draining the whole corpus in one run", async () => {
    const { supabase, calls, updated } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(MAX_EXPIRY_ROWS_PER_RUN);
    // Ten reads, no handover read: the run stops when it has read its bound, and a stop at the bound is not a short
    // page, so the phase never switches. Only a short page costs the extra request.
    expect(calls).toHaveLength(MAX_EXPIRY_ROWS_PER_RUN / 1000);
    expect(updated.flat()).toHaveLength(MAX_EXPIRY_ROWS_PER_RUN);
  });

  it("carries the bound it reached, so a live run that hits its budget is visible too", async () => {
    const { supabase } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: false, skipUnseenCheck: true });

    expect(result.markedExpired).toBe(MAX_EXPIRY_ROWS_PER_RUN);
    expect(result.truncated).toBe(true);
    expect(result.truncationBound).toBe(MAX_EXPIRY_ROWS_PER_RUN);
  });
});

describe("the dry run", () => {
  it("reads one run's worth of candidates, not the whole corpus", async () => {
    const { supabase, calls } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true });

    // Ten pages: the same bound, and therefore the same rows, as a live run.
    // Ten reads, no handover read: the run stops when it has read its bound, and a stop at the bound is not a short
    // page, so the phase never switches. Only a short page costs the extra request.
    expect(calls).toHaveLength(MAX_EXPIRY_ROWS_PER_RUN / 1000);
    expect(result.dryRunFirstPass?.candidates).toBe(MAX_EXPIRY_ROWS_PER_RUN);
    expect(result.dryRunFirstPass?.expireIds).toHaveLength(MAX_EXPIRY_ROWS_PER_RUN);
    expect(result.markedExpired).toBe(MAX_EXPIRY_ROWS_PER_RUN);
  });

  it("counts the backlog instead of reading it, and says what the number is", async () => {
    const { supabase, countFilters, updated } = fakeCorpus(25_000);
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true });

    // The backlog is one count over the same predicate the read used - not 15 more pages of rows nobody acts on.
    expect(result.backlogCandidates).toBe(25_000);
    // Two counts in a dry run: the expiry backlog and the purge backlog. Neither reads a row.
    expect(countFilters).toHaveLength(2);
    expect(countFilters[0]).toContain("posted_at.lt.");
    expect(countFilters[1]).toContain("is_active.eq.false");
    // A dry run writes nothing, and it no longer reports a truncation: stopping at one run's bound is what it is for.
    expect(updated).toHaveLength(0);
    expect(result.truncated).toBeUndefined();
  });

  it("counts the purge backlog instead of paging it", async () => {
    const { supabase, countFilters } = fakeCorpus(1_000);
    const result = await runJobCleanup(supabase, { dryRun: true, skipUnseenCheck: true });

    // One count for the expiry set, one for the purge set, and no purge read at all.
    expect(countFilters).toHaveLength(2);
    expect(countFilters[1]).toContain("is_active.eq.false");
    expect(result.purgeBacklogCandidates).toBe(1_000);
  });

  it("is a failure when the backlog cannot be counted, rather than printing a number it does not have", async () => {
    const { supabase } = fakeCorpus(1_000);
    const broken: any = {
      ...supabase,
      from: () => {
        const table = supabase.from();
        return {
          ...table,
          select: (columns: string, options?: { count?: string; head?: boolean }) => {
            if (options?.head) {
              const failing: any = {
                then: (resolve: (value: any) => any) =>
                  resolve({ count: null, error: { message: "canceling statement due to statement timeout" } }),
                eq: () => failing,
                or: () => failing,
                lt: () => failing,
              };
              return { eq: () => ({ or: () => failing }), or: () => failing };
            }
            return table.select(columns, options);
          },
        };
      },
    };

    const result = await runJobCleanup(broken, { dryRun: true, skipUnseenCheck: true });
    expect(result.failures.map((f) => f.stage)).toContain("count-backlog");
    expect(result.backlogCandidates).toBeNull();
  });

  // Row 330: the shape the failure actually takes. A count that comes back as JSON null with no error is the likeliest
  // shape of a broken count, and it is the one a finite check cannot catch - Number(null) is 0, which is finite - so the
  // guard would have printed the confident zero it exists to remove. Null routes to a failure here, and the run summary
  // carries no number at all rather than a zero.
  it("treats a null count with no error as a failure, not as zero (row 330)", async () => {
    const { supabase } = fakeCorpus(1_000);
    const nullCount: any = {
      ...supabase,
      from: () => {
        const table = supabase.from();
        return {
          ...table,
          select: (columns: string, options?: { count?: string; head?: boolean }) => {
            if (options?.head) {
              const absent: any = {
                then: (resolve: (value: any) => any) => resolve({ count: null, error: null }),
                eq: () => absent,
                or: () => absent,
                lt: () => absent,
              };
              return { eq: () => ({ or: () => absent }), or: () => absent };
            }
            return table.select(columns, options);
          },
        };
      },
    };

    const result = await runJobCleanup(nullCount, { dryRun: true, skipUnseenCheck: true });
    expect(result.failures.map((f) => f.stage)).toContain("count-backlog");
    expect(result.backlogCandidates).toBeNull();
  });
});
