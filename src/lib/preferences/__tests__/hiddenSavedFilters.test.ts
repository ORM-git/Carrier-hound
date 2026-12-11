import { describe, it, expect, vi, afterEach } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";
import { hiddenSavedFilters, hiddenSavedSummary } from "@/lib/preferences/hiddenSavedFilters";
import type { UserPreferences } from "@/lib/auth/types";

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    throw new Error("no client in test");
  },
}));

const prefs = (over: Partial<UserPreferences>): UserPreferences =>
  ({ roles: [], updatedAt: "2026-12-11T00:00:00.000Z", ...over } as unknown as UserPreferences);

describe("the hidden-filters row counts what the feed is actually sending", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** What the request actually carries for the same preferences. */
  const requestParams = async (p: UserPreferences, sortBy: "match" | "newest") => {
    vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await getLiveJobs({ baseUrl: "http://t", sortBy, preferences: p, candidate: { updatedAt: "x" } as never });
    return new URL(String((fetchMock.mock.calls as unknown as Array<[string]>)[0][0])).searchParams;
  };

  it("counts nothing when the owner gate is off, because the feed sends none of it", async () => {
    const p = prefs({ excludedSkills: ["PHP"], preferredIndustries: ["finance"] });
    expect(hiddenSavedFilters(p, { enforced: false, personalized: true })).toHaveLength(0);
  });

  it("counts nothing on a non-personalized feed, because the feed sends none of it", async () => {
    const p = prefs({ excludedSkills: ["PHP"] });
    expect(hiddenSavedFilters(p, { enforced: true, personalized: false })).toHaveLength(0);
    const params = await requestParams(p, "newest");
    expect(params.get("excludedSkills")).toBeNull();
  });

  it("counts a stored skill only when the request carries it", async () => {
    const p = prefs({ excludedSkills: ["PHP"] });
    const counted = hiddenSavedFilters(p, { enforced: true, personalized: true });
    expect(counted.map((f) => f.id)).toEqual(["excludedSkills"]);
    const params = await requestParams(p, "match");
    expect(JSON.parse(params.get("excludedSkills") || "[]")).toContain("PHP");
  });

  it("a stored industry the request would drop is not counted", async () => {
    // Industries travel as known category ids; anything else never reaches the query, so it must not reach the count.
    const p = prefs({ preferredIndustries: ["finance"], excludedIndustries: ["OTHER_STARTUPS"] });
    const counted = hiddenSavedFilters(p, { enforced: true, personalized: true });
    expect(counted.map((f) => f.id)).toEqual(["industriesExclude"]);
    const params = await requestParams(p, "match");
    expect(params.get("industriesInclude")).toBeNull();
    expect(JSON.parse(params.get("industriesExclude") || "[]")).toEqual(["OTHER_STARTUPS"]);
  });

  it("counts industries and each exclusion separately, and the sentence names them", async () => {
    const p = prefs({
      excludedSkills: ["PHP"],
      preferredIndustries: ["MNC_BIGTECH"],
      excludedIndustries: ["OTHER_STARTUPS"],
      preferenceExclusions: { excludeClearance: true, excludeStaffingAgencies: true },
    });
    const counted = hiddenSavedFilters(p, { enforced: true, personalized: true });
    expect(counted.map((f) => f.id)).toEqual([
      "excludedSkills",
      "industriesInclude",
      "industriesExclude",
      "clearance",
      "staffing",
    ]);
    expect(hiddenSavedSummary(counted)).toBe(
      "5 saved filters are narrowing this feed: excluded skills, preferred industries, excluded industries, clearance requirements and staffing agencies"
    );
    const params = await requestParams(p, "match");
    expect(params.get("excludeClearance")).toBe("true");
    expect(params.get("excludeStaffing")).toBe("true");
  });

  it("a stored value that is not being sent is never counted", async () => {
    // advancedPreferencesAvailable === false is the feed's own reason to ignore the advanced saved values.
    const p = prefs({ excludedSkills: ["PHP"], advancedPreferencesAvailable: false });
    expect(hiddenSavedFilters(p, { enforced: true, personalized: true })).toHaveLength(0);
    const params = await requestParams(p, "match");
    expect(params.get("excludedSkills")).toBeNull();
  });
});
