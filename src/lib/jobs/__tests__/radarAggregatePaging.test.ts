import { describe, it, expect } from "vitest";

import { buildRadarPayload, RadarAggregateIncompleteError } from "@/lib/jobs/radarAggregate";

/**
 * The Radar aggregate reads every active job. It used to page with `range(from, to)` (OFFSET), which made each page
 * more expensive than the last and blew the statement timeout on a 400k-row table, so the scheduled refresh failed
 * on both of its only two runs (#1460). These tests pin the paging shape: keyset on id, no offset, and the row
 * count comes from the rows actually read.
 */

function uuid(n: number) {
  return n.toString(16).padStart(8, "0") + "-0000-4000-8000-000000000000";
}

function jobRow(n: number) {
  return {
    id: uuid(n),
    company: "Acme",
    location: "San Francisco, CA",
    country_code: "US",
    remote_scope: null,
    remote_eligibility: null,
    verified: true,
  };
}

type Call = { page: number; after: string | null; rows: number; limit: number; columns: string };

function makeDb(rowCount: number, opts: { failOnPage?: number } = {}) {
  const rows = Array.from({ length: rowCount }, (_, i) => jobRow(i + 1));
  const calls: Call[] = [];
  let page = 0;
  const db = {
    from(table: string) {
      if (table === "ingest_runs") {
        const chain: any = {
          select: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({
            data: { finished_at: "2026-12-11T00:00:00Z", total_active: rowCount, total_verified: 0 },
            error: null,
          }),
        };
        return chain;
      }
      let after: string | null = null;
      let limit = 0;
      let columns = "";
      const result = async () => {
        page += 1;
        if (opts.failOnPage && page === opts.failOnPage) {
          return { data: null, error: { message: "canceling statement due to statement timeout" } };
        }
        const cursor = after;
        const remaining = cursor ? rows.filter((r) => r.id > cursor) : rows;
        const data = remaining.slice(0, limit);
        calls.push({ page, after, rows: data.length, limit, columns });
        return { data, error: null };
      };
      const chain: any = {
        select: (cols: string) => {
          columns = cols;
          return chain;
        },
        or: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: (n: number) => {
          limit = n;
          return chain;
        },
        gt: (_col: string, value: string) => {
          after = value;
          return chain;
        },
        range: () => {
          throw new Error("offset paging must not be used: it is what timed out the refresh");
        },
        then: (resolve: any, reject: any) => result().then(resolve, reject),
      };
      return chain;
    },
  };
  return { db, calls };
}

describe("radar aggregate paging", () => {
  it("reads every row once, keyset-paged, with no offset", async () => {
    const { db, calls } = makeDb(2500);
    const payload = await buildRadarPayload(db);

    expect(calls.map((c) => c.rows)).toEqual([1000, 1000, 500]);
    expect(calls[0].after).toBeNull();
    expect(calls[1].after).toBe(uuid(1000));
    expect(calls[2].after).toBe(uuid(2000));
    expect(calls.every((c) => c.limit === 1000)).toBe(true);
    expect(payload.header.totalActive).toBe(2500);
  });

  it("selects only the columns the aggregate reads", async () => {
    const { db, calls } = makeDb(1);
    await buildRadarPayload(db);
    expect(calls[0].columns).toBe("id, company, location, country_code, remote_scope, remote_eligibility, verified");
    expect(calls[0].columns).not.toContain("title");
  });

  it("stops on a short page instead of asking for one more", async () => {
    const { db, calls } = makeDb(999);
    const payload = await buildRadarPayload(db);
    expect(calls).toHaveLength(1);
    expect(payload.header.totalActive).toBe(999);
  });

  it("throws instead of publishing a partial read when a page budget runs out", async () => {
    // QA's case: cap 2 against 2500 rows. This used to return a 2000-row aggregate as if it were complete.
    const { db, calls } = makeDb(2500);
    await expect(buildRadarPayload(db, { maxPages: 2 })).rejects.toBeInstanceOf(RadarAggregateIncompleteError);
    expect(calls.map((c) => c.rows)).toEqual([1000, 1000]);
  });

  it("names the page budget and the row count it stopped at", async () => {
    const { db } = makeDb(2500);
    await expect(buildRadarPayload(db, { maxPages: 2 })).rejects.toThrow(/stopped after 2 pages \(2000 rows\)/);
  });

  it("still succeeds when the budget is exactly enough", async () => {
    const { db } = makeDb(2500);
    const payload = await buildRadarPayload(db, { maxPages: 3 });
    expect(payload.header.totalActive).toBe(2500);
  });

  it("surfaces a statement timeout as an error that names the page it happened on", async () => {
    const { db } = makeDb(2500, { failOnPage: 2 });
    await expect(buildRadarPayload(db)).rejects.toThrow(/statement timeout/);
    await expect(buildRadarPayload(makeDb(2500, { failOnPage: 2 }).db)).rejects.toThrow(/after 000003e8-0000-4000-8000-000000000000/);
  });
});
