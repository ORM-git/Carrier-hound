// M0, 30 Dec 2026. Token resolution works: a good bearer or cookie is answered as its reader, and the first block below
// only holds that. The defect is the silence. When the job routes could not find out who a signed-in reader is (no
// service key, no verdict from the auth service, a throw), they answered 200 as a guest with `isPro: false`, and nothing
// in the answer or the log said so.
//
// The rule: when a route cannot find out who a signed-in reader is, it says "plan not known", never "not Pro".
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  /** What the auth service says about the token. */
  authService: (async () => null) as (token: string) => Promise<any>,
  isPro: true,
  entitlementFor: [] as string[],
  /** A table whose read throws, to break the signed-in block. */
  throwingTable: "",
}));

vi.mock("@/lib/billing/serverEntitlement", () => {
  const read = async (id: string) => {
    state.entitlementFor.push(id);
    return { isPro: state.isPro };
  };
  return { getServerEntitlement: read, getServerEntitlementOrNull: read };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

const ROW = {
  id: "j1",
  title: "Senior Frontend Engineer",
  company: "Zensar",
  company_id: "co_1",
  category: "engineering",
  remote: false,
  remote_scope: "onsite",
  job_type: "full-time",
  location: "Bengaluru, India",
  country_code: "IN",
  country: "IN",
  salary_min: 1200000,
  salary_max: 1800000,
  currency: "INR",
  salary_period: "year",
  salary_text: "12-18 LPA",
  description: "Build the feed.",
  posted_at: new Date().toISOString(),
  created_at: new Date().toISOString(),
  source: "test",
  apply_url: "https://example.test/apply",
};

vi.mock("@supabase/supabase-js", () => {
  function query() {
    const builder: any = new Proxy({}, {
      get: (_t, key) => {
        if (key === "maybeSingle" || key === "single") return async () => ({ data: null, error: null });
        if (key === "then") return (resolve: any) => resolve({ data: [ROW], error: null, count: 1 });
        return () => builder;
      },
    });
    return builder;
  }
  return {
    createClient: () => ({
      from: (table: string) => {
        if (table === state.throwingTable) throw new TypeError("a bug in the signed-in block");
        return query();
      },
      rpc: async () => ({ data: null, error: null }),
      auth: { getUser: (token: string) => state.authService(token) },
    }),
  };
});

type Route = (r: Request) => Promise<Response>;
const routes: Record<string, Route> = {};
beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake", // what a deploy without the service key falls back to
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    COMPANY_GROUP_ID_SECRET: "group-secret-for-tests-0123456789",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
  });
  routes.recommended = (await import("@/app/api/jobs/recommended/route")).GET as Route;
  routes.search = (await import("@/app/api/jobs/search/route")).GET as Route;
}, 60000);

const TOKEN = "access-token-for-u-pro";
const enc = (o: object) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const SESSION = `base64-${enc({ access_token: TOKEN, refresh_token: "r", user: { id: "u-pro" } })}`;
const half = Math.floor(SESSION.length / 2);
const CHUNKED = `sb-abc-auth-token.0=${SESSION.slice(0, half)}; sb-abc-auth-token.1=${SESSION.slice(half)}`;

const REFUSED = { data: { user: null }, error: { name: "AuthApiError", status: 403 } };
/** The auth service as it works: it names the reader for the one valid token and refuses any other. */
const WORKING = async (token: string) => (token === TOKEN ? { data: { user: { id: "u-pro" } }, error: null } : REFUSED);

