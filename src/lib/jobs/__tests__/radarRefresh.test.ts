import { describe, expect, it, vi } from "vitest";

import { fetchRadarGroupsViaManagementApi, projectRefFromUrl, runRadarRefresh } from "@/lib/jobs/radarRefresh";

const groups = [
  { country_code: "IN", location: "Bengaluru, India", remote_scope: null, remote_eligibility: null, total_count: 4, verified_count: 3 },
];

describe("the rebuild never writes what it could not read", () => {
  it("a 401 from the Management API fails the rebuild and leaves the previous row alone", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: any) => new Response(JSON.stringify({ message: "Invalid access token" }), { status: 401 }));
    const write = vi.fn(async (_payload: any, _capturedAt: Date) => true);

    const result = await runRadarRefresh({
      readGroups: () => fetchRadarGroupsViaManagementApi({ token: "sbp_dead", projectRef: "proj", fetchImpl: fetchImpl as any }),
      write,
    });

    expect(result.ok).toBe(false);
    expect(result.wrote).toBe(false);
    expect(result.reason).toMatch(/401/);
    expect(result.reason).toMatch(/Invalid access token/);
    expect(write).not.toHaveBeenCalled();
  });

  it("an empty grouped read fails the rebuild and writes nothing", async () => {
    const write = vi.fn(async (_payload: any, _capturedAt: Date) => true);
    const result = await runRadarRefresh({ readGroups: async () => [], write });
    expect(result.ok).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("a refused write is reported as a failure", async () => {
    const result = await runRadarRefresh({ readGroups: async () => groups as any, write: async () => false });
    expect(result.ok).toBe(false);
    expect(result.wrote).toBe(false);
    expect(result.reason).toMatch(/refused/);
  });

  it("a successful read writes once with the read time taken before the read", async () => {
    const write = vi.fn(async (_payload: any, _capturedAt: Date) => true);
    let clockReads = 0;
    const now = () => new Date(Date.UTC(2026, 11, 11, 3, 39, 26 + clockReads++));
    const result = await runRadarRefresh({
      readGroups: async () => {
        // the read is slow; captured_at must not drift forward with it
        clockReads += 30;
        return groups as any;
      },
      write,
      now,
    });
    expect(result.ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    const capturedAt = write.mock.calls[0][1];
    expect(capturedAt.toISOString()).toBe("2026-12-11T03:39:26.000Z");
    expect(result.totalActive).toBe(4);
  });
});

describe("the Management API read", () => {
  it("unwraps the jsonb column", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: any) => new Response(JSON.stringify([{ groups }]), { status: 201 }));
    const out = await fetchRadarGroupsViaManagementApi({ token: "t", projectRef: "p", fetchImpl: fetchImpl as any });
    expect(out).toEqual(groups);
    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.supabase.com/v1/projects/p/database/query");
  });

  it("throws rather than returning an empty aggregate when the body is not the grouped array", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: any) => new Response(JSON.stringify([{ other: 1 }]), { status: 201 }));
    await expect(fetchRadarGroupsViaManagementApi({ token: "t", projectRef: "p", fetchImpl: fetchImpl as any })).rejects.toThrow(/grouped array/);
  });

  it("resolves the project ref from the Supabase URL", () => {
    expect(projectRefFromUrl("https://szakevhxhwpeskidvtfs.supabase.co")).toBe("szakevhxhwpeskidvtfs");
    expect(projectRefFromUrl(undefined)).toBeNull();
  });
});
