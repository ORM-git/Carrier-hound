import { describe, it, expect, vi } from "vitest";
import { buildRadarPayload } from "@/lib/jobs/radarAggregate";

/**
 * The radar refresh reads every active job in pages. These tests pin the two properties that keep it
 * from dying on a growing corpus: a page that hits the statement timeout is retried at half the size
 * from the same offset, and the loop ends on a short page rather than on an expected total.
 */

interface RangeCall {
  from: number;
  size: number;
}

function makeRow(id: number) {
  return {
    id: `job-${id}`,
    company: `Company ${id}`,
    title: `Engineer ${id}`,
    location: "San Francisco, CA",
    country_code: "US",
    remote_scope: null,
    remote_eligibility: null,
    verified: true,
  };
}

function makeClient(handler: (call: RangeCall, index: number) => { data?: any[]; error?: any }) {
  const calls: RangeCall[] = [];
  let index = 0;
  const client = {
    from(table: string) {
      if (table === "ingest_runs") {
        const chain: any = {
          select: () => chain,
          order: () => chain,
          limit: () => chain,
          maybeSingle: async () => ({ data: { finished_at: "2026-12-10T00:00:00.000Z", total_active: 1, total_verified: 1 } }),
        };
        return chain;
      }
      const chain: any = {
        select: () => chain,
        or: () => chain,
        eq: () => chain,
        range: (from: number, to: number) => {
          const call = { from, size: to - from + 1 };
          calls.push(call);
          const result = handler(call, index++);
          return Promise.resolve({ data: result.data ?? null, error: result.error ?? null });
        },
      };
      return chain;
    },
  };
  return { client, calls };
}

const timeoutError = { code: "57014", message: "canceling statement due to statement timeout" };

describe("radar aggregate chunk reader", () => {
  it("retries a timed-out page at half the size from the same offset", async () => {
    const { client, calls } = makeClient((call, index) => {
      if (index === 0) return { error: timeoutError }; // 1000 rows times out
      if (call.size === 500 && call.from === 0) return { data: Array.from({ length: 500 }, (_, i) => makeRow(i)) };
      if (call.size === 500 && call.from === 500) return { data: Array.from({ length: 10 }, (_, i) => makeRow(500 + i)) };
      return { data: [] };
    });

    const payload = await buildRadarPayload(client as any);

    expect(calls[0]).toEqual({ from: 0, size: 1000 });
    expect(calls[1]).toEqual({ from: 0, size: 500 });
    expect(payload.header.totalActive).toBe(510);
    expect(payload.cities.find((c: any) => c.id === "sf-bay")?.totalCount).toBe(510);
  });

  it("stops on a short page and counts every row it read", async () => {
    const { client, calls } = makeClient((call) => {
      if (call.from === 0) return { data: Array.from({ length: 1000 }, (_, i) => makeRow(i)) };
      if (call.from === 1000) return { data: Array.from({ length: 1000 }, (_, i) => makeRow(1000 + i)) };
      return { data: Array.from({ length: 40 }, (_, i) => makeRow(2000 + i)) };
    });

    const payload = await buildRadarPayload(client as any);

    expect(calls.map((c) => c.from)).toEqual([0, 1000, 2000]);
    expect(payload.header.totalActive).toBe(2040);
    expect(payload.header.totalVerified).toBe(2040);
    // The as-of time comes from the ingest run, not from the clock.
    expect(payload.header.dataAsOf).toBe("2026-12-10T00:00:00.000Z");
  });

  it("halves no further than the floor and then raises the error", async () => {
    const { client, calls } = makeClient(() => ({ error: timeoutError }));

    await expect(buildRadarPayload(client as any)).rejects.toThrow(/statement timeout/);
    // 1000 -> 500 -> 250 -> 125 -> 100, then it gives up at the floor.
    expect(calls.map((c) => c.size)).toEqual([1000, 500, 250, 125, 100]);
  });

  it("raises any other database error immediately", async () => {
    const { client, calls } = makeClient(() => ({ error: { code: "42501", message: "permission denied" } }));

    await expect(buildRadarPayload(client as any)).rejects.toThrow(/permission denied/);
    expect(calls).toHaveLength(1);
  });
});
