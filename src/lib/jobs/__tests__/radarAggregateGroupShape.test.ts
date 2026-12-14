import { describe, expect, it } from "vitest";

import { buildRadarPayload } from "@/lib/jobs/radarAggregate";

/**
 * The grouped read path, fed the shape the database actually returns.
 *
 * `radar_location_groups()` returns a jsonb array whose elements carry `total_count` and
 * `verified_count`. The builder used to read `total` and `verified`, summed zeros, and the refresh
 * refused to write the row - so on 12 Dec 2026 the site served a payload from 14:37Z while ingest had
 * finished at 21:17Z, and every refresh fire failed for fourteen seconds with nothing in the log
 * saying why.
 *
 * The existing tests passed a hand-written fake that already used `total`, which is exactly why a
 * green suite sat on top of a broken path. The first two rows below are verbatim from the function's
 * output (queried 2026-12-12T21:30Z, ingest run finished 21:17:56Z); the third is the same shape with a
 * trusted city so the city bucket has something to count.
 */

const REAL_GROUPED_ROWS = [
  {
    location: "Your Remote New Zealand or Australia Home Office",
    total_count: 1,
    country_code: null,
    remote_scope: "remote",
    verified_count: 1,
    remote_eligibility: "unknown",
  },
  {
    location: "Colorado - Remote; Massachusetts - Remote ; Michigan - Remote; United States - Remote",
    total_count: 1,
    country_code: "US",
    remote_scope: "remote",
    verified_count: 1,
    remote_eligibility: "country_restricted",
  },
  {
    location: "San Francisco, CA",
    total_count: 7,
    country_code: "US",
    remote_scope: "onsite",
    verified_count: 5,
    remote_eligibility: null,
  },
];

function makeClient(groups: any[]) {
  const logs: string[] = [];
  const client = {
    // A chainable stub: the ingest_runs read now filters status before it orders, and a stub that modelled only
    // select/order/limit would fail on the new call instead of answering what the real client answers.
    from: (table: string) => {
      const row =
        table === "ingest_runs"
          ? { data: { finished_at: "2026-12-12T21:17:56.081+00:00", total_active: 9, total_verified: 7 }, error: null }
          : { data: null, error: null };
      const q: any = {
        select: () => q,
        in: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: async () => row,
      };
      return q;
    },
    rpc: async () => ({ data: groups, error: null }),
  };
  const originalLog = console.log;
  console.log = (...args: any[]) => {
    logs.push(args.join(" "));
    originalLog(...args);
  };
  return { client, logs, restore: () => (console.log = originalLog) };
}

describe("radar aggregate over the grouped read", () => {
  it("turns the function's own rows into a non-zero aggregate", async () => {
    const { client, logs, restore } = makeClient(REAL_GROUPED_ROWS);
    try {
      const payload = await buildRadarPayload(client);

      expect(logs.some((l) => l.includes("read path=groups"))).toBe(true);
      // Nine jobs across the three rows: the sum is the counts, not a count of groups.
      expect(payload.header.totalActive).toBe(9);
      expect(payload.header.totalVerified).toBe(7);
      expect(payload.cities.length).toBeGreaterThan(0);
      expect(payload.cities.find((c: any) => c.name === "San Francisco")?.totalCount).toBe(7);
    } finally {
      restore();
    }
  });

  it("says so in the log when the grouped rows carry no usable counts", async () => {
    const { client, logs, restore } = makeClient([{ location: "Nowhere", country_code: null }]);
    try {
      const payload = await buildRadarPayload(client);

      expect(logs.some((l) => l.includes("grouped unit missing counts, keys=location,country_code"))).toBe(true);
      expect(payload.header.totalActive).toBe(0);
    } finally {
      restore();
    }
  });
});
