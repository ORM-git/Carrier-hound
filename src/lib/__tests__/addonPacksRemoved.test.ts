/**
 * Add-on packs are gone from the whole site (owner, 31 Dec 2026): "There are none, so nothing may mention or offer
 * them." Three things are held here: both order handlers refuse every add-on code before any gateway call and any order
 * row, no source a reader can see says it, and the quota message from the database, which still does, is reworded
 * before it leaves. An old paid order still verifies: scripts/test-addon-verify-and-expiry.ts.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rpc: null as any }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ rpc: (...a: unknown[]) => state.rpc(...a) }) }));
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: async () => ({ isPro: true }) }));
vi.mock("@/lib/billing/quota", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing/quota")>()),
  getPlanQuota: async () => ({ planCode: "monthly", periodStart: new Date().toISOString() }),
}));

import { consumeSet } from "@/lib/billing/consume";
import { POST as nextOrder } from "@/app/api/billing/razorpay/order/route";
import { createHandler as netlifyOrder } from "../../../netlify/functions/billing-razorpay-order";

/** Words a reader would read. Identifiers such as addon_code and addonCode are data names and do not match. */
const PACK_WORDS = /\badd[- ]ons?\b|\baddon (?:pack|credit|item|code)s?\b|\bcredit packs?\b/i;

/** Not reader-facing: the admin console names a database table, and the payment reconcile report goes to operators. */
const INTERNAL = ["src/app/admin/", "src/lib/billing/reconcile.ts"];
/** The refund page waits for the owner's own yes, line by line. It is named here so that it cannot be forgotten. */
const WAITING_FOR_OWNER: Record<string, number> = { "src/app/refund-policy/page.tsx": 4 };

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : files(path);
    return /\.(tsx?|jsx?|mdx?|html|json|txt)$/.test(name) && !/\.test\./.test(name) ? [path] : [];
  });
}

/** Lines outside comments that say it. */
function mentions(path: string): string[] {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ""))
    .filter((line) => PACK_WORDS.test(line));
}

describe("add-on packs are gone from everything a reader can see", () => {
  it("no page, component, route, library string or public file says add-on, except the lines that wait for the owner", () => {
    const found: Record<string, number> = {};
    for (const root of ["src", "public", "netlify"]) {
      for (const path of files(root)) {
        if (INTERNAL.some((prefix) => path.startsWith(prefix))) continue;
        const count = mentions(path).length;
        if (count) found[path] = count;
      }
    }
    expect(found).toEqual(WAITING_FOR_OWNER);
  });
});