beforeEach(() => {
  state.authService = WORKING;
  state.isPro = true;
  state.entitlementFor.length = 0;
  state.throwingTable = "";
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-role-fake");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const ask = async (route: string, headers: Record<string, string>) => {
  const res = await routes[route](new Request(`https://x.test/api/jobs/${route}?pageSize=5&category=engineering`, { headers }));
  return { status: res.status, viewer: res.headers.get("x-cm-viewer"), degraded: res.headers.get("x-cm-degraded"), body: await res.json() };
};
const bearer = { authorization: `Bearer ${TOKEN}` };
const cookie = { cookie: CHUNKED };
const CREDENTIALS: [string, Record<string, string>][] = [
  ["the Authorization header", bearer],
  ["the session cookie in its .0 and .1 chunks", cookie],
  ["both, as the page sends it", { ...bearer, ...cookie }],
];

describe("token resolution, which works on main and must stay so", () => {
  it.each(CREDENTIALS)("%s: the feed answers the reader the token names", async (_label, headers) => {
    const { status, viewer, body } = await ask("recommended", headers);
    expect(status).toBe(200);
    expect(viewer).toBe("pro");
    expect(body.isPro).toBe(true);
    expect(body.jobs[0].company).toBe("Zensar"); // the row is open, not masked
    expect(state.entitlementFor).toContain("u-pro");
  });

  it("a token the auth service refuses is a guest: nothing is opened for it", async () => {
    const { status, viewer, body } = await ask("recommended", { authorization: "Bearer forged" });
    expect(status).toBe(200);
    expect(viewer).toBe("guest");
    expect(body.isPro).toBe(false);
    expect(state.entitlementFor).toEqual([]);
  });
});

describe("a read in the signed-in block throws", () => {
  it("a bug that breaks the signed-in reads does not cost a paying reader their plan", async () => {
    state.throwingTable = "user_preferences";
    const { status, viewer, body } = await ask("recommended", bearer);
    expect(status).toBe(200);
    expect(viewer).toBe("pro");
    expect(body.isPro).toBe(true);
  });
});

describe("the deploy has no service key", () => {
  const logged = () => {
    const lines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args) => { lines.push(args.map(String).join(" ")); });
    return lines;
  };

  it.each(CREDENTIALS)("%s: the feed refuses and the log names the key", async (_label, headers) => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const lines = logged();
    const { status, degraded, body } = await ask("recommended", headers);
    expect(status).toBe(503);
    expect(degraded).toBe("entitlement-unknown");
    expect(body.entitlementUnknown).toBe(true);
    expect(body.isPro).toBeUndefined();
    expect(body.jobs).toEqual([]);
    expect(lines.join("\n")).toContain("present but empty: SUPABASE_SERVICE_ROLE_KEY");
  });

  it("search says the plan is not known", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const lines = logged();
    const { body } = await ask("search", bearer);
    expect(body.entitlementUnknown).toBe(true);
    expect(lines.join("\n")).toContain("present but empty: SUPABASE_SERVICE_ROLE_KEY");
  });

  it.each(["recommended", "search"] as const)("%s: an absent key is logged as missing", async (route) => {
    // Both names, because the check reads the alias too: with only the role key absent, a CI box that exports
    // SUPABASE_SERVICE_KEY as blank reports that alias as present-but-empty instead, and this cell would then be
    // asserting a different branch from the one its name describes.
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined as any);
    vi.stubEnv("SUPABASE_SERVICE_KEY", undefined as any);
    const lines = logged();
    const { body } = await ask(route, bearer);
    expect(body.entitlementUnknown).toBe(true);
    expect(lines.join("\n")).toContain("SUPABASE_SERVICE_ROLE_KEY is missing");
  });

  it("a guest still gets jobs, and is not logged as a fault", async () => {
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "");
    const lines = logged();
    const { status, viewer, body } = await ask("recommended", {});
    expect(status).toBe(200);
    expect(viewer).toBe("guest");
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(lines.join("\n")).not.toContain("SUPABASE_SERVICE_ROLE_KEY");
  });
});

describe("the auth service does not answer", () => {
  it.each([
    ["it is unreachable", async () => ({ data: { user: null }, error: { name: "AuthRetryableFetchError", status: 0 } })],
    ["it answers 503", async () => ({ data: { user: null }, error: { status: 503 } })],
    ["it answers 429", async () => ({ data: { user: null }, error: { status: 429 } })],
    ["the check throws", async () => { throw new Error("socket closed"); }],
  ])("%s: 'plan not known', never 'not Pro'", async (_label, answer) => {
    state.authService = answer as any;
    const feed = await ask("recommended", bearer);
    expect(feed.status).toBe(503);
    expect(feed.body.entitlementUnknown).toBe(true);
    expect(feed.body.isPro).toBeUndefined();
    const search = await ask("search", bearer);
    expect(search.body.entitlementUnknown).toBe(true);
  });
});
