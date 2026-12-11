import { describe, expect, it, vi } from "vitest";

import { chooseRadarReadPath, fetchRadarGroupsViaManagementApi, projectRefFromUrl, runRadarRefresh } from "@/lib/jobs/radarRefresh";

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

describe("the read path is chosen, not fallen back to", () => {
  it("uses the Management API when a token is present", () => {
    expect(chooseRadarReadPath({ SUPABASE_ACCESS_TOKEN: "sbp_x", GITHUB_ACTIONS: "true" })).toEqual({ path: "management-api" });
  });

  it("refuses the PostgREST path in CI rather than risking the 15s cap", () => {
    const out = chooseRadarReadPath({ GITHUB_ACTIONS: "true" });
    expect("error" in out && out.error).toMatch(/refusing the PostgREST read path/);
    expect("error" in out && out.error).toMatch(/SUPABASE_ACCESS_TOKEN/);
  });

  it("allows the PostgREST path locally", () => {
    expect(chooseRadarReadPath({})).toEqual({ path: "postgrest" });
  });

  it("allows it in CI only when someone says so on purpose", () => {
    expect(chooseRadarReadPath({ GITHUB_ACTIONS: "true", RADAR_ALLOW_POSTGREST: "1" })).toEqual({ path: "postgrest" });
  });

  it("treats a blank token as no token", () => {
    expect("error" in chooseRadarReadPath({ SUPABASE_ACCESS_TOKEN: "   ", GITHUB_ACTIONS: "true" })).toBe(true);
  });
});