describe("no order handler opens an add-on checkout", () => {
  const day = 24 * 60 * 60 * 1000;
  const plan = (status: string, ms: number) => ({ plan_id: "weekly", status, current_period_end: new Date(Date.now() + ms).toISOString() });
  const READERS: Array<[string, unknown]> = [
    ["no plan", null],
    ["an active plan", plan("active", 30 * day)],
    ["a trial", plan("trialing", 30 * day)],
    ["an expired plan", plan("active", -day)],
  ];
  const ASKS = [{ addonCode: "addon_10" }, { addonCode: "addon_30" }, { addonCode: "addon_60" }, { planCode: "addon_10" }, { planId: "addon_30" }];
  let inserts: any[] = [];
  let gateway = vi.fn();

  function deps(subscription: unknown) {
    const read: any = {};
    for (const step of ["select", "eq", "in", "is", "gt", "order", "limit"]) read[step] = () => read;
    return {
      cfEnv: {},
      checkRateLimit: async () => ({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }),
      verifyUserNotBanned: async () => ({ isBlocked: false }),
      isProductionHost: false,
      fetchFn: gateway as any,
      getSupabaseAdmin: () => ({
        auth: { getUser: async () => ({ data: { user: { id: "user-1", email: "reader@example.com", user_metadata: {} } }, error: null }) },
        from: (table: string) => ({
          ...read,
          select: () => ({ ...read, eq: () => ({ ...read, order: () => ({ limit: () => ({ maybeSingle: async () => ({ data: table === "subscriptions" ? subscription : null, error: null }) }) }) }) }),
          insert: (row: any) => {
            inserts.push(row);
            return { select: () => ({ single: async () => ({ data: { id: "row-1" }, error: null }) }) };
          },
        }),
      }),
    };
  }

  const HANDLERS: Record<string, (body: object, subscription: unknown) => Promise<{ status: number; body: any }>> = {
    Next: async (body, subscription) => {
      const req = new Request("https://app.test/api/billing/razorpay/order", {
        method: "POST",
        headers: { authorization: "Bearer good", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      (req as any).__testDeps = deps(subscription);
      const res = await nextOrder(req);
      return { status: res.status, body: await res.json() };
    },
    Netlify: async (body, subscription) => {
      const res = await netlifyOrder(deps(subscription) as any)({
        httpMethod: "POST",
        headers: { authorization: "Bearer good", host: "app.test" },
        body: JSON.stringify(body),
      });
      return { status: res.statusCode, body: JSON.parse(res.body) };
    },
  };

  beforeEach(() => {
    inserts = [];
    gateway = vi.fn(async () => ({ ok: true, json: async () => ({ id: "order_1", amount: 49900, currency: "INR" }) }));
    vi.stubEnv("NEXT_PUBLIC_BILLING_ENABLED", "true");
    vi.stubEnv("RAZORPAY_MODE", "test");
    vi.stubEnv("RAZORPAY_KEY_ID", "rzp_test_1234567890ABCD");
    vi.stubEnv("NEXT_PUBLIC_RAZORPAY_KEY_ID", "rzp_test_1234567890ABCD");
    vi.stubEnv("RAZORPAY_KEY_SECRET", "test-secret");
  });
  afterEach(() => vi.unstubAllEnvs());

  for (const [name, ask] of Object.entries(HANDLERS)) {
    it.each(READERS)(`${name}: every add-on code is refused for a reader with %s`, async (_label, subscription) => {
      for (const body of ASKS) {
        const res = await ask(body, subscription);
        expect(res.status, JSON.stringify(body)).toBe(400);
        expect(res.body.code, JSON.stringify(body)).toBe("ITEM_NOT_SOLD");
      }
      expect(gateway).not.toHaveBeenCalled();
      expect(inserts).toEqual([]);
    });

    it(`${name}: a plan still opens an order, so the refusal is not a broken fixture`, async () => {
      const res = await ask({ planCode: "weekly" }, null);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      expect(gateway).toHaveBeenCalledTimes(1);
      expect(inserts).toHaveLength(1);
      expect(inserts[0]).toMatchObject({ plan_code: "weekly", addon_code: null });
    });
  }
});

describe("the quota message never names add-on credits", () => {
  const SQL_TEXT = "Plan quota finished and no active add-on credits available.";
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role";
  });

  it("the one-call path rewords it and keeps the code", async () => {
    state.rpc = vi.fn(async () => ({ data: { success: false, code: "QUOTA_EXHAUSTED", error: SQL_TEXT }, error: null }));
    expect(await consumeSet("user-1", "cover_letter", "key-1")).toEqual({ success: false, code: "QUOTA_EXHAUSTED", error: "Plan quota finished." });
  });

  it("the two-call path rewords it too", async () => {
    state.rpc = vi.fn(async (name: string) =>
      name === "consume_user_set"
        ? { data: null, error: { message: "missing" } }
        : { data: { success: false, code: "QUOTA_EXHAUSTED", error: SQL_TEXT }, error: null },
    );
    expect(await consumeSet("user-1", "cover_letter", "key-2")).toMatchObject({ code: "QUOTA_EXHAUSTED", error: "Plan quota finished." });
  });

  it("any other message from the database passes through unchanged", async () => {
    state.rpc = vi.fn(async () => ({ data: { success: false, code: "DAILY_LIMIT_REACHED", error: "Daily limit reached." }, error: null }));
    expect(await consumeSet("user-1", "cover_letter", "key-3")).toMatchObject({ code: "DAILY_LIMIT_REACHED", error: "Daily limit reached." });
  });
});
