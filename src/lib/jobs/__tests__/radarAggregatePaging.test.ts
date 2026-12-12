import { describe, expect, it } from "vitest";
import { buildRadarPayload } from "@/lib/jobs/radarAggregate";

/** A fake PostgREST client that models the jobs_public corpus as an id-ordered array. */
function makeClient(total: number, opts: { timeoutOnCall?: number; failOnCall?: number; failWith?: any } = {}) {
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
      if (opts.timeoutOnCall === jobCall) {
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
    client: { from: (table: string) => new Query(table) },
    calls,
    ids,
  };
}

describe("radar aggregate paging", () => {
  it("walks the corpus by id cursor, never by offset, and never asks for a count", async () => {
    const { client, calls, ids } = makeClient(2500);
    const payload = await buildRadarPayload(client);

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
    const payload = await buildRadarPayload(client);

    expect(calls[0].limit).toBe(1000);
    expect(calls[1].limit).toBe(500);
    expect(calls[1].after).toBeNull();
    expect(payload.header.totalActive).toBe(1200);
  });

  it("raises a non-timeout error at once instead of retrying", async () => {
    const { client, calls } = makeClient(10, { failOnCall: 1, failWith: { code: "42501", message: "permission denied for view jobs_public" } });
    await expect(buildRadarPayload(client)).rejects.toThrow(/permission denied/);
    expect(calls.length).toBe(1);
  });
});
