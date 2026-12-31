import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { POST as nextSubscriptionPOST, DELETE as nextSubscriptionDELETE } from "@/app/api/billing/razorpay/subscription/route";
import { createHandler as createNetlifySubscriptionHandler } from "../../../netlify/functions/billing-razorpay-subscription";
import { openRazorpaySubscription as openGatewaySubscription } from "@/lib/billing/razorpay";
import { openRazorpaySubscription as openCheckoutSubscription } from "@/lib/billing/checkout";

const mockUser = {
  id: "user_autorenew_test_123",
  email: "candidate@careermonke.com",
  user_metadata: { full_name: "Autorenew Candidate" },
};

const validConsent = {
  agreed: true,
  version: "2026-11-autorenew-v1",
  timestamp: new Date().toISOString(),
};

const validPlanResponse = {
  id: "plan_monthly_rzp_499",
  entity: "plan",
  interval: 1,
  period: "monthly",
  item: {
    id: "item_monthly_499",
    amount: 79900,
    currency: "INR",
  },
};

function createMockSupabase(
  initialSub?: any,
  // raceOrder: the row another server instance inserted first; it appears when this insert gets 23505
  opts: { orders?: any[]; insertConflict?: boolean; failOrderUpdate?: boolean; raceOrder?: any; concurrentPaid?: boolean; offer?: any; offerReadFails?: boolean } = {}
) {
  const rpcCalls: any[] = [];
  let sub = initialSub ? { ...initialSub } : null;
  const orders: any[] = (opts.orders || []).map((o) => ({ ...o }));

  const mockClient = {
    auth: {
      getUser: async (token: string) => {
        if (token === "valid-token") {
          return { data: { user: mockUser }, error: null };
        }
        return { data: { user: null }, error: new Error("Invalid token") };
      },
      getSession: async () => {
        return { data: { session: { access_token: "valid-token", user: mockUser } }, error: null };
      },
    },
    from: (table: string) => {
      let filterUserId: string | null = null;
      let filterStatus: string | null = null;
      let filterPlanCode: string | null = null;
      let filterOfferId: string | null = null;
      let filterStatuses: string[] | null = null;

      const chain: any = {
        select: () => chain,
        order: () => chain,
        limit: () => chain,
        eq: (col: string, val: any) => {
          if (col === "user_id") filterUserId = val;
          if (col === "status") filterStatus = val;
          if (col === "plan_code") filterPlanCode = val;
          if (col === "offer_id") filterOfferId = val;
          return chain;
        },
        in: (_col: string, vals: string[]) => {
          filterStatuses = vals;
          return chain;
        },
        // The offer lookup awaits a list instead of asking for one row.
        then: (resolve: any, reject: any) => {
          const rows = orders.filter(
            (o) =>
              o.user_id === filterUserId &&
              o.plan_code === filterPlanCode &&
              o.offer_id === filterOfferId &&
              (filterStatuses || []).includes(o.status)
          );
          const answer = opts.offerReadFails ? { data: null, error: { message: "read failed" } } : { data: rows, error: null };
          return Promise.resolve(answer).then(resolve, reject);
        },
        maybeSingle: async () => {
          if (table === "subscriptions") {
            return { data: sub ? { ...sub } : null, error: null };
          }
          if (table === "payment_orders") {
            const match = orders.find((o) => {
              if (filterUserId && o.user_id !== filterUserId) return false;
              if (filterStatus && o.status !== filterStatus) return false;
              if (filterPlanCode && o.plan_code !== filterPlanCode) return false;
              return true;
            });
            return { data: match || null, error: null };
          }
          return { data: null, error: null };
        },
        insert: async (row: any) => {
          if (table === "payment_orders" && opts.insertConflict) {
            if (opts.raceOrder) orders.push({ ...opts.raceOrder });
            return { error: { code: "23505", message: "duplicate key value violates unique constraint" } };
          }
          if (table === "payment_orders") {
            orders.push({ ...row, id: `po_${Date.now()}` });
          } else if (table === "subscriptions") {
            sub = { ...row, id: `sub_db_${Date.now()}` };
          }
          return { error: null };
        },
        update: (updates: any) => {
          const filters: Record<string, any> = {};
          const q: any = {
            eq: (col: string, val: any) => {
              filters[col] = val;
              return q;
            },
            select: () => q,
            then: (resolve: any, reject: any) => {
              if (table === "payment_orders" && opts.failOrderUpdate) {
                return Promise.resolve({ error: { message: "write failed" } }).then(resolve, reject);
              }
              if (table === "subscriptions" && sub) {
                sub = { ...sub, ...updates };
              }
              const affected: any[] = [];
              if (table === "payment_orders") {
                // concurrentPaid: another request marks the row paid just before this update runs
                if (opts.concurrentPaid) orders.forEach((o) => (o.status = "paid"));
                orders.forEach((o, i) => {
                  if (Object.entries(filters).every(([k, v]) => o[k] === v)) {
                    orders[i] = { ...o, ...updates };
                    affected.push({ id: o.id });
                  }
                });
              }
              return Promise.resolve({ data: affected, error: null }).then(resolve, reject);
            },
          };
          return q;
        },
      };
      return chain;
    },
    _getSub: () => sub,
    _getOrders: () => orders,
    _getRpcCalls: () => rpcCalls,
    rpc: async (fn: string, args: any) => {
      rpcCalls.push({ fn, args });
      // The wheel offer lives behind get_pricing_offer; a cell that needs one passes it in.
      if (fn === "get_pricing_offer") return { data: opts.offer ?? null, error: null };
      const order = orders.find((o) => o.provider_order_id === args.p_razorpay_subscription_id);
      if (order) order.status = "paid";
      return { data: { success: true, is_pro: true, payment_id: args.p_payment_id }, error: null };
    },
  };

  return mockClient;
}

