// One job-type value per request.
//
// Audit, 13 Dec (signed-in Pro): with Internship selected on the bar the request carried BOTH
// employmentTypes=full-time (the saved value) and jobType=internship. The route reads employmentTypes before
// jobType, so the saved full-time value answered and the reader's choice was silently discarded - the filter
// looked applied and returned full-time rows. The saved list may only travel when the bar carries no choice.
import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

afterEach(() => { vi.unstubAllGlobals(); });

const preferences = {
  roles: ["designer"], employmentTypes: ["full-time"], countryCode: "IN", updatedAt: "2026-12-13T00:00:00Z",
} as any;

const requestFor = async (opts: Record<string, unknown>) => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: any) => {
    urls.push(String(url));
    return new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 });
  }));
  await getLiveJobs({ baseUrl: "http://t", sortBy: "match", preferences, ...opts } as any);
  expect(urls.length).toBeGreaterThan(0);
  return new URL(urls[0]);
};

describe("the feed asks for one job type", () => {
  it("an explicit choice travels alone: no saved employmentTypes beside it", async () => {
    const url = await requestFor({ jobType: "internship" });
    expect(url.searchParams.get("jobType")).toBe("internship");
    expect(url.searchParams.has("employmentTypes")).toBe(false);
  });

  it("with no choice on the bar the saved list still applies", async () => {
    const url = await requestFor({});
    expect(url.searchParams.get("employmentTypes")).toBe("full-time");
    expect(url.searchParams.has("jobType")).toBe(false);
  });

  it("an explicit clear (all) travels as the clear and never as the saved list", async () => {
    const url = await requestFor({ jobType: "all" });
    expect(url.searchParams.has("employmentTypes")).toBe(false);
    // The route reads "all" as "no constraint": with the parameter absent it falls back to the saved row.
    expect(url.searchParams.get("jobType")).toBe("all");
  });
});
