import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A secret that is set but blank is not a missing one (31 Dec 2026). Each reader below is called with one key set to
// the empty string and then with the same key absent. Every other key holds a sentinel that must never be repeated.
let cf: Record<string, string> | undefined;
vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => {
    if (!cf) throw new Error("no context");
    return { env: cf };
  },
}));
const createClient = vi.fn((..._a: any[]) => ({
  auth: { getUser: async () => ({ data: { user: { id: "u1", email: "u1@example.com" } }, error: null }) },
}));
vi.mock("@supabase/supabase-js", () => ({ createClient: (...a: any[]) => createClient(...a) }));
const session = { isAdmin: true };
vi.mock("@/lib/admin/auth", async (original) => ({
  ...(await original<any>()),
  verifyUserNotBanned: async () => ({ allowed: true, isBanned: false }),
  verifyAdminSession: async () => (session.isAdmin ? { isAdmin: true, user: { id: "a1" } } : { isAdmin: false, user: null }),
}));

const SENTINEL = "s3ntinel-7Qx-do-not-repeat";
const REQUIRED = [
  "NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "NEXT_PUBLIC_RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET", "UNSUBSCRIBE_SECRET", "COMPANY_GROUP_ID_SECRET", "CRON_SECRET",
  "APPS_SCRIPT_MAIL_URL", "APPS_SCRIPT_MAIL_SECRET", "EARLY_ACCESS_NOTIFY_EMAIL",
];
const SECOND_NAMES = ["SUPABASE_URL", "SUPABASE_SERVICE_KEY", "RAZORPAY_KEY_ID"];
const saved = { ...process.env };
let printed: string[] = [];

beforeEach(() => {
  for (const name of [...REQUIRED, ...SECOND_NAMES]) delete process.env[name];
  for (const name of REQUIRED) process.env[name] = SENTINEL;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: `https://${SENTINEL}.supabase.co`,
    NEXT_PUBLIC_RAZORPAY_KEY_ID: `rzp_test_${SENTINEL}`,
    RAZORPAY_MODE: "test",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    NEXT_PUBLIC_AUTORENEW_ENABLED: "true",
  });
  cf = undefined;
  session.isAdmin = true;
  printed = [];
  createClient.mockClear();
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, level).mockImplementation((...a: any[]) => {
      printed.push(a.map((x) => (x instanceof Error ? `${x.message} ${x.stack}` : typeof x === "string" ? x : JSON.stringify(x))).join(" "));
    });
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  process.env = { ...saved };
});