describe("Auto-Renew Subscription Route & Handlers (Flat Rs 799)", () => {
  const originalEnv = { ...process.env };
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.RAZORPAY_MODE = "test";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_fixture_key_123456";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_fixture_secret_abcdef";
    process.env.RAZORPAY_AUTORENEW_PLAN_MONTHLY = "plan_monthly_rzp_499";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("Feature flag gating", () => {
    it("returns 503 AUTORENEW_DISABLED when NEXT_PUBLIC_AUTORENEW_ENABLED !== 'true'", async () => {
      process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.code).toBe("AUTORENEW_DISABLED");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("returns 503 BILLING_DISABLED when NEXT_PUBLIC_BILLING_ENABLED !== 'true'", async () => {
      process.env.NEXT_PUBLIC_BILLING_ENABLED = "false";
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.code).toBe("BILLING_DISABLED");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("client gateway and checkout orchestrator fail closed without network when flag is off", async () => {
      process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
      const gatewayError = vi.fn();
      await openGatewaySubscription({ planCode: "monthly", consent: validConsent, authToken: "tok", onError: gatewayError });
      expect(gatewayError).toHaveBeenCalledWith(
        expect.objectContaining({ message: expect.stringContaining("Auto-renew subscriptions are currently disabled") })
      );

      const checkoutError = vi.fn();
      const onStart = vi.fn();
      await openCheckoutSubscription({ planCode: "monthly", consent: validConsent, onError: checkoutError, onStart });
      expect(checkoutError).toHaveBeenCalledWith(expect.stringContaining("Auto-renew subscriptions are currently disabled"));
      expect(onStart).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    });
  });

  describe("Authentication and Ban checking", () => {
    it("returns 401 when Authorization header is missing", async () => {
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(401);
    });

    it("returns 401 when token is invalid", async () => {
      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer invalid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(401);
    });

    it("returns 403 USER_BLOCKED when user is suspended", async () => {
      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: true }),
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(403);
      const json = await res.json();
      expect(json.code).toBe("USER_BLOCKED");
    });
  });

  describe("Consent validation (Blocker 2)", () => {
    it("rejects request without consent with 400 CONSENT_REQUIRED", async () => {
      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly" }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe("CONSENT_REQUIRED");
    });

    it("rejects request with consent.agreed = false with 400 CONSENT_REQUIRED", async () => {
      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({
          planCode: "monthly",
          consent: { agreed: false, version: "2026-11-autorenew-v1", timestamp: new Date().toISOString() },
        }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe("CONSENT_REQUIRED");
    });

    it("rejects request with invalid consent timestamp with 400 INVALID_CONSENT_TIMESTAMP", async () => {
      const mockDb = createMockSupabase();
      const futureTimestamp = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({
          planCode: "monthly",
          consent: { agreed: true, version: "2026-11-autorenew-v1", timestamp: futureTimestamp },
        }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.code).toBe("INVALID_CONSENT_TIMESTAMP");
    });
  });

  describe("Plan validation & Server configuration (Blocker 4)", () => {
    it("rejects plans outside weekly/monthly/quarterly with 400 UNSUPPORTED_PLAN", async () => {
      const mockDb = createMockSupabase();
      for (const invalidPlan of ["annual", "lifetime", "addon_30"]) {
        const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode: invalidPlan, consent: validConsent }),
        });
        (req as any).__testDeps = {
          getSupabaseAdmin: () => mockDb,
          verifyUserNotBanned: async () => ({ isBlocked: false }),
        };
        const res = await nextSubscriptionPOST(req);
        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.code).toBe("UNSUPPORTED_PLAN");
      }
    });

    it("returns 503 PLAN_NOT_CONFIGURED when RAZORPAY_AUTORENEW_PLAN_MONTHLY is missing", async () => {
      delete process.env.RAZORPAY_AUTORENEW_PLAN_MONTHLY;
      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.code).toBe("PLAN_NOT_CONFIGURED");
    });

    it("returns 502 PLAN_FETCH_FAILED when Razorpay plan API returns non-2xx", async () => {
      fetchSpy.mockImplementation(async (url: any) => {
        if (String(url).includes("/plans/")) {
          return new Response(JSON.stringify({ error: { description: "Plan not found" } }), {
            status: 404,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response("{}", { status: 500 });
      });

      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(502);
      const json = await res.json();
      expect(json.code).toBe("PLAN_FETCH_FAILED");
    });

    it("returns 502 INVALID_PLAN_AMOUNT when plan amount is not 79900", async () => {
      fetchSpy.mockImplementation(async (url: any) => {
        if (String(url).includes("/plans/")) {
          return new Response(
            JSON.stringify({
              id: "plan_monthly_rzp_499",
              entity: "plan",
              interval: 1,
              period: "monthly",
              item: { amount: 39900, currency: "INR" },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response("{}", { status: 500 });
      });

      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };
      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(502);
      const json = await res.json();
      expect(json.code).toBe("INVALID_PLAN_AMOUNT");
    });
  });

  describe("Subscription creation with durable consent (Next.js & Netlify)", () => {
    it("successfully creates flat Rs 799 Razorpay subscription and stores consent durably", async () => {
      let rzpPayload: any = null;
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes("/plans/")) {
          return new Response(JSON.stringify(validPlanResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        rzpPayload = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            id: "sub_rzp_monthly_499",
            entity: "subscription",
            plan_id: rzpPayload.plan_id,
            status: "created",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const mockDb = createMockSupabase();
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };

      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.subscriptionId).toBe("sub_rzp_monthly_499");
      expect(json.planCode).toBe("monthly");
      expect(rzpPayload.plan_id).toBe("plan_monthly_rzp_499");
      expect(rzpPayload.total_count).toBe(12);

      const orders = mockDb._getOrders();
      expect(orders.length).toBe(1);
      expect(orders[0].provider_order_id).toBe("sub_rzp_monthly_499");
      expect(orders[0].amount_paise).toBe(79900);
      expect(orders[0].plan_code).toBe("monthly");
      expect(orders[0].metadata?.consent?.agreed).toBe(true);
      expect(orders[0].metadata?.consent?.version).toBe("2026-11-autorenew-v1");
    });

    /* The unset case (30 Dec 2026): `offer_id` must be ABSENT from the create body, not present as an empty string.
       A refactor to an unconditional `offer_id: ""` would ship a field Razorpay has to reject, and nothing else in
       the suite would notice. The companion cell below sets the variable, so this one cannot be satisfied by
       deleting the feature. */
    const createPayloadWithOfferEnv = async () => {
      let payload: any = null;
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        if (String(url).includes("/plans/")) {
          return new Response(JSON.stringify(validPlanResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        payload = JSON.parse(init.body);
        return new Response(JSON.stringify({ id: "sub_offer_probe", entity: "subscription", plan_id: payload.plan_id, status: "created" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      });
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => createMockSupabase(),
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };
      const res = await nextSubscriptionPOST(req);
      return { status: res.status, payload };
    };

    it("omits offer_id entirely when RAZORPAY_AUTORENEW_OFFER_ID is unset", async () => {
      const previous = process.env.RAZORPAY_AUTORENEW_OFFER_ID;
      delete process.env.RAZORPAY_AUTORENEW_OFFER_ID;
      try {
        const { status, payload } = await createPayloadWithOfferEnv();
        expect(status).toBe(200);
        expect(payload).not.toBeNull();
        expect("offer_id" in payload).toBe(false);
      } finally {
        if (previous === undefined) delete process.env.RAZORPAY_AUTORENEW_OFFER_ID;
        else process.env.RAZORPAY_AUTORENEW_OFFER_ID = previous;
      }
    });

    it("sends offer_id when RAZORPAY_AUTORENEW_OFFER_ID is set", async () => {
      const previous = process.env.RAZORPAY_AUTORENEW_OFFER_ID;
      process.env.RAZORPAY_AUTORENEW_OFFER_ID = "offer_probe_1";
      try {
        const { status, payload } = await createPayloadWithOfferEnv();
        expect(status).toBe(200);
        expect(payload?.offer_id).toBe("offer_probe_1");
      } finally {
        if (previous === undefined) delete process.env.RAZORPAY_AUTORENEW_OFFER_ID;
        else process.env.RAZORPAY_AUTORENEW_OFFER_ID = previous;
      }
    });

    it("creates flat Rs 799 subscription identically on Netlify function handler", async () => {
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes("/plans/")) {
          return new Response(JSON.stringify(validPlanResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            id: "sub_netlify_monthly_499",
            entity: "subscription",
            plan_id: body.plan_id,
            status: "created",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const mockDb = createMockSupabase();
      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });

      const res = await handler({
        httpMethod: "POST",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });

      expect(res.statusCode).toBe(200);
      const body = JSON.parse(res.body);
      expect(body.subscriptionId).toBe("sub_netlify_monthly_499");
      expect(body.planCode).toBe("monthly");
    });

    describe.each([
      { planCode: "weekly", envVar: "RAZORPAY_AUTORENEW_PLAN_WEEKLY", planId: "plan_weekly_rzp_399", period: "weekly", interval: 1, amount: 49900, totalCount: 52 },
      { planCode: "quarterly", envVar: "RAZORPAY_AUTORENEW_PLAN_QUARTERLY", planId: "plan_quarterly_rzp_2199", period: "monthly", interval: 3, amount: 179900, totalCount: 4 },
    ])("$planCode auto-renew", ({ planCode, envVar, planId, period, interval, amount, totalCount }) => {
      const planResponse = { id: planId, entity: "plan", period, interval, item: { amount, currency: "INR" } };

      const mockGateway = () => {
        const calls: { url: string; body: any }[] = [];
        fetchSpy.mockImplementation(async (url: any, init: any) => {
          const urlStr = String(url);
          calls.push({ url: urlStr, body: init?.body ? JSON.parse(init.body) : null });
          if (urlStr.includes("/plans/")) {
            return new Response(JSON.stringify(planResponse), { status: 200 });
          }
          return new Response(JSON.stringify({ id: `sub_rzp_${planCode}`, plan_id: planId, status: "created" }), { status: 200 });
        });
        return calls;
      };

      beforeEach(() => {
        process.env[envVar] = planId;
      });

      it("Next.js route creates the subscription with its own plan id, amount and one-year cap", async () => {
        const calls = mockGateway();
        const mockDb = createMockSupabase();
        const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode, consent: validConsent }),
        });
        (req as any).__testDeps = {
          getSupabaseAdmin: () => mockDb,
          verifyUserNotBanned: async () => ({ isBlocked: false }),
          fetchFn: fetchSpy,
        };

        const res = await nextSubscriptionPOST(req);
        expect(res.status).toBe(200);
        expect((await res.json()).planCode).toBe(planCode);
        expect(calls[0].url).toContain(`/plans/${planId}`);
        const createCall = calls.find((c) => c.url.endsWith("/v1/subscriptions"));
        expect(createCall?.body.plan_id).toBe(planId);
        expect(createCall?.body.total_count).toBe(totalCount);
        expect(createCall?.body.notes.plan_code).toBe(planCode);
        const [order] = mockDb._getOrders();
        expect(order.plan_code).toBe(planCode);
        expect(order.amount_paise).toBe(amount);
      });

      it("Netlify handler creates the same subscription", async () => {
        const calls = mockGateway();
        const handler = createNetlifySubscriptionHandler({
          getSupabaseAdmin: () => createMockSupabase(),
          verifyUserNotBanned: async () => ({ isBlocked: false }),
          fetchFn: fetchSpy,
        });
        const res = await handler({
          httpMethod: "POST",
          headers: { authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode, consent: validConsent }),
        });
        expect(res.statusCode).toBe(200);
        const createCall = calls.find((c) => c.url.endsWith("/v1/subscriptions"));
        expect(createCall?.body.plan_id).toBe(planId);
        expect(createCall?.body.total_count).toBe(totalCount);
      });

      it(`returns 503 PLAN_NOT_CONFIGURED when ${envVar} is missing`, async () => {
        delete process.env[envVar];
        const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode, consent: validConsent }),
        });
        (req as any).__testDeps = {
          getSupabaseAdmin: () => createMockSupabase(),
          verifyUserNotBanned: async () => ({ isBlocked: false }),
          fetchFn: fetchSpy,
        };
        const res = await nextSubscriptionPOST(req);
        expect(res.status).toBe(503);
        expect((await res.json()).code).toBe("PLAN_NOT_CONFIGURED");
        expect(fetchSpy).not.toHaveBeenCalled();
      });

      it("refuses a Razorpay plan whose amount does not match this plan's price", async () => {
        fetchSpy.mockImplementation(async () =>
          new Response(JSON.stringify({ ...planResponse, item: { amount: 79900, currency: "INR" } }), { status: 200 })
        );
        const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode, consent: validConsent }),
        });
        (req as any).__testDeps = {
          getSupabaseAdmin: () => createMockSupabase(),
          verifyUserNotBanned: async () => ({ isBlocked: false }),
          fetchFn: fetchSpy,
        };
        const res = await nextSubscriptionPOST(req);
        expect(res.status).toBe(502);
        expect((await res.json()).code).toBe("INVALID_PLAN_AMOUNT");
        expect(fetchSpy).toHaveBeenCalledTimes(1);
      });
    });

    it("Netlify handler rejects request without consent before calling Razorpay", async () => {
      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => createMockSupabase(),
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });
      const res = await handler({
        httpMethod: "POST",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly" }),
      });
      expect(res.statusCode).toBe(400);
      expect(JSON.parse(res.body).code).toBe("CONSENT_REQUIRED");
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    /* The Netlify handler cannot price a wheel offer: it has no discounted plan id and no amount record, so serving
       that request would charge 799 on a page that showed 479 and record 799 as the consented amount. Both of these
       cells exist because that is a wrong charge, not a wrong message. */
    it("Netlify handler refuses a checkout that carries an offerId", async () => {
      const mockDb = createMockSupabase();
      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });
      const res = await handler({
        httpMethod: "POST",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({
          planCode: "monthly",
          consent: { ...validConsent, recurring_paise: 47900 },
          offerId: "11111111-2222-3333-4444-555555555555",
        }),
      });
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).code).toBe("OFFER_NOT_SUPPORTED");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockDb._getOrders()).toHaveLength(0);
    });

    it("Netlify handler refuses a stated amount that is not the amount it charges", async () => {
      const mockDb = createMockSupabase();
      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });
      const res = await handler({
        httpMethod: "POST",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 } }),
      });
      expect(res.statusCode).toBe(409);
      expect(JSON.parse(res.body).code).toBe("CONSENT_AMOUNT_MISMATCH");
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(mockDb._getOrders()).toHaveLength(0);
    });

    it("Netlify handler with no stated amount records the amount it actually charges", async () => {
      // The old page states nothing, so the box above it named the plan price and that is what this handler charges.
      // The record has to say the same number as the charge, never a page figure it never checked.
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        const urlStr = String(url);
        if (urlStr.includes("/plans/")) {
          return new Response(JSON.stringify(validPlanResponse), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        const body = JSON.parse(init.body);
        return new Response(
          JSON.stringify({ id: "sub_netlify_unstated", entity: "subscription", plan_id: body.plan_id, status: "created" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });
      const mockDb = createMockSupabase();
      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });
      const res = await handler({
        httpMethod: "POST",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      expect(res.statusCode).toBe(200);
      const [order] = mockDb._getOrders();
      expect(order.amount_paise).toBe(79900);
      expect(order.metadata.consent.recurring_paise).toBe(79900);
    });
  });

  describe("One pending mandate per user across plans (Next.js & Netlify)", () => {
    const plans: Record<string, any> = {
      plan_w: { period: "weekly", interval: 1, item: { amount: 49900, currency: "INR" } },
      plan_m: { period: "monthly", interval: 1, item: { amount: 79900, currency: "INR" } },
      plan_q: { period: "monthly", interval: 3, item: { amount: 179900, currency: "INR" } },
    };
    let created: any[] = [];
    let cancelled: string[] = [];
    // Razorpay-side state of existing mandates, and whether Razorpay answers state/cancel calls
    let providerState: Record<string, { status: string; paid_count?: number }> = {};
    let providerInvoices: Record<string, any[]> = {};
    let providerDown = false;
    let cancelFails = false;

    beforeEach(() => {
      process.env.RAZORPAY_AUTORENEW_PLAN_WEEKLY = "plan_w";
      process.env.RAZORPAY_AUTORENEW_PLAN_MONTHLY = "plan_m";
      process.env.RAZORPAY_AUTORENEW_PLAN_QUARTERLY = "plan_q";
      created = [];
      cancelled = [];
      providerState = {};
      providerInvoices = {};
      providerDown = false;
      cancelFails = false;
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        const u = String(url);
        const plan = u.match(/\/plans\/(\w+)$/)?.[1];
        if (plan) return new Response(JSON.stringify(plans[plan]), { status: 200 });
        if (providerDown) return new Response(JSON.stringify({ error: "unavailable" }), { status: 503 });
        const cancel = u.match(/\/subscriptions\/(\w+)\/cancel$/)?.[1];
        if (cancel) {
          if (cancelFails) return new Response(JSON.stringify({ error: { description: "cannot cancel" } }), { status: 400 });
          cancelled.push(cancel);
          providerState[cancel] = { status: "cancelled", paid_count: 0 };
          return new Response(JSON.stringify({ id: cancel, status: "cancelled" }), { status: 200 });
        }
        const invoicesFor = u.match(/\/invoices\?subscription_id=(\w+)$/)?.[1];
        if (invoicesFor) return new Response(JSON.stringify({ items: providerInvoices[invoicesFor] || [] }), { status: 200 });
        const stateOf = u.match(/\/subscriptions\/(\w+)$/)?.[1];
        if (stateOf) return new Response(JSON.stringify({ id: stateOf, ...(providerState[stateOf] || { status: "created", paid_count: 0 }) }), { status: 200 });
        const body = JSON.parse(init.body);
        created.push(body);
        return new Response(JSON.stringify({ id: `sub_new_${created.length}`, plan_id: body.plan_id, status: "created" }), { status: 200 });
      });
    });

    const pending = (planCode: string, extra: any = {}) => ({
      id: `po_${planCode}`,
      user_id: mockUser.id,
      provider: "razorpay",
      provider_order_id: `sub_pending_${planCode}`,
      plan_code: planCode,
      status: "created",
      mode: "test",
      // A pending sub_ order always carries the amount it was created to charge: it is the price evidence for a row
      // written before plan ids existed.
      amount_paise: plans[`plan_${planCode[0]}`]?.item.amount,
      created_at: new Date().toISOString(),
      metadata: { expire_by: Math.floor(Date.now() / 1000) + 20 * 60 },
      ...extra,
    });

    const routes = {
      "Next.js": async (mockDb: any, planCode: string) => {
        const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode, consent: validConsent }),
        });
        (req as any).__testDeps = { getSupabaseAdmin: () => mockDb, verifyUserNotBanned: async () => ({ isBlocked: false }), fetchFn: fetchSpy };
        const res = await nextSubscriptionPOST(req);
        return { status: res.status, body: await res.json() };
      },
      Netlify: async (mockDb: any, planCode: string) => {
        const handler = createNetlifySubscriptionHandler({
          getSupabaseAdmin: () => mockDb,
          verifyUserNotBanned: async () => ({ isBlocked: false }),
          fetchFn: fetchSpy,
        });
        const res = await handler({
          httpMethod: "POST",
          headers: { authorization: "Bearer valid-token" },
          body: JSON.stringify({ planCode, consent: validConsent }),
        });
        return { status: res.statusCode, body: JSON.parse(res.body) };
      },
    };

    for (const [platform, call] of Object.entries(routes)) {
      for (const [first, second] of [["weekly", "quarterly"], ["quarterly", "weekly"]]) {
        it(`${platform}: ${first} then ${second} refuses the second with 409 and creates one mandate`, async () => {
          const mockDb = createMockSupabase();
          const a = await call(mockDb, first);
          const b = await call(mockDb, second);
          expect(a.status).toBe(200);
          expect(b.status).toBe(409);
          expect(b.body.code).toBe("PENDING_SUBSCRIPTION_OTHER_PLAN");
          expect(b.body.subscriptionId).toBeUndefined();
          expect(created).toHaveLength(1);
          expect(mockDb._getOrders().map((o: any) => o.plan_code)).toEqual([first]);
        });
      }

      it(`${platform}: same-plan retry reuses the pending mandate`, async () => {
        const mockDb = createMockSupabase();
        const a = await call(mockDb, "quarterly");
        const b = await call(mockDb, "quarterly");
        expect(b.status).toBe(200);
        expect(b.body).toMatchObject({ reused: true, subscriptionId: a.body.subscriptionId, planCode: "quarterly" });
        expect(created).toHaveLength(1);
      });

      const pastWindow = () => pending("weekly", { metadata: { expire_by: Math.floor(Date.now() / 1000) - 5 * 60 } });

      it(`${platform}: new mandates carry expire_by; past it, the slot is freed only after Razorpay confirms the mandate expired`, async () => {
        providerState.sub_pending_weekly = { status: "expired", paid_count: 0 };
        const mockDb = createMockSupabase(null, { orders: [pastWindow()] });
        const res = await call(mockDb, "quarterly");
        expect(res.status).toBe(200);
        expect(mockDb._getOrders()[0].status).toBe("expired");
        expect(cancelled).toEqual([]);
        const expireBy = created[0].expire_by;
        expect(expireBy).toBeGreaterThan(Date.now() / 1000 + 25 * 60);
        expect(expireBy).toBeLessThanOrEqual(Date.now() / 1000 + 30 * 60);
        expect(mockDb._getOrders()[1].metadata.expire_by).toBe(expireBy);
      });

      const legacyStale = () => pending("monthly", { metadata: {}, created_at: new Date(Date.now() - 40 * 60 * 1000).toISOString() });

      it(`${platform}: a stale #670 mandate still 'created' at Razorpay is cancelled there before its slot is freed`, async () => {
        const mockDb = createMockSupabase(null, { orders: [legacyStale()] });
        const res = await call(mockDb, "weekly");
        expect(res.status).toBe(200);
        expect(cancelled).toEqual(["sub_pending_monthly"]);
        expect(mockDb._getOrders()[0].status).toBe("expired");
      });

      for (const [label, makeOrder] of [["legacy", legacyStale], ["past expire_by", pastWindow]] as const) {
        it(`${platform}: ${label}: Razorpay unreachable keeps the slot pending and refuses the new plan`, async () => {
          providerDown = true;
          const mockDb = createMockSupabase(null, { orders: [makeOrder()] });
          const res = await call(mockDb, "quarterly");
          expect(res.status).toBe(503);
          expect(res.body.code).toBe("PENDING_MANDATE_UNVERIFIED");
          expect(mockDb._getOrders()[0].status).toBe("created");
          expect(created).toHaveLength(0);
        });

        it(`${platform}: ${label}: Razorpay refuses the cancel and still says 'created': slot kept, new plan refused`, async () => {
          cancelFails = true;
          const mockDb = createMockSupabase(null, { orders: [makeOrder()] });
          const res = await call(mockDb, "quarterly");
          expect(res.status).toBe(503);
          expect(mockDb._getOrders()[0].status).toBe("created");
          expect(created).toHaveLength(0);
        });
      }

      it(`${platform}: past expire_by but already paid at Razorpay: reconciled (access granted), never freed or refunded`, async () => {
        providerState.sub_pending_weekly = { status: "active", paid_count: 1 };
        providerInvoices.sub_pending_weekly = [{ status: "paid", payment_id: "pay_late_weekly", amount_paid: 39900, paid_at: 1_800_000_000 }];
        const mockDb = createMockSupabase(null, { orders: [pastWindow()] });
        const res = await call(mockDb, "quarterly");
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("PENDING_MANDATE_RECONCILED");
        expect(mockDb._getRpcCalls()).toEqual([
          {
            fn: "fulfil_subscription_renewal",
            args: expect.objectContaining({ p_razorpay_subscription_id: "sub_pending_weekly", p_payment_id: "pay_late_weekly", p_amount_paise: 39900 }),
          },
        ]);
        expect(mockDb._getOrders()[0].status).toBe("paid");
        expect(cancelled).toEqual([]);
        expect(created).toHaveLength(0);
      });

      it(`${platform}: past expire_by but authorised and not yet charged: slot kept, 409`, async () => {
        providerState.sub_pending_weekly = { status: "authenticated", paid_count: 0 };
        const mockDb = createMockSupabase(null, { orders: [pastWindow()] });
        const res = await call(mockDb, "quarterly");
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("SUBSCRIPTION_ALREADY_AUTHORIZED");
        expect(mockDb._getOrders()[0].status).toBe("created");
        expect(cancelled).toEqual([]);
      });

      it(`${platform}: the pending row turns paid concurrently: zero rows expired, no replacement mandate`, async () => {
        providerState.sub_pending_weekly = { status: "expired", paid_count: 0 };
        const mockDb = createMockSupabase(null, { orders: [pastWindow()], concurrentPaid: true });
        const res = await call(mockDb, "quarterly");
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("PENDING_MANDATE_STATE_CHANGED");
        expect(mockDb._getOrders()[0].status).toBe("paid");
        expect(created).toHaveLength(0);
      });

      it(`${platform}: 23505 race with another plan's mandate returns 409, never that mandate, and cancels the orphan`, async () => {
        const mockDb = createMockSupabase(null, { insertConflict: true, raceOrder: pending("weekly") });
        const res = await call(mockDb, "quarterly");
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("PENDING_SUBSCRIPTION_EXISTS");
        expect(res.body.subscriptionId).toBeUndefined();
        expect(cancelled).toEqual(["sub_new_1"]);
      });

      it(`${platform}: 23505 race with a same-plan mandate in the other key mode is not reused`, async () => {
        const mockDb = createMockSupabase(null, { insertConflict: true, raceOrder: pending("quarterly", { mode: "live" }) });
        const res = await call(mockDb, "quarterly");
        expect(res.status).toBe(409);
        expect(res.body.subscriptionId).toBeUndefined();
      });

      it(`${platform}: a bound mandate in grace (still retrying charges) blocks a new plan`, async () => {
        const mockDb = createMockSupabase({
          user_id: mockUser.id,
          subscription_id: "sub_bound_grace",
          status: "in_grace_period",
          current_period_end: new Date(Date.now() - 86400 * 1000).toISOString(),
        });
        const res = await call(mockDb, "weekly");
        expect(res.status).toBe(409);
        expect(res.body.code).toBe("ACTIVE_SUBSCRIPTION_EXISTS");
        expect(created).toHaveLength(0);
      });
    }
  });

  describe("Consent persisted on reused pending orders", () => {
    const legacyOrder = (minutesAgo: number, metadata: any = { source: "legacy" }) => ({
      user_id: mockUser.id,
      provider: "razorpay",
      provider_order_id: "sub_legacy_pending_1",
      plan_code: "monthly",
      status: "created",
      mode: "test",
      // A pending sub_ order always carries the amount it was created to charge; it is what judges a row written
      // before plan ids existed.
      amount_paise: 79900,
      created_at: new Date(Date.now() - minutesAgo * 60 * 1000).toISOString(),
      metadata,
    });

    const mockGateway = () =>
      fetchSpy.mockImplementation(async (url: any, init: any) =>
        String(url).includes("/plans/")
          ? new Response(JSON.stringify(validPlanResponse), { status: 200 })
          : new Response(JSON.stringify({ id: "sub_fresh_new", plan_id: JSON.parse(init.body).plan_id, status: "created" }), { status: 200 })
      );

    const callNext = async (mockDb: any) => {
      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };
      const res = await nextSubscriptionPOST(req);
      return { status: res.status, body: await res.json() };
    };

    const callNetlify = async (mockDb: any) => {
      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });
      const res = await handler({
        httpMethod: "POST",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({ planCode: "monthly", consent: validConsent }),
      });
      return { status: res.statusCode, body: JSON.parse(res.body) };
    };

    for (const [platform, call] of [["Next.js", callNext], ["Netlify", callNetlify]] as const) {
      it(`${platform}: recent legacy pending order without consent gets this request's consent merged before reuse`, async () => {
        mockGateway();
        const mockDb = createMockSupabase(null, { orders: [legacyOrder(2)] });
        const { status, body } = await call(mockDb);
        expect(status).toBe(200);
        expect(body.reused).toBe(true);
        expect(body.subscriptionId).toBe("sub_legacy_pending_1");
        const saved = mockDb._getOrders()[0].metadata;
        expect(saved.source).toBe("legacy");
        expect(saved.consent).toMatchObject({ agreed: true, version: validConsent.version });
      });

      it(`${platform}: uniqueness-race reuse writes consent onto the existing pending order`, async () => {
        mockGateway();
        // Invisible to the pre-check; another instance inserts it first, so only the race path can return it
        const mockDb = createMockSupabase(null, { insertConflict: true, raceOrder: legacyOrder(0) });
        const { status, body } = await call(mockDb);
        expect(status).toBe(200);
        expect(body.reused).toBe(true);
        expect(body.subscriptionId).toBe("sub_legacy_pending_1");
        const saved = mockDb._getOrders()[0].metadata;
        expect(saved.source).toBe("legacy");
        expect(saved.consent).toMatchObject({ agreed: true, version: validConsent.version });
      });

      it(`${platform}: fails closed when consent cannot be written on reuse (recent and race paths)`, async () => {
        mockGateway();
        const recent = await call(createMockSupabase(null, { orders: [legacyOrder(2)], failOrderUpdate: true }));
        expect(recent.status).toBe(500);
        expect(recent.body.code).toBe("CONSENT_RECORD_FAILED");
        const race = await call(
          createMockSupabase(null, { insertConflict: true, raceOrder: legacyOrder(0), failOrderUpdate: true })
        );
        expect(race.status).toBe(500);
        expect(race.body.code).toBe("CONSENT_RECORD_FAILED");
      });

      it(`${platform}: a consent that states no amount is kept beside the priced one, not left as the current record`, async () => {
        // A consent is a statement about a price. The stored record states none, and this checkout charges 799, so
        // the record the buyer has just given becomes the current one and the earlier record is kept beside it -
        // never dropped, and never left standing for a price it does not mention.
        mockGateway();
        const original = { agreed: true, version: "2026-10-original", timestamp: "2026-11-19T00:00:00.000Z" };
        const mockDb = createMockSupabase(null, { orders: [legacyOrder(2, { consent: original })] });
        const { status } = await call(mockDb);
        expect(status).toBe(200);
        const meta = mockDb._getOrders()[0].metadata;
        expect(meta.consent.recurring_paise).toBe(79900);
        expect(meta.consent.version).toBe(validConsent.version);
        expect(meta.consent_history).toEqual([original]);
      });
    }
  });

  describe("Fail-closed subscription cancellation (Blocker 1)", () => {
    it("fails closed with 502 on non-2xx from Razorpay cancel API without updating DB (Next.js)", async () => {
      fetchSpy.mockImplementation(async () => {
        return new Response(
          JSON.stringify({ error: { description: "Subscription is in invalid state" } }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      });

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ action: "cancel" }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };

      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(502);
      const json = await res.json();
      expect(json.code).toBe("RAZORPAY_CANCEL_FAILED");
      expect(mockDb._getSub().cancel_at_period_end).toBe(false); // Retriable
    });

    it("fails closed with 504 on gateway timeout without updating DB (Next.js)", async () => {
      fetchSpy.mockImplementation(async () => {
        const err = new Error("AbortError");
        err.name = "AbortError";
        throw err;
      });

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ action: "cancel" }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };

      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(504);
      const json = await res.json();
      expect(json.code).toBe("GATEWAY_TIMEOUT");
      expect(mockDb._getSub().cancel_at_period_end).toBe(false); // Retriable
    });

    it("fails closed with 503 on missing credentials without updating DB (Next.js)", async () => {
      delete process.env.RAZORPAY_KEY_SECRET;

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ action: "cancel" }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };

      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(503);
      const json = await res.json();
      expect(json.code).toBe("RAZORPAY_CONFIG_ERROR");
      expect(mockDb._getSub().cancel_at_period_end).toBe(false); // Retriable
    });

    it("fails closed on non-2xx on Netlify function handler (Netlify)", async () => {
      fetchSpy.mockImplementation(async () => {
        return new Response(
          JSON.stringify({ error: { description: "Subscription is cancelled" } }),
          { status: 400, headers: { "Content-Type": "application/json" } }
        );
      });

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });

      const res = await handler({
        httpMethod: "DELETE",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({}),
      });

      expect(res.statusCode).toBe(502);
      expect(mockDb._getSub().cancel_at_period_end).toBe(false);
    });

    it("fails closed on timeout on Netlify function handler (Netlify)", async () => {
      fetchSpy.mockImplementation(async () => {
        const err = new Error("AbortError");
        err.name = "AbortError";
        throw err;
      });

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });

      const res = await handler({
        httpMethod: "DELETE",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({}),
      });

      expect(res.statusCode).toBe(504);
      expect(mockDb._getSub().cancel_at_period_end).toBe(false);
    });

    it("fails closed on missing credentials on Netlify function handler (Netlify)", async () => {
      delete process.env.RAZORPAY_KEY_SECRET;

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const handler = createNetlifySubscriptionHandler({
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      });

      const res = await handler({
        httpMethod: "DELETE",
        headers: { authorization: "Bearer valid-token" },
        body: JSON.stringify({}),
      });

      expect(res.statusCode).toBe(503);
      expect(mockDb._getSub().cancel_at_period_end).toBe(false);
    });

    it("cancels active subscription at cycle end only after Razorpay 200 confirmation (Next.js & Netlify)", async () => {
      let rzpCancelBody: any = null;
      fetchSpy.mockImplementation(async (url: any, init: any) => {
        rzpCancelBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({ id: "sub_rzp_active_123", status: "cancelled" }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      });

      const mockDb = createMockSupabase({
        user_id: mockUser.id,
        subscription_id: "sub_rzp_active_123",
        status: "active",
        cancel_at_period_end: false,
        current_period_end: new Date(Date.now() + 15 * 86400 * 1000).toISOString(),
      });

      const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
        body: JSON.stringify({ action: "cancel" }),
      });
      (req as any).__testDeps = {
        getSupabaseAdmin: () => mockDb,
        verifyUserNotBanned: async () => ({ isBlocked: false }),
        fetchFn: fetchSpy,
      };

      const res = await nextSubscriptionPOST(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.cancelAtPeriodEnd).toBe(true);
      expect(rzpCancelBody.cancel_at_cycle_end).toBe(1);
      expect(mockDb._getSub().cancel_at_period_end).toBe(true);
    });
  });
});

