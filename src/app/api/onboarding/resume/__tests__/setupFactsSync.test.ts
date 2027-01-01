// 31 Dec 2026: the end of setup copies the parsed facts to the profile. The browser wrote them itself; the server does it now.
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ user: { id: "u-1" } as any, writes: [] as any[], ids: [] as string[], writeError: null as any, plan: null as any, orders: [] as any[], mandate: false as boolean | null, asked: [] as string[] }));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlementOrNull: async () => (h.plan === "unreadable" ? null : { isPro: h.plan === "active" }),
}));
vi.mock("@/lib/billing/pendingMandate", () => ({ isMandateAuthorised: async (id: string) => { h.asked.push(id); return h.mandate; } }));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => "203.0.113.9",
  getSupabaseAdminClient: () => ({
    auth: { getUser: async () => ({ data: { user: h.user }, error: null }) },
    from: (table: string) => {
      const q: any = {
        select: () => q,
        eq: (_c: string, id: string) => { h.ids.push(id); return q; },
        not: () => q,
        in: () => q,
        order: () => q,
        limit: async () => ({ data: table === "payment_orders" ? h.orders : [], error: null }),
        maybeSingle: async () => ({
          data: table === "onboarding_resume_profiles"
            ? { parse_status: "parsed", parsed_at: "2026-12-31T04:00:00Z", profile: { name: "From The File", skills: ["Python"] } }
            : null,
          error: null,
        }),
        upsert: async (row: any) => { h.writes.push(row); return { error: h.writeError }; },
      };
      return q;
    },
  }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { PATCH } from "@/app/api/onboarding/resume/route";

const finish = (headers: Record<string, string> = { authorization: "Bearer tok" }) =>
  PATCH(new Request("http://localhost/api/onboarding/resume", {
    method: "PATCH", headers, body: JSON.stringify({ user_id: "someone-else", profile: { name: "By Hand" } }),
  }));

beforeEach(() => Object.assign(h, { user: { id: "u-1" }, writes: [], ids: [], writeError: null, plan: "active", orders: [], mandate: false, asked: [] }));
beforeEach(() => {
  vi.stubEnv("RAZORPAY_KEY_ID", "k");
  vi.stubEnv("RAZORPAY_KEY_SECRET", "s");
});

describe("PATCH /api/onboarding/resume", () => {
  it("writes what the server read from the file, for the session's reader, and nothing from the request", async () => {
    expect((await finish()).status).toBe(200);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({ user_id: "u-1", name: "From The File", skills: ["Python"] });
    expect(new Set(h.ids)).toEqual(new Set(["u-1"]));
  });
  it("refuses a request with no session, and one whose session is not valid", async () => {
    expect((await finish({})).status).toBe(401);
    h.user = null;
    expect((await finish()).status).toBe(401);
    expect(h.writes).toEqual([]);
  });
  it("says so when the write fails", async () => {
    h.writeError = { code: "42501" };
    expect((await finish()).status).toBe(500);
  });
});

describe("the facts need a plan, by either door (31 Dec 2026)", () => {
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

  it("a Free account that uploaded a file by a direct request is refused, and its profile does not change", async () => {
    h.plan = "none";
    const res = await finish();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "Pro plan required", code: "PRO_REQUIRED" });
    expect(h.writes).toEqual([]);
  });

  it("a plan that cannot be read is not a Free verdict, and copies nothing", async () => {
    h.plan = "unreadable";
    const res = await finish();
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("PLAN_CHECK_UNAVAILABLE");
    expect(h.writes).toEqual([]);
  });

  it("a buyer whose plan row is not there yet finishes setup: Razorpay says the mandate is authorised", async () => {
    Object.assign(h, { plan: "none", mandate: true, orders: [{ status: "created", provider_order_id: "sub_1", created_at: ago(3) }] });
    expect((await finish()).status).toBe(200);
    expect(h.asked).toEqual(["sub_1"]);
    expect(h.writes).toHaveLength(1);
  });

  it.each([
    ["an opened checkout that was not paid", { status: "created", provider_order_id: "sub_1", created_at: ago(3) }],
    ["an old checkout", { status: "created", provider_order_id: "sub_1", created_at: ago(90) }],
    ["a paid order of a plan that has ended", { status: "paid", provider_order_id: "order_1", created_at: ago(60 * 24 * 40) }],
  ])("%s is not a plan", async (_name, order) => {
    Object.assign(h, { plan: "none", orders: [order] });
    expect((await finish()).status).toBe(403);
    expect(h.writes).toEqual([]);
  });

  it("a one-time order paid a moment ago is", async () => {
    Object.assign(h, { plan: "none", orders: [{ status: "paid", provider_order_id: "order_1", created_at: ago(2) }] });
    expect((await finish()).status).toBe(200);
    expect(h.writes).toHaveLength(1);
  });
});
