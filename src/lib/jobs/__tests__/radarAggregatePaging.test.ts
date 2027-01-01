import { describe, expect, it } from "vitest";
import { buildRadarPayload } from "@/lib/jobs/radarAggregate";

/** A fake PostgREST client that models the jobs_public corpus as an id-ordered array. */
function makeClient(total: number, opts: { timeoutOnCall?: number; timeoutOnEveryCall?: boolean; failOnCall?: number; failWith?: any } = {}) {
  const ids = Array.from({ length: total }, (_, i) => `id-${String(i).padStart(6, "0")}`);
  const corpus = ids.map((id) => ({
    id,
    company: "Verified Employer",
    title: "Engineer",
    location: "Bengaluru, India",
    country_code: "IN",
    remote_scope: "onsite",
    remote_eligibility: null,
    verified: true,
  }));
  const calls: any[] = [];
  let jobCall = 0;

  class Query {
    table: string;
    cols: any;
    selectOpts: any;
    after: string | null = null;
    limitN = 0;
    ordered: string | null = null;
    ranged: [number, number] | null = null;
    single = false;
    constructor(table: string) {
      this.table = table;
    }
    select(cols: any, selectOpts?: any) {
      this.cols = cols;
      this.selectOpts = selectOpts;
      return this;
    }
    or() { return this; }
    eq() { return this; }
    in() { return this; }
    order(col: string) { this.ordered = col; return this; }
    limit(n: number) { this.limitN = n; return this; }
    gt(_col: string, value: string) { this.after = value; return this; }
    range(from: number, to: number) { this.ranged = [from, to]; return this; }
    maybeSingle() { this.single = true; return this; }
    then(resolve: any) {
      if (this.table === "ingest_runs") {
        return resolve({ data: { finished_at: "2026-12-12T09:06:55.301+00:00" }, error: null });
      }
      jobCall += 1;
      calls.push({ call: jobCall, after: this.after, limit: this.limitN, ranged: this.ranged, ordered: this.ordered, selectOpts: this.selectOpts });
      if (opts.timeoutOnEveryCall || opts.timeoutOnCall === jobCall) {
        return resolve({ data: null, error: { code: "57014", message: "canceling statement due to statement timeout" } });
      }
      if (opts.failOnCall === jobCall) {
        return resolve({ data: null, error: opts.failWith });
      }
      const start = this.after ? corpus.findIndex((r) => r.id > this.after!) : 0;
      const rows = corpus.slice(start < 0 ? corpus.length : start, (start < 0 ? corpus.length : start) + this.limitN);
      return resolve({ data: rows, error: null });
    }
  }

  return {
    client: {
      from: (table: string) => new Query(table),
      // before the grouping migration is applied the RPC does not exist, so the paged path is used
      rpc: async () => ({ data: null, error: { code: "42883", message: "function public.radar_location_groups() does not exist" } }),
    },
    calls,
    ids,
  };
}

describe("radar aggregate paging", () => {
  it("walks the corpus by id cursor, never by offset, and never asks for a count", async () => {
    const { client, calls, ids } = makeClient(2500);
    const payload = await buildRadarPayload(client, { allowPagedRead: true });

    // no offset paging and no count anywhere in the loop
    expect(calls.every((c) => c.ranged === null)).toBe(true);
    expect(calls.every((c) => c.selectOpts === undefined)).toBe(true);
    expect(calls.every((c) => c.ordered === "id")).toBe(true);

    // three pages: 1000, 1000, 500 - the short page ends the loop
    expect(calls.map((c) => c.limit)).toEqual([1000, 1000, 1000]);
    expect(calls[0].after).toBeNull();
    expect(calls[1].after).toBe(ids[999]);
    expect(calls[2].after).toBe(ids[1999]);

    // the header reports the rows actually read, deduped
    expect(payload.header.totalActive).toBe(2500);
    expect(payload.header.dataAsOf).toBe("2026-12-12T09:06:55.301+00:00");
    expect(payload.cities.length).toBeGreaterThan(0);
  });

  it("halves the page and retries from the same cursor after a statement timeout", async () => {
    const { client, calls } = makeClient(1200, { timeoutOnCall: 1 });
    const payload = await buildRadarPayload(client, { allowPagedRead: true });

    expect(calls[0].limit).toBe(1000);
    expect(calls[1].limit).toBe(500);
    expect(calls[1].after).toBeNull();
    expect(payload.header.totalActive).toBe(1200);
  });

  it("halves no further than the 100-row floor, then raises the timeout", async () => {
    // The floor is the end of the retry ladder: below it there is nothing left to give, so the refresh must
    // fail loudly rather than page the corpus in 100-row reads until the run is killed.
    const { client, calls } = makeClient(0, { timeoutOnEveryCall: true });
    await expect(buildRadarPayload(client, { allowPagedRead: true })).rejects.toThrow(/statement timeout/);
    expect(calls.map((c) => c.limit)).toEqual([1000, 500, 250, 125, 100]);
    // every retry stays on the same cursor, so a halved page never skips the rows it was reading
    expect(calls.every((c) => c.after === null)).toBe(true);
  });

  it("raises a non-timeout error at once instead of retrying", async () => {
    const { client, calls } = makeClient(10, { failOnCall: 1, failWith: { code: "42501", message: "permission denied for view jobs_public" } });
    await expect(buildRadarPayload(client, { allowPagedRead: true })).rejects.toThrow(/permission denied/);
    expect(calls.length).toBe(1);
  });

  it("uses the database grouping when it is deployed, with no page reads at all", async () => {
    const groups = [
      { location: "Bengaluru, India", country_code: "IN", remote_scope: "onsite", remote_eligibility: null, total: 400, verified: 380 },
      { location: "San Francisco, CA", country_code: "US", remote_scope: "onsite", remote_eligibility: null, total: 250, verified: 250 },
      { location: "Remote - Worldwide", country_code: null, remote_scope: "remote", remote_eligibility: "worldwide", total: 50, verified: 50 },
    ];
    let rpcCalls = 0;
    let pageReads = 0;
    const client = {
      from: () => {
        pageReads += 1;
        // Chainable, because the ingest_runs read filters status before it orders.
        const q: any = {
          select: () => q,
          in: () => q,
          order: () => q,
          limit: () => q,
          maybeSingle: async () => ({ data: { finished_at: "2026-12-12T13:20:00.000+00:00" }, error: null }),
        };
        return q;
      },
      rpc: async () => { rpcCalls += 1; return { data: groups, error: null }; },
    } as any;

    const payload = await buildRadarPayload(client, { allowPagedRead: true });
    expect(rpcCalls).toBe(1);
    // only the ingest_runs read, never a jobs page
    expect(pageReads).toBe(1);
    expect(payload.header.totalActive).toBe(700);
    expect(payload.header.totalVerified).toBe(680);
    expect(payload.header.dataAsOf).toBe("2026-12-12T13:20:00.000+00:00");
    const sf = payload.cities.find((c: any) => c.id === "sf-bay");
    expect(sf.totalCount).toBe(250);
    expect(payload.worldwideRemote.totalCount).toBe(50);
  });
});
