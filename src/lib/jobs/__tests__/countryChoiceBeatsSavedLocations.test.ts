import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

afterEach(() => { vi.unstubAllGlobals(); });

/**
 * A country the reader picks has to win over the country saved in their profile.
 *
 * Measured live on 1d333e72bcdb: a reader whose saved locations were India, with Country: US on the bar, sent
 * `locations=India&countryCode=India&location=San+Francisco&...&country_code=US` - both countries in one request -
 * and got an empty list while the bar still said US. The filter reported success and did nothing. These cases pin the
 * client half; the routes have their own rule for a request that names a country.
 */
const preferences = {
  locations: ["India"],
  country: "India",
  countryCode: "IN",
} as any;

const run = async (options: Record<string, unknown>) => {
  const urls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (input: any) => {
    urls.push(String(typeof input === "string" ? input : input?.url ?? input));
    return new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 });
  }));
  await getLiveJobs({ baseUrl: "http://t", sortBy: "match", preferences, ...options } as any);
  return new URL(urls[0]);
};

describe("a chosen country beats the saved locations", () => {
  it("does not send the saved locations beside the chosen country, and sends the chosen country", async () => {
    const url = await run({ countryCode: "US", countryChosen: true });
    // Both spellings, and they are not duplicates (29 Dec 2026): `countryCode` is the effective country, and
    // `country_code` is the one the route's strict filter reads. The behaviour this cell guards is unchanged: the
    // chosen country is what the request carries.
    expect(url.searchParams.get("countryCode")).toBe("US");
    expect(url.searchParams.get("country_code")).toBe("US");
    expect(url.searchParams.get("locations"), "the saved place must not ride along").toBeNull();
  });

  it("keeps the saved locations when the reader has not chosen a country", async () => {
    // The saved row is the reader's default, and this fix must not quietly drop it: with no choice, nothing changes.
    const url = await run({ countryCode: "India" });
    expect(url.searchParams.get("locations")).toBe("India");
    expect(url.searchParams.get("countryCode")).toBe("India");
  });

  it("still honours an explicit clear, which was the earlier fix for the same lie", async () => {
    // A clear is the reader removing the saved country: the client stops sending the saved countryCode, and the route's
    // own countryCleared branch is what drops the saved locations for that request. So the assertion here is the client
    // half only - locations riding along on a clear is the route's job, and it already does it.
    const url = await run({ countryCode: "all" });
    expect(url.searchParams.get("countryCode")).toBeNull();
  });
});
