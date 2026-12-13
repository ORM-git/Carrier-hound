import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// Route-level: a request carrying a city must reach a query that matches every spelling of it, on BOTH feeds.
//
// This is the test that was missing when the city filter was first wired. The draft round-trip and the column-write
// rule were covered; whether `city=Gurugram` produced a clause matching "Gurgaon" as well was not, so a filter that
// silently returned 1,651 of 2,259 rows would have passed every test in the repo.

const seen = vi.hoisted(() => ({ ors: [] as string[], ilikes: [] as Array<{ col: string; pattern: string }> }));

vi.mock("@supabase/supabase-js", () => {
  function from(_table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any, rej: any) => Promise.resolve({ data: [], count: 0, error: null }).then(res, rej);
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        if (prop === "or") return (expr: string) => (seen.ors.push(expr), b);
        if (prop === "ilike") return (col: string, pattern: string) => (seen.ilikes.push({ col, pattern }), b);
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
let recommended: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
  recommended = (await import("@/app/api/jobs/recommended/route")).GET;
}, 60000);
beforeEach(() => { seen.ors = []; seen.ilikes = []; });

/** Every location pattern the route put in front of the database, whether through or() or a bare ilike. */
const locationText = () =>
  [
    ...seen.ors.filter((e) => e.includes("location.")),
    ...seen.ilikes.filter((i) => i.col === "location").map((i) => i.pattern),
  ].join(" | ").toLowerCase();

describe("a city filter matches every spelling of the city", () => {
  it("search: ?location=Gurugram reaches both Gurgaon and Gurugram", async () => {
    await search(new Request("https://careermonke.com/api/jobs/search?location=Gurugram&limit=5"));
    const clause = locationText();
    expect(clause).toContain("gurugram");
    expect(clause).toContain("gurgaon");
  });

  it("search: ?city=Gurugram reaches both spellings too, not just the bar's location", async () => {
    await search(new Request("https://careermonke.com/api/jobs/search?city=Gurugram&limit=5"));
    const clause = locationText();
    expect(clause).toContain("gurugram");
    expect(clause).toContain("gurgaon");
  });

  it("recommended: ?location=Gurugram reaches both spellings", async () => {
    await recommended(new Request("https://careermonke.com/api/jobs/recommended?location=Gurugram&limit=5"));
    const clause = locationText();
    expect(clause).toContain("gurugram");
    expect(clause).toContain("gurgaon");
  });

  it("recommended: ?city=Gurugram reaches both spellings too - the same defect on the Match feed", async () => {
    await recommended(new Request("https://careermonke.com/api/jobs/recommended?city=Gurugram&limit=5"));
    const clause = locationText();
    expect(clause).toContain("gurugram");
    expect(clause).toContain("gurgaon");
  });

  it("Bengaluru and Bangalore, the same split in a different city", async () => {
    await search(new Request("https://careermonke.com/api/jobs/search?location=Bengaluru&limit=5"));
    const clause = locationText();
    expect(clause).toContain("bengaluru");
    expect(clause).toContain("bangalore");
  });
});
