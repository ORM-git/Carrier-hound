import { afterEach, describe, expect, it } from "vitest";

// 12 Dec: the newest-first reads in getLiveJobs ordered by posted_at alone. Two rows that share a posting time
// then come back in whatever order the database happens to produce, and a page boundary between them can serve
// one twice or skip the other - the "list repeats" report. The list order in this route is
// (posted_at DESC NULLS LAST, id DESC); the id half is what makes it a total order.
//
// This asserts the mechanism rather than the outcome: the order clauses each paged read asks for. A behavioural
// test needs a fake that shuffles equal timestamps the way a real table may, and that is worth having too - but
// this one fails the moment the tiebreak is dropped, which is the property that matters here.

type Order = { col: string; asc: boolean };

function recorder(rows: any[] = []) {
  const calls: Array<{ orders: Order[]; range: number[] | null }> = [];
  const client: any = {
    from() {
      const orders: Order[] = [];
      let range: number[] | null = null;
      const b: any = {
        select() { return b; }, eq() { return b; }, neq() { return b; }, in() { return b; },
        or() { return b; }, is() { return b; }, lt() { return b; }, gt() { return b; },
        not() { return b; }, gte() { return b; }, lte() { return b; }, ilike() { return b; },
        limit() { return b; },
        order(col: string, opts?: { ascending?: boolean }) { orders.push({ col, asc: opts?.ascending !== false }); return b; },
        range(from: number, to: number) { range = [from, to]; return b; },
        then(res: any, rej: any) {
          calls.push({ orders: [...orders], range });
          return Promise.resolve({ data: rows, error: null, count: rows.length }).then(res, rej);
        },
      };
      return b;
    },
    rpc: async () => ({ data: [], error: null }),
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "no session" } }),
      getSession: async () => ({ data: { session: null }, error: null }),
    },
  };
  return { client, calls };
}

const pagedReads = (calls: Array<{ orders: Order[]; range: number[] | null }>) =>
  calls.filter((c) => c.range !== null);

const hasIdTiebreak = (c: { orders: Order[] }) =>
  c.orders.some((o) => o.col === "id" && o.asc === false);

afterEach(() => { delete (globalThis as any).__mockSupabaseClient; });

describe("newest-first reads have a total order", () => {
  it("guest, no preferences: every paged read ends with id DESC", async () => {
    const { client, calls } = recorder([{ id: "a", posted_at: null, title: "x", is_active: true, status: "active" }]);
    (globalThis as any).__mockSupabaseClient = client;
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({ sortBy: "newest", page: 2, pageSize: 25 } as any);

    const reads = pagedReads(calls);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(hasIdTiebreak(read), JSON.stringify(read.orders)).toBe(true);
  });

  it("signed in, newest sort: every paged read ends with id DESC", async () => {
    const { client, calls } = recorder([]);
    (globalThis as any).__mockSupabaseClient = client;
    const { getLiveJobs } = await import("@/lib/jobs/service");
    await getLiveJobs({
      sortBy: "newest", page: 1, pageSize: 25,
      preferences: { roles: ["Backend Engineer"], locations: ["India"] } as any,
    } as any);

    const reads = pagedReads(calls);
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(hasIdTiebreak(read), JSON.stringify(read.orders)).toBe(true);
  });
});
