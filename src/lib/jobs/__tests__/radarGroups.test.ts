import { describe, expect, it, vi } from "vitest";

import { buildRadarPayloadFromGroups, fetchRadarGroups, type RadarGroup } from "@/lib/jobs/radarAggregate";

function group(over: Partial<RadarGroup>): RadarGroup {
  return {
    country_code: "IN",
    location: "Bengaluru, India",
    remote_scope: null,
    remote_eligibility: null,
    total_count: 1,
    verified_count: 0,
    ...over,
  };
}

describe("radar groups become the payload", () => {
  it("sums totals from the same groups that feed the city and country counts", () => {
    const payload = buildRadarPayloadFromGroups([
      group({ total_count: 10, verified_count: 4 }),
      group({ total_count: 5, verified_count: 1 }),
    ], { capturedAt: new Date("2026-12-11T03:00:00Z"), dataAsOf: "2026-12-11T02:00:00Z" });

    const cityTotal = payload.cities.reduce((a: number, c: any) => a + c.totalCount, 0);
    const cityVerified = payload.cities.reduce((a: number, c: any) => a + c.verifiedCount, 0);
    expect(payload.header.totalActive).toBe(15);
    expect(payload.header.totalVerified).toBe(5);
    expect(cityTotal).toBe(15);
    expect(cityVerified).toBe(5);
    expect(payload.header.dataAsOf).toBe("2026-12-11T02:00:00Z");
    expect(payload.header.capturedAt).toBe("2026-12-11T03:00:00.000Z");
  });

  it("keeps topCompanies empty rather than inventing employer names", () => {
    const payload = buildRadarPayloadFromGroups([group({ total_count: 3 })]);
    for (const city of payload.cities) expect(city.topCompanies).toEqual([]);
    expect(payload.worldwideRemote.topCompanies).toEqual([]);
  });

  it("counts worldwide-remote and unlocated rows separately from cities", () => {
    const payload = buildRadarPayloadFromGroups([
      group({ location: "Remote", country_code: null, remote_scope: "remote", remote_eligibility: "worldwide", total_count: 7, verified_count: 2 }),
      group({ location: null, country_code: null, remote_scope: null, remote_eligibility: null, total_count: 3, verified_count: 0 }),
    ]);
    expect(payload.worldwideRemote.totalCount).toBe(7);
    expect(payload.worldwideRemote.verifiedCount).toBe(2);
    expect(payload.header.totalActive).toBe(10);
  });

  it("ignores zero-count groups so the header cannot include rows the body drops", () => {
    const payload = buildRadarPayloadFromGroups([group({ total_count: 0 }), group({ total_count: 2 })]);
    expect(payload.header.totalActive).toBe(2);
  });
});

describe("the grouped read", () => {
  it("throws rather than returning a partial aggregate when the RPC fails", async () => {
    const client = { rpc: async () => ({ data: null, error: { message: "canceling statement due to statement timeout" } }) };
    await expect(fetchRadarGroups(client)).rejects.toThrow(/radar location groups/);
  });

  it("throws when the RPC returns something that is not an array", async () => {
    const client = { rpc: async () => ({ data: { oops: true }, error: null }) };
    await expect(fetchRadarGroups(client)).rejects.toThrow(/expected a jsonb array/);
  });

  it("calls the one grouped function", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    expect(await fetchRadarGroups({ rpc })).toEqual([]);
    expect(rpc).toHaveBeenCalledWith("radar_location_groups");
  });
});
