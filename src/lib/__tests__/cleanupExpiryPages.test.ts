import { describe, expect, it, vi } from "vitest";
import { readExpiryCandidates, runJobCleanup } from "../../../scripts/cleanup";

/**
 * How many pages the expiry candidate read asked for (26 Dec 2026).
 *
 * The number was measured on every run and thrown away: `readExpiryCandidates` computes `pagesRead` and the run used it
 * only in a log line, so no cell anywhere could tell a read that stopped when the set did from one that stopped after a
 * single page, or from one that kept asking. A fixture cannot supply it either - the fakes in the cleanup suites serve
 * their expiry rows on one call and their purge rows on the next, on the same chain, so a runaway expiry loop is handed
 * the purge rows and looks like an ordinary second stage. So the count comes from the function that pages, and these
 * cells drive it through the run.
 *
 * Both directions are covered on purpose: a count that passes whatever the loop does is the defect, not the fix.
 */
const row = (i: number) => ({
  id: `job-${i}`, title: `Role ${i}`, company: "Acme", source: "greenhouse", source_type: "ats",
  last_seen_at: new Date(Date.now() - 90 * 864e5).toISOString(),
  posted_at: new Date(Date.now() - 90 * 864e5).toISOString(),
  expires_at: null,
});

/** A client whose expiry read serves the given pages in order, then an empty page, the way a keyset walk sees them. */
function pagedClient(pages: any[][]) {
  let served = 0;
  const chain: any = {
    select: () => chain, eq: () => chain, or: () => chain, is: () => chain, gt: () => chain, lt: () => chain,
    order: () => chain, in: () => chain, gte: () => chain,
    // Honours the requested size: a fake that answers a 500-row request with 1,000 rows hides the difference between
    // a short page and a full one, which is the whole property this file is about.
    limit: async (n: number) => ({ data: (pages[served++] ?? []).slice(0, n), error: null }),
    range: async () => ({ data: pages[served++] ?? [], error: null }),
    update: () => chain,
    delete: () => chain,
  };
  const supabase: any = {
    from: (table?: string) => {
      if (table === "job_fetch_evidence") {
        const c: any = { select: () => c, gte: () => c, in: () => c, order: () => c, range: async () => ({ data: [], error: null }) };
        return c;
      }
      if (table === "saved_jobs" || table === "applications") {
        const c: any = { select: () => c, in: () => c, is: () => c, order: () => c, range: async () => ({ data: [], error: null }) };
        return c;
      }
      if (table === "job_board_seen") {
        const c: any = { select: () => c, in: () => c, range: async () => ({ data: [], error: null }) };
        return c;
      }
      return chain;
    },
  };
  supabase.update = () => ({ in: async () => ({ error: null }) });
  return supabase;
}

describe("the expiry read reports the paging it did", () => {
  it("asks once when the first page is short, and says so", async () => {
    // A short page is the end of the set: one read, and the run knows it reached the end.
    const result = await runJobCleanup(pagedClient([[row(1), row(2)]]), { dryRun: false, skipUnseenCheck: true });
    expect(result.expiryPagesRead, "a short first page is one read, not two").toBe(1);
    expect(result.expiryReachedEnd).toBe(true);
  });

  it("asks for the second page when the first one is full, and stops on the short one", async () => {
    // 1,000 rows is a full page, so the read must ask again; the next page is short, so it must stop there. Two, not
    // one (an early stop) and not three (a loop that keeps asking).
    const full = Array.from({ length: 1000 }, (_, i) => row(i));
    const result = await runJobCleanup(pagedClient([full, [row(1001)]]), { dryRun: false, skipUnseenCheck: true });
    expect(result.expiryPagesRead, "a full page must be followed by exactly one more read").toBe(2);
    expect(result.expiryReachedEnd).toBe(true);
  });

});

describe("readExpiryCandidates itself", () => {
  it("counts one page for a short set and two for a full page then a short one", async () => {
    const mk = (pages: any[][]) => {
      let i = 0;
      return () => {
        const q: any = {
          or: () => q, is: () => q, gt: () => q,
          limit: async (n: number) => ({ data: (pages[i++] ?? []).slice(0, n), error: null }),
        };
        return q;
      };
    };
    const short = await readExpiryCandidates(mk([[]]), { maxRows: 10_000 });
    expect(short.pagesRead).toBe(1);
    const two = await readExpiryCandidates(mk([Array.from({ length: 1000 }, (_, i) => row(i)), [row(9)] ]), { maxRows: 10_000 });
    expect(two.pagesRead).toBe(2);
    expect(two.reachedEnd).toBe(true);
  });
});
