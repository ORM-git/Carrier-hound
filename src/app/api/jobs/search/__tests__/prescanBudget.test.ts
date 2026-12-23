import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

// The signed-in pre-scan had no budget (24 Dec). Entitlement, the preferences row and the resume profile are three
// reads before the search itself, and on a slow-database minute they are what carries the request past its deadline -
// where the page is answered with a 503 that has nothing on it. The budget bounds the group; a read that misses it is
// skipped with its safe default and NAMED, so the page can say which part of the answer is missing. What it may never
// do is stand a default in for a score: a skipped resume means no score was computed, and the cards claim none.

const hang = { entitlement: false, prefs: false, resume: false };
const resumeCalls = { n: 0 };

const jobRow = {
  id: "j1", title: "Support Engineer", company: "Acme", category: "customer-support",
  posted_at: new Date().toISOString(), verified: true, is_active: true, status: "active",
};

vi.mock("@supabase/supabase-js", () => {
  const never = () => new Promise(() => {});
  function from(table: string) {
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") {
          return (res: any, rej: any) =>
            (table === "user_preferences" && hang.prefs
              ? never()
              : Promise.resolve({ data: table === "user_preferences" ? null : [jobRow], count: 1, error: null })
            ).then(res, rej);
        }
        if (prop === "select") return () => b;
        if (prop === "maybeSingle" || prop === "single") {
          return () => (hang.prefs ? never() : Promise.resolve({ data: null, error: null }));
        }
        return () => b;
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: "u-pro" } }, error: null }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: () =>
    hang.entitlement ? new Promise(() => {}) : Promise.resolve({ isPro: true }),
}));

vi.mock("@/lib/onboarding/resumeParse", async (importOriginal) => {
  const real = await importOriginal<any>();
  return {
    ...real,
    loadResumeProfileForRanking: async () => {
      resumeCalls.n += 1;
      if (hang.resume) return new Promise(() => {});
      return null;
    },
  };
});

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

let search: (r: Request) => Promise<Response>;
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    // The resume read only runs under step 2, which is what the route gates it on.
    NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED: "true",
  });
  search = (await import("@/app/api/jobs/search/route")).GET;
}, 60000);

beforeEach(() => {
  hang.entitlement = false;
  hang.prefs = false;
  hang.resume = false;
  resumeCalls.n = 0;
});

const signedIn = () => search(new Request("https://x.test/api/jobs/search?pageSize=5", { headers: { Authorization: "Bearer tok" } }));

describe("a pre-scan read that runs past its budget", () => {
  it("a hanging preferences read is skipped, named in the body and the header, and the page still answers", async () => {
    hang.prefs = true;
    const started = Date.now();
    const res = await signedIn();
    const elapsed = Date.now() - started;
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.prescanSkipped).toEqual(["prefs"]);
    expect(res.headers.get("x-cm-prescan")).toBe("prefs");
    // The budget is the point: this answered inside the pre-scan bound, not at the request deadline.
    expect(elapsed).toBeLessThan(3000);
  }, 20000);

  it("a hanging resume read is retried once inline, then named, and no score is claimed", async () => {
    hang.resume = true;
    const res = await signedIn();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.prescanSkipped).toEqual(["resume"]);
    // Exactly one retry: a second attempt would be a second unbudgeted await.
    expect(resumeCalls.n).toBe(2);
    // Nothing stands in for the score that was never computed.
    for (const j of body.jobs ?? []) expect(j.matchScore ?? null).toBeNull();
  }, 20000);

  it("a hanging entitlement read is unknown, not Free, and says which read was skipped", async () => {
    hang.entitlement = true;
    const res = await signedIn();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.prescanSkipped).toEqual(["entitlement"]);
    expect(body.entitlementUnknown).toBe(true);
    expect(body.isPro).toBe(false);
  }, 20000);

  it("a healthy signed-in answer names nothing and carries no prescan header", async () => {
    const res = await signedIn();
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.prescanSkipped).toBeUndefined();
    expect(res.headers.get("x-cm-prescan")).toBeNull();
  }, 20000);
});
