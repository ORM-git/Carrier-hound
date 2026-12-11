import { describe, it, expect, vi, afterEach } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { afterCleared, parseClearedSaved } from "@/lib/preferences/clearedSaved";
import type { UserPreferences } from "@/lib/auth/types";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    throw new Error("no client in test");
  },
}));

const prefs = (over: Partial<UserPreferences>) =>
  ({ roles: [], updatedAt: "2026-12-11T00:00:00.000Z", ...over } as unknown as UserPreferences);

/** The request the client actually issues for these inputs. */
const requestParams = async (p: UserPreferences, clearedSaved?: string[]) => {
  vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  await getLiveJobs({ baseUrl: "http://t", sortBy: "match", preferences: p, clearedSaved, candidate: { updatedAt: "x" } as never });
  return new URL(String((fetchMock.mock.calls as unknown as Array<[string]>)[0][0])).searchParams;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a saved value the reader cleared is not sent", () => {
  it("the saved salary floor rides the request until it is cleared", async () => {
    const p = prefs({ minSalary: 1200000, salaryCurrency: "INR" });
    expect((await requestParams(p)).get("minSalary")).toBe("1200000");
    const cleared = await requestParams(p, ["minSalary"]);
    expect(cleared.get("minSalary")).toBeNull();
    // The clear travels with the request, so the route can stop reading the floor out of the saved row.
    expect(cleared.get("clearedSaved")).toContain("minSalary");
  });

  it("an explicit salary filter still applies when the saved floor is cleared", async () => {
    vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await getLiveJobs({
      baseUrl: "http://t",
      sortBy: "match",
      preferences: prefs({ minSalary: 1200000 }),
      clearedSaved: ["minSalary"],
      salaryMin: "800000",
      candidate: { updatedAt: "x" } as never,
    });
    const params = new URL(String((fetchMock.mock.calls as unknown as Array<[string]>)[0][0])).searchParams;
    expect(params.get("minSalary")).toBe("800000");
  });

  it("the saved level and date window stop being sent when cleared", async () => {
    const p = prefs({ experienceLevel: "mid", datePosted: "7d" });
    const withSaved = await requestParams(p);
    expect(withSaved.get("level")).toBe("mid");
    expect(withSaved.get("datePosted")).toBe("7d");
    const cleared = await requestParams(p, ["level", "datePosted"]);
    expect(cleared.get("level")).toBeNull();
    expect(cleared.get("datePosted")).toBeNull();
  });
});

describe("the route does not re-read a cleared value from the saved row", () => {
  it("parses the cleared keys the client sends", () => {
    expect([...parseClearedSaved("minSalary, level,,countryCode")]).toEqual(["minSalary", "level", "countryCode"]);
    expect(parseClearedSaved(null).size).toBe(0);
  });

  it("nulls the saved answer for a cleared key and keeps the others", () => {
    const cleared = parseClearedSaved("minSalary,level,countryCode");
    expect(afterCleared(1200000, cleared, "minSalary")).toBeNull();
    expect(afterCleared("senior", cleared, "level")).toBeNull();
    expect(afterCleared("IN", cleared, "countryCode")).toBeNull();
    // Not cleared: the saved value still applies.
    expect(afterCleared("senior", parseClearedSaved(""), "level")).toBe("senior");
    // A cleared key with no saved value is still null, never undefined.
    expect(afterCleared(undefined, cleared, "minSalary")).toBeNull();
  });
});
