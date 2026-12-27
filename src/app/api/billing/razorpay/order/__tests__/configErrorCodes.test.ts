// 18 Dec: a real checkout hit ORDER_RAZORPAY_CONFIG_ERROR twice on 14 Dec, and the code alone could not say which of
// four conditions had fired - missing mode, missing credentials, key/mode mismatch, or test keys on a production host -
// because three of them reported the same analytics code. Each now reports its own, while the response keeps the single
// user-facing code the client already knows. Asserted on the capture, and on the body staying unchanged.
import { describe, it, expect, vi, beforeAll } from "vitest";

const captured = vi.hoisted(() => ({ events: [] as any[] }));

vi.mock("@/lib/analytics/posthogServer", () => ({
  capturePaymentEvent: async (input: any) => {
    captured.events.push(input);
  },
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: "u-payer", email: "payer@example.invalid", user_metadata: {} } }, error: null }) },
    from: () => ({ insert: async () => ({ error: null }), select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }),
}));

let POST: (req: Request) => Promise<Response>;

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
  POST = (await import("@/app/api/billing/razorpay/order/route")).POST as any;
}, 60000);

function request(cfEnv: Record<string, any>) {
  const req = new Request("https://careermonke.com/api/billing/razorpay/order", {
    method: "POST",
    headers: { Authorization: "Bearer tok", "content-type": "application/json" },
    body: JSON.stringify({ planCode: "monthly" }),
  });
  // Billing has to be enabled for the request to reach the configuration checks at all.
  (req as any).__testDeps = { cfEnv: { NEXT_PUBLIC_BILLING_ENABLED: "true", ...cfEnv } };
  return req;
}

async function codeFor(cfEnv: Record<string, any>) {
  captured.events.length = 0;
  const res = await POST(request(cfEnv));
  const body = await res.json();
  return { status: res.status, bodyCode: body.code, captured: captured.events.map((e) => e.code) };
}

describe("each configuration condition reports its own code", () => {
  it("a missing or invalid mode", async () => {
    const r = await codeFor({});
    expect(r.status).toBe(503);
    expect(r.bodyCode).toBe("RAZORPAY_CONFIG_ERROR");
    expect(r.captured).toEqual(["ORDER_RAZORPAY_MODE_MISSING"]);
  });

  it("missing credentials", async () => {
    const r = await codeFor({ RAZORPAY_MODE: "live" });
    expect(r.bodyCode).toBe("RAZORPAY_CONFIG_ERROR");
    expect(r.captured).toEqual(["ORDER_RAZORPAY_CREDENTIALS_MISSING"]);
  });

  it("a key that does not match the configured mode", async () => {
    const r = await codeFor({ RAZORPAY_MODE: "live", NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_abc", RAZORPAY_KEY_SECRET: "s" });
    expect(r.bodyCode).toBe("RAZORPAY_CONFIG_ERROR");
    expect(r.captured).toEqual(["ORDER_RAZORPAY_KEY_MODE_MISMATCH"]);
  });
});
