import { describe, expect, it } from "vitest";

import { buildRadarPayload } from "@/lib/jobs/radarAggregate";

/**
 * `header.dataAsOf` must be the finish of the newest COMPLETED ingest, and the query that picks it has to
 * order by the column that means "newest completed". Rows are written when a shard finishes
 * (scripts/ingest.ts:1617), so `started_at` and `finished_at` diverge whenever a long run starts before a
 * short one and ends after it: ordering by `started_at` then records the older instant, and the site
 * claims to be fresher than the data it is serving.
 */

const T = Date.parse("2026-12-12T10:00:00Z");
const iso = (mins: number) => new Date(T + mins * 60_000).toISOString();

type Run = { started_at: string; finished_at: string | null; total_active: number; total_verified: number };

/** A fake PostgREST client that models ingest_runs as rows and honours the order column and null placement. */
function makeClient(runs: Run[]) {
  const orderCalls: Array<{ col: string; opts: any }> = [];
  class Query {
    table: string;
    col: string | null = null;
    opts: any = undefined;
    limitN = 0;
    constructor(table: string) {
      this.table = table;
    }
    select() { return this; }
    or() { return this; }
    eq() { return this; }
    in() { return this; }
    gt() { return this; }
    range() { return this; }
    order(col: string, opts?: any) {
      orderCalls.push({ col, opts });
      this.col = col;
      this.opts = opts;
      return this;
    }
    limit(n: number) { this.limitN = n; return this; }
    maybeSingle() { return this; }
    then(resolve: any) {
      if (this.table !== "ingest_runs") return resolve({ data: [], error: null });
      const col = this.col ?? "started_at";
      // Postgres sorts NULLs first on a DESC order unless the query says otherwise, and the direction
      // comes from `ascending`. Both are honoured here: a fake that ignores the direction would keep
      // passing if production asked for the oldest row instead of the newest.
      const nullsFirst = this.opts?.nullsFirst ?? true;
      const descending = this.opts?.ascending !== true;
      const sorted = [...runs].sort((a: any, b: any) => {
        const av = a[col];
        const bv = b[col];
        if (av === null && bv === null) return 0;
        if (av === null) return nullsFirst ? -1 : 1;
        if (bv === null) return nullsFirst ? 1 : -1;
        const cmp = String(av).localeCompare(String(bv));
        return descending ? -cmp : cmp;
      });
      return resolve({ data: sorted[0] ?? null, error: null });
    }
  }
  return {
    client: {
      from: (table: string) => new Query(table),
      rpc: async () => ({ data: null, error: { code: "42883", message: "function does not exist" } }),
    },
    orderCalls,
  };
}

const row = (startMin: number, finishMin: number | null): Run => ({
  started_at: iso(startMin),
  finished_at: finishMin === null ? null : iso(finishMin),
  total_active: 1,
  total_verified: 1,
});

describe("radar payload dataAsOf", () => {
  it("records the newest finish, not the newest start", async () => {
    // The long run starts first and finishes last; the short one starts later and finishes sooner.
    const long = row(0, 20);
    const short = row(5, 10);
    const { client, orderCalls } = makeClient([long, short]);

    const payload = await buildRadarPayload(client);

    expect(orderCalls.some((c) => c.col === "finished_at")).toBe(true);
    expect(payload.header.dataAsOf).toBe(iso(20));
  });

  it("does not let a row with no finish become the newest completed ingest", async () => {
    const finished = row(0, 20);
    const inFlight = row(30, null); // the newest start, and it has not completed
    const { client } = makeClient([finished, inFlight]);

    const payload = await buildRadarPayload(client);

    expect(payload.header.dataAsOf).toBe(iso(20));
  });

  /**
   * No evidence means no timestamp. Three paths reach the same answer, and each used to answer with the wall clock
   * instead - the freshest possible claim made from nothing, shown to whoever read the payload. `computedAt` stays
   * populated on all three: the build time is always known, even when the data time is not.
   */
  it("reports null, not the wall clock, when the table is empty", async () => {
    const { client } = makeClient([]);

    const payload = await buildRadarPayload(client);

    expect(payload.header.dataAsOf).toBeNull();
    expect(typeof payload.header.computedAt).toBe("string");
  });

  it("reports null when every row is still in flight", async () => {
    const { client } = makeClient([row(0, null), row(10, null)]);

    const payload = await buildRadarPayload(client);

    expect(payload.header.dataAsOf).toBeNull();
  });

  it("reports null when the ingest_runs read fails", async () => {
    // The reachable path QA traced: the route falls back to the anon key when the service key is missing, and
    // anon has no SELECT on ingest_runs, so the read errors and the payload used to claim to be current.
    class FailingQuery {
      table: string;
      constructor(table: string) { this.table = table; }
      select() { return this; }
      or() { return this; }
      eq() { return this; }
      in() { return this; }
      gt() { return this; }
      range() { return this; }
      order() { return this; }
      limit() { return this; }
      maybeSingle() { return this; }
      then(resolve: any) {
        // Only ingest_runs is denied. The corpus read still works, which is the state an anon-key deployment is in.
        if (this.table === "ingest_runs") {
          return Promise.resolve(
            resolve({ data: null, error: { code: "42501", message: "permission denied for table ingest_runs" } })
          );
        }
        return Promise.resolve(resolve({ data: [], error: null }));
      }
    }
    const failing = {
      from: (table: string) => new FailingQuery(table),
      rpc: async () => ({ data: null, error: { code: "42883", message: "function does not exist" } }),
    };

    const payload = await buildRadarPayload(failing as any);

    expect(payload.header.dataAsOf).toBeNull();
  });
});