/**
 * A claimed wheel offer subscribes the buyer to the discounted Razorpay plan (owner, 30 Dec 2026): the discount is
 * the plan, so every renewal is charged the discounted amount. The route must never quietly fall back to the full
 * plan for a buyer who was shown a discount, and it must never charge a price the page did not show.
 */
describe("A claimed wheel offer picks the discounted plan", () => {
  const originalEnv = { ...process.env };
  const OFFER_ID = "8f1d6c1e-0d3a-4f2b-9c55-6a1f0e2d7b41";
  const discountedPlan = { id: "plan_UIHIrbNguJI3pj", entity: "plan", interval: 30, period: "daily", item: { id: "item_monthly_479", amount: 47900, currency: "INR" } };
  let fetchSpy: ReturnType<typeof vi.fn>;

  const offerRow = (percent = 40) => ({
    id: OFFER_ID,
    plan_code: "monthly",
    percent,
    issued_at: new Date(Date.now() - 60_000).toISOString(),
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    server_now: new Date().toISOString(),
    expired: false,
    consumed: false,
  });

  const planResponseFor = (url: string) => {
    if (url.includes("UIHIrbNguJI3pj")) return discountedPlan;
    return validPlanResponse;
  };

  const call = async (db: any, body: any) => {
    const req = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid-token" },
      body: JSON.stringify(body),
    });
    (req as any).__testDeps = { getSupabaseAdmin: () => db, verifyUserNotBanned: async () => ({ isBlocked: false }), fetchFn: fetchSpy };
    return nextSubscriptionPOST(req);
  };

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.RAZORPAY_MODE = "test";
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID = "rzp_test_fixture_key_123456";
    process.env.RAZORPAY_KEY_SECRET = "rzp_test_fixture_secret_abcdef";
    process.env.RAZORPAY_AUTORENEW_PLAN_MONTHLY = "plan_monthly_rzp_499";
    process.env.RAZORPAY_AUTORENEW_PLAN_MONTHLY_DISCOUNTED = "plan_UIHIrbNguJI3pj";
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "true";
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    fetchSpy = vi.fn(async (url: any, init: any) => {
      if (String(url).includes("/plans/")) {
        return new Response(JSON.stringify(planResponseFor(String(url))), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      const payload = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "sub_rzp_discount", entity: "subscription", plan_id: payload.plan_id, status: "created" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchSpy);
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("subscribes to the discounted plan, charges its amount, and records both the plan id and the amount", async () => {
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID });
    expect(res.status).toBe(200);

    const createCall = fetchSpy.mock.calls.find((c: any) => String(c[0]).includes("/subscriptions"));
    expect(JSON.parse(createCall![1].body).plan_id).toBe("plan_UIHIrbNguJI3pj");

    const orders = db._getOrders();
    expect(orders).toHaveLength(1);
    expect(orders[0].amount_paise).toBe(47900);
    expect(orders[0].metadata.razorpay_plan_id).toBe("plan_UIHIrbNguJI3pj");
    expect(orders[0].metadata.consent.recurring_paise).toBe(47900);
  });

  const wheelBody = { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID };
  const mandatesCreated = () => fetchSpy.mock.calls.filter((c: any) => String(c[0]).endsWith("/subscriptions")).length;

  it("links the order to the offer it spends, and a full-price order to none", async () => {
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    expect((await call(db, wheelBody)).status).toBe(200);
    expect(db._getOrders()[0].offer_id).toBe(OFFER_ID);

    const full = createMockSupabase();
    expect((await call(full, { planCode: "monthly", consent: validConsent })).status).toBe(200);
    expect("offer_id" in full._getOrders()[0]).toBe(false);
  });

  it("refuses a second purchase on an offer that already paid for one, before Razorpay is asked for a mandate", async () => {
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    expect((await call(db, wheelBody)).status).toBe(200);
    db._getOrders()[0].status = "paid";

    const again = await call(db, wheelBody);
    expect(again.status).toBe(409);
    expect((await again.json()).code).toBe("OFFER_USED");
    expect(mandatesCreated()).toBe(1);
    expect(db._getOrders()).toHaveLength(1);
  });

  it("refuses while a one-time order for the same offer is still open, before Razorpay is asked for a mandate", async () => {
    const open = { id: "po_1", user_id: mockUser.id, plan_code: "monthly", offer_id: OFFER_ID, status: "created", provider: "razorpay", provider_order_id: "order_1", mode: "test", amount_paise: 47900 };
    const db = createMockSupabase(undefined, { offer: offerRow(40), orders: [open] });
    const res = await call(db, wheelBody);
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("OFFER_ORDER_PENDING");
    expect(mandatesCreated()).toBe(0);
  });

  it("a failed offer read refuses the checkout instead of assuming the offer is unused", async () => {
    const db = createMockSupabase(undefined, { offer: offerRow(40), offerReadFails: true });
    const res = await call(db, wheelBody);
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("OFFER_UNAVAILABLE");
    expect(mandatesCreated()).toBe(0);
  });

  it("refuses instead of charging full price when the discounted plan is not configured", async () => {
    delete process.env.RAZORPAY_AUTORENEW_PLAN_MONTHLY_DISCOUNTED;
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID });
    expect(res.status).toBe(503);
    expect((await res.json()).code).toBe("OFFER_NOT_CONFIGURED");
    expect(db._getOrders()).toHaveLength(0);
    expect(fetchSpy.mock.calls.some((c: any) => String(c[0]).includes("/subscriptions"))).toBe(false);
  });

  it("refuses an offer the buyer does not hold", async () => {
    const db = createMockSupabase(undefined, { offer: null });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("OFFER_INVALID");
    expect(db._getOrders()).toHaveLength(0);
  });

  it("refuses when the page's amount is not the amount this plan charges", async () => {
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 79900 }, offerId: OFFER_ID });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CONSENT_AMOUNT_MISMATCH");
    expect(db._getOrders()).toHaveLength(0);
  });

  it("the discounted amounts are the owner's numbers, not the wheel's percentage", async () => {
    // The wheel displays 40%. The prices he chose are round numbers: 499 is 37.5% off 799. Nothing here may be
    // derived from the percentage, so this pins the map itself.
    const { AUTORENEW_PLANS } = await import("@/lib/billing/autorenewPlans");
    expect(AUTORENEW_PLANS.weekly.discountedAmountPaise).toBe(29900);
    expect(AUTORENEW_PLANS.monthly.discountedAmountPaise).toBe(47900);
    expect(AUTORENEW_PLANS.quarterly.discountedAmountPaise).toBe(107900);
    // Each discounted plan is its own env var, so the Razorpay lane can create the plans without a code change.
    expect(AUTORENEW_PLANS.monthly.discountedEnvVar).toBe("RAZORPAY_AUTORENEW_PLAN_MONTHLY_DISCOUNTED");
  });

  it("refuses a discounted checkout whose page states no amount at all", async () => {
    // The page showed a price; if the request does not say which, there is nothing to check it against.
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const res = await call(db, { planCode: "monthly", consent: validConsent, offerId: OFFER_ID });
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe("CONSENT_AMOUNT_MISMATCH");
    expect(db._getOrders()).toHaveLength(0);
  });

  it("accepts the discounted plan's daily 30 cadence, and still refuses a daily plan on the wrong interval", async () => {
    // The discounted plans are daily 7 / 30 / 90 (owner, 30 Dec 2026), not the monthly 1 the full price uses. The
    // accepted pair is per plan, and it stays a check: a plan whose interval does not match is refused, not charged.
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID });
    expect(res.status).toBe(200);

    fetchSpy.mockImplementation(async (url: any, init: any) => {
      const u = String(url);
      if (u.includes("/plans/")) {
        return new Response(JSON.stringify({ ...discountedPlan, interval: 15 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const payload = JSON.parse(init.body);
      return new Response(JSON.stringify({ id: "sub_wrong_cadence", plan_id: payload.plan_id, status: "created" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const wrong = await call(createMockSupabase(undefined, { offer: offerRow(40) }), {
      planCode: "monthly",
      consent: { ...validConsent, recurring_paise: 47900 },
      offerId: OFFER_ID,
    });
    expect(wrong.status).toBe(502);
    expect((await wrong.json()).code).toBe("INVALID_PLAN_INTERVAL");
  });

  it("cancels and refuses when Razorpay returns a subscription on another plan", async () => {
    // The last guard before checkout opens: the grant function only refuses access after the money is taken, so a
    // subscription that does not charge what the buyer was shown has to be cancelled here.
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const cancels: string[] = [];
    // What the route actually asked Razorpay to create. Without this the cell would only know that SOMETHING was
    // cancelled; with it, the refusal is tied to the plan the buyer was shown.
    const requestedPlans: string[] = [];
    fetchSpy.mockImplementation(async (url: any, init: any) => {
      const u = String(url);
      if (u.includes("/plans/")) {
        return new Response(JSON.stringify(planResponseFor(u)), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("/cancel")) {
        cancels.push(u);
        return new Response(JSON.stringify({ id: "sub_wrong", status: "cancelled" }), { status: 200 });
      }
      const payload = JSON.parse(init.body);
      requestedPlans.push(payload.plan_id);
      // A subscription created against the full-price plan, whatever we asked for.
      return new Response(JSON.stringify({ id: "sub_wrong", plan_id: "plan_monthly_rzp_499", status: "created" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID });
    expect(res.status).toBe(502);
    expect((await res.json()).code).toBe("SUBSCRIPTION_PLAN_MISMATCH");
    expect(cancels).toHaveLength(1);
    expect(requestedPlans).toEqual(["plan_UIHIrbNguJI3pj"]);
    expect(db._getOrders()).toHaveLength(0);
  });

  it("a create response that names no plan is unverifiable, not another plan", async () => {
    // Razorpay names the plan on a create. A response that does not is one this check cannot compare - and refusing on
    // absence turned a valid create into a 502 and preempted the one-pending-mandate 409 a second request must get.
    const db = createMockSupabase(undefined, { offer: offerRow(40) });
    const cancels: string[] = [];
    fetchSpy.mockImplementation(async (url: any) => {
      const u = String(url);
      if (u.includes("/plans/")) {
        return new Response(JSON.stringify(planResponseFor(u)), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      if (u.includes("/cancel")) {
        cancels.push(u);
        return new Response(JSON.stringify({ id: "sub_no_plan", status: "cancelled" }), { status: 200 });
      }
      return new Response(JSON.stringify({ id: "sub_no_plan", status: "created" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const res = await call(db, { planCode: "monthly", consent: { ...validConsent, recurring_paise: 47900 }, offerId: OFFER_ID });
    expect(res.status).toBe(200);
    expect(cancels).toHaveLength(0);
    const orders = db._getOrders();
    expect(orders).toHaveLength(1);
    expect(orders[0].amount_paise).toBe(47900);
  });

  it("a wheel checkout never carries the gateway offer, and a full-price one still does", async () => {
    process.env.RAZORPAY_AUTORENEW_OFFER_ID = "offer_probe_1";
    const sent = () => {
      const create = fetchSpy.mock.calls.filter((c: any) => String(c[0]).endsWith("/subscriptions")).pop();
      return JSON.parse(create![1].body);
    };

    const wheel = await call(createMockSupabase(undefined, { offer: offerRow(40) }), {
      planCode: "monthly",
      consent: { ...validConsent, recurring_paise: 47900 },
      offerId: OFFER_ID,
    });
    expect(wheel.status).toBe(200);
    expect(sent().plan_id).toBe("plan_UIHIrbNguJI3pj");
    expect("offer_id" in sent()).toBe(false);

    const full = await call(createMockSupabase(), { planCode: "monthly", consent: validConsent });
    expect(full.status).toBe(200);
    expect(sent().plan_id).toBe("plan_monthly_rzp_499");
    expect(sent().offer_id).toBe("offer_probe_1");
  });

  it("without an offer the full plan is used and the amount is recorded on the consent", async () => {
    const db = createMockSupabase();
    const res = await call(db, { planCode: "monthly", consent: validConsent });
    expect(res.status).toBe(200);
    const orders = db._getOrders();
    expect(orders[0].amount_paise).toBe(79900);
    expect(orders[0].metadata.razorpay_plan_id).toBe("plan_monthly_rzp_499");
    expect(orders[0].metadata.consent.recurring_paise).toBe(79900);
  });
});