const post = (path: string, body: unknown = { planCode: "weekly" }) =>
  new Request(`https://x.test${path}`, {
    method: "POST",
    headers: { authorization: "Bearer t", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const get = (path: string) => new Request(`https://x.test${path}`, { headers: { authorization: "Bearer t" } });
const netlify = async (mod: any, event: any) =>
  (await (mod.handler ?? mod.createHandler())({ headers: { authorization: "Bearer t" }, ...event }, {} as any)).body as string;
const thrown = async (run: () => unknown) => {
  try {
    await run();
  } catch (e: any) {
    return e.message as string;
  }
  return "did not throw";
};
const order = { httpMethod: "POST", body: JSON.stringify({ planCode: "weekly" }) };
const KEY = "SUPABASE_SERVICE_ROLE_KEY";

// What answers, the key it needs, the call, and the words it keeps for an absent key.
const READERS: [string, string, () => Promise<string>, string][] = [
  ["Buy, order route", KEY, async () => (await (await import("@/app/api/billing/razorpay/order/route")).POST(post("/o"))).text(), "Supabase service configuration missing"],
  ["Buy, gateway secret", "RAZORPAY_KEY_SECRET", async () => (await (await import("@/app/api/billing/razorpay/order/route")).POST(post("/o"))).text(), "Payment configuration error"],
  ["subscription route", KEY, async () => (await (await import("@/app/api/billing/razorpay/subscription/route")).POST(post("/s"))).text(), "Supabase service configuration missing"],
  ["verify route", KEY, async () => (await (await import("@/app/api/billing/razorpay/verify/route")).POST(post("/v"))).text(), "Supabase service configuration missing"],
  ["verify, gateway secret", "RAZORPAY_KEY_SECRET", async () => (await (await import("@/app/api/billing/razorpay/verify/route")).POST(post("/v"))).text(), "test keys not configured"],
  ["webhook secret", "RAZORPAY_WEBHOOK_SECRET", async () => (await (await import("@/app/api/billing/razorpay/webhook/route")).POST(post("/w"))).text(), "Webhook secret is not configured"],
  ["receipt route", KEY, async () => (await (await import("@/app/api/billing/razorpay/receipt/route")).GET(get("/r?id=1") as any)).text(), "Billing is currently unavailable"],
  ["promo check", KEY, async () => (await (await import("@/app/api/billing/promo/check/route")).POST(post("/p"))).text(), "Supabase service configuration missing"],
  ["promo redeem", KEY, async () => (await (await import("@/app/api/billing/promo/redeem/route")).POST(post("/p"))).text(), "Supabase service configuration missing"],
  ["order cancel", KEY, async () => (await (await import("@/app/api/billing/orders/cancel/route")).POST(post("/c"))).text(), "Billing is not configured"],
  ["stats route", KEY, async () => (await (await import("@/app/api/stats/route")).GET(get("/api/stats"))).text(), `Missing required environment variable: ${KEY}`],
  ["radar route", KEY, async () => { delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY; return (await (await import("@/app/api/radar/route")).GET(get("/api/radar"))).text(); }, "Supabase credentials not configured"],
  ["shared admin client", KEY, async () => { const m = await import("@/lib/ai/serviceHandler"); return thrown(() => m.getSupabaseAdminClient()); }, `Missing required environment variable: ${KEY}`],
  ["admin client", KEY, async () => { const m = await import("@/lib/admin/auth"); return thrown(() => m.getSupabaseAdmin()); }, `${KEY} is required for admin operations`],
  ["unsubscribe secret", "UNSUBSCRIBE_SECRET", async () => { const m = await import("@/lib/email/unsubscribe"); return thrown(() => m.getUnsubscribeSecret()); }, "Missing required UNSUBSCRIBE_SECRET"],
  ["company id secret", "COMPANY_GROUP_ID_SECRET", async () => { const m = await import("@/lib/jobs/capping"); return thrown(() => m.buildCompanyGroupIdMap(["c1"], process.env.COMPANY_GROUP_ID_SECRET)); }, "COMPANY_GROUP_ID_SECRET is not configured"],
  ["Netlify order", KEY, async () => netlify(await import("../../../netlify/functions/billing-razorpay-order"), order), "Supabase service configuration missing"],
  ["Netlify verify", KEY, async () => netlify(await import("../../../netlify/functions/billing-razorpay-verify"), order), "Supabase service configuration missing"],
  ["Netlify subscription", KEY, async () => netlify(await import("../../../netlify/functions/billing-razorpay-subscription"), order), "Supabase service configuration missing"],
  ["Netlify stats", KEY, async () => netlify(await import("../../../netlify/functions/stats"), { httpMethod: "GET" }), `Missing required environment variable: ${KEY}`],
];

describe("a required secret that is set but blank", () => {
  it.each(READERS)("%s says %s is present but empty, not missing", async (_n, name, call) => {
    process.env[name] = "";
    const said = await call();
    expect(said).toContain(`present but empty: ${name}`);
    expect(said).not.toMatch(/missing|is not configured|keys not configured/i);
    const about = printed.filter((line) => /present but empty|missing|absent|not configured/i.test(line));
    expect(about.join("\n")).toContain(`present but empty: ${name}`);
    expect(about.join("\n")).not.toMatch(/missing|absent|is not configured/i);
    expect(said + printed.join("\n")).not.toContain(SENTINEL);
  });

  it.each(READERS)("%s keeps its own words when %s is absent", async (_n, name, call, words) => {
    delete process.env[name];
    const said = await call();
    expect(said).toContain(words);
    expect(said + printed.join("\n")).not.toContain("present but empty");
    expect(said + printed.join("\n")).not.toContain(SENTINEL);
  });

  it("is read from the Cloudflare context too, as Buy reads it", async () => {
    delete process.env[KEY];
    cf = { ...(process.env as any), [KEY]: "" };
    const { POST } = await import("@/app/api/billing/razorpay/order/route");
    expect(await (await POST(post("/o"))).text()).toContain(`present but empty: ${KEY}`);
  });

  it("is no error when the second name of the key holds the value", async () => {
    process.env[KEY] = "";
    process.env.SUPABASE_SERVICE_KEY = SENTINEL;
    const { emptyEnv } = await import("@/lib/api/envCheck");
    expect(emptyEnv([KEY], "test")).toBeNull();
  });
});

describe("GET /api/admin/secrets-check", () => {
  const check = async () => {
    const { GET } = await import("@/app/api/admin/secrets-check/route");
    const res = await GET(get("/api/admin/secrets-check"));
    return { res, text: await res.clone().text(), body: await res.json() };
  };

  it("reports every key that holds a value ok, and Buy does not take the error path", async () => {
    expect((await check()).body).toEqual({ empty: [], absent: [], ok: REQUIRED });
    const { POST } = await import("@/app/api/billing/razorpay/order/route");
    expect(await (await POST(post("/o"))).text()).not.toMatch(/present but empty|configuration missing/);
    expect(createClient).toHaveBeenCalled();
  });

  it.each(REQUIRED)("lists %s when it is empty, and when it is absent", async (name) => {
    const rest = REQUIRED.filter((n) => n !== name);
    process.env[name] = "";
    expect((await check()).body).toEqual({ empty: [name], absent: [], ok: rest });
    process.env[name] = "  \n";
    expect((await check()).body).toEqual({ empty: [name], absent: [], ok: rest });
    delete process.env[name];
    expect((await check()).body).toEqual({ empty: [], absent: [name], ok: rest });
  });

  it.each(["__cloudflare-request-context__", "__cloudflare-env__"])("reads the keys Cloudflare holds in %s", async (place) => {
    const held: any = { [KEY]: "", CRON_SECRET: SENTINEL };
    for (const name of Object.keys(held)) delete process.env[name];
    const at = Symbol.for(place);
    (globalThis as any)[at] = place === "__cloudflare-env__" ? held : { env: held };
    try {
      const { body } = await check();
      expect(body.empty).toEqual([KEY]);
      expect(body.absent).toEqual([]);
    } finally {
      delete (globalThis as any)[at];
    }
  });

  it("returns names only: no value, prefix, length or hash, in the answer, its headers or the log", async () => {
    process.env.CRON_SECRET = "";
    const { res, text, body } = await check();
    const all = text + JSON.stringify([...res.headers]) + printed.join("\n");
    expect(all).not.toContain(SENTINEL);
    expect(all).not.toContain(SENTINEL.slice(0, 4));
    expect(Object.keys(body).sort()).toEqual(["absent", "empty", "ok"]);
    expect(Object.values(body).flat().sort()).toEqual([...REQUIRED].sort());
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("refuses a caller who is not an admin and names nothing", async () => {
    session.isAdmin = false;
    process.env.CRON_SECRET = "";
    const { res, text } = await check();
    expect(res.status).toBe(403);
    expect(text).not.toContain("CRON_SECRET");
  });
});
