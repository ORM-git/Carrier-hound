// A sort reorders the same question; it does not get to ask a smaller one.
//
// Audit, 13 Dec: with Most recent chosen, /jobs called /api/jobs/search with only jobType, country_code and
// sortBy=newest. The reader's excluded skills, industries, required years and exclusions were gated on the match
// sort in the client, so the newest list answered a different, wider question - and the drawer's own copy says
// "clearing one does not change your saved priorities". The search route applies all four, so they now travel.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

// The saved-constraint gate is an owner flag, read per call: without it none of these travel on either sort.
beforeEach(() => { process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true"; });
afterEach(() => { vi.unstubAllGlobals(); delete process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS; });

const preferences = {
  roles: ["designer"],
  employmentTypes: ["full-time"],
  countryCode: "IN",
  excludedSkills: ["Python"],
  preferredIndustries: ["fintech"],
  excludedIndustries: ["gaming"],
  requiredYearsMin: 2,
  requiredYearsMax: 5,
  advancedPreferencesAvailable: true,
  updatedAt: "2026-12-13T00:00:00Z",
} as any;

const requestFor = async (sortBy: "match" | "newest") => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: any) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 });
  }));
  await getLiveJobs({ baseUrl: "http://t", sortBy, preferences } as any);
  expect(urls.length).toBeGreaterThan(0);
  return new URL(urls[0]);
};

describe("saved inputs travel with either sort", () => {
  it("the newest request carries the saved excluded skills and required years", async () => {
    const url = await requestFor("newest");
    const all = url.search + decodeURIComponent(url.search);
    expect(all).toContain("Python");
    expect(url.searchParams.get("yearsMin")).toBe("2");
    expect(url.searchParams.get("yearsMax")).toBe("5");
    expect(url.searchParams.get("sortBy")).toBe("newest");
  });

  it("the match request still carries them (unchanged)", async () => {
    const url = await requestFor("match");
    const all = url.search + decodeURIComponent(url.search);
    expect(all).toContain("Python");
    expect(url.searchParams.get("yearsMin")).toBe("2");
  });
});
