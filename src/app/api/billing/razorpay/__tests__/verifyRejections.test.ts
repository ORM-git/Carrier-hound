// Every rejected verify leaves a durable record. Before this, the early returns wrote nothing, so a buyer
// whose screen never left the pending panel had to be inferred from a log line that did not exist.
//
// The record must carry the reason, the order it was about, and whether a session was present - and must
// never carry the signature, card data or any secret.
import { describe, it, expect, vi, beforeEach } from "vitest";
import crypto from "crypto";

const recorded = vi.hoisted(() => [] as any[]);
vi.mock("@/lib/events/failedEvents", () => ({
  recordFailedEvent: vi.fn(async (input: any) => {
    recorded.push(input);
    return { ok: true, status: "pending", idempotent: false };
  }),
}));

import { POST } from "@/app/api/billing/razorpay/verify/route";

const CF_ENV = {
  NEXT_PUBLIC_BILLING_ENABLED: "true",
  NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_guard_key",
  RAZORPAY_KEY_SECRET: "guard_test_secret",
  NEXT_PUBLIC_SUPABASE_URL: "https://fixture.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "fixture-service-key",
};

function admin(opts: { user?: any; order?: any } = {}) {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    maybeSingle: async () => ({ data: opts.order ?? null, error: null }),
  };
  return {
    auth: { getUser: async () => ({ data: { user: "user" in opts ? opts.user : { id: "u-1" } }, error: null }) },
    from: () => chain,
  };
}

function verifyReq(body: any, opts: { auth?: string; cfEnv?: any; admin?: any } = {}) {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.auth !== undefined) headers.authorization = opts.auth;
  const req = new Request("http://localhost/api/billing/razorpay/verify", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  (req as any).__testDeps = { cfEnv: opts.cfEnv ?? CF_ENV, getSupabaseAdmin: () => opts.admin ?? admin() };
  return req;
}

beforeEach(() => {
  recorded.length = 0;
});

const lastRecord = () => recorded[recorded.length - 1];

describe("rejected verify calls are recorded", () => {
  it("no auth header: 401, recorded as no_auth_header with the order id and no session", async () => {
    const res = await POST(verifyReq({ order_id: "order_x", payment_id: "pay_x", razorpay_signature: "sig" }));
    expect(res.status).toBe(401);
    expect(recorded).toHaveLength(1);
    expect(lastRecord().source).toBe("razorpay_verify_rejected");
    expect(lastRecord().payload).toMatchObject({
      order_id: "order_x",
      payment_id: "pay_x",
      reason: "no_auth_header",
      http_status: 401,
      session_present: false,
      session_valid: null,
    });
  });

  it("invalid session: 401, recorded with session_present true and session_valid false", async () => {
    const res = await POST(
      verifyReq(
        { order_id: "order_y", payment_id: "pay_y", razorpay_signature: "sig" },
        { auth: "Bearer stale-token", admin: admin({ user: null }) }
      )
    );
    expect(res.status).toBe(401);
    expect(lastRecord().payload).toMatchObject({
      order_id: "order_y",
      reason: "invalid_session",
      session_present: true,
      session_valid: false,
    });
  });

  it("missing fields: 400, recorded with which field was absent", async () => {
    const res = await POST(verifyReq({ order_id: "order_z" }, { auth: "Bearer tok" }));
    expect(res.status).toBe(400);
    expect(lastRecord().payload).toMatchObject({
      order_id: "order_z",
      reason: "missing_fields",
      has_payment_id: false,
      has_signature: false,
    });
  });

  it("invalid signature: 400, recorded as invalid_signature, and the signature is never stored", async () => {
    const res = await POST(
      verifyReq(
        { order_id: "order_s", payment_id: "pay_s", razorpay_signature: "not-a-real-signature" },
        { auth: "Bearer tok" }
      )
    );
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe("INVALID_SIGNATURE");
    expect(lastRecord().payload).toMatchObject({ reason: "invalid_signature", order_id: "order_s" });
    expect(JSON.stringify(recorded)).not.toContain("not-a-real-signature");
  });

  it("order not found: 404, recorded with the user it was looked up for", async () => {
    // A real signature, so the request gets past the HMAC check and reaches the order lookup.
    const sig = crypto.createHmac("sha256", CF_ENV.RAZORPAY_KEY_SECRET).update("order_n|pay_n").digest("hex");
    const res = await POST(
      verifyReq(
        { order_id: "order_n", payment_id: "pay_n", razorpay_signature: sig },
        { auth: "Bearer tok", admin: admin({ order: null }) }
      )
    );
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe("ORDER_NOT_FOUND");
    expect(lastRecord().payload).toMatchObject({ reason: "order_not_found", order_id: "order_n", user_id: "u-1" });
  });

  it("billing disabled: 503, recorded even though the body was never trusted", async () => {
    const res = await POST(
      verifyReq({ order_id: "order_b" }, { auth: "Bearer tok", cfEnv: { ...CF_ENV, NEXT_PUBLIC_BILLING_ENABLED: "false" } })
    );
    expect(res.status).toBe(503);
    expect(lastRecord().payload).toMatchObject({ reason: "billing_disabled", order_id: "order_b" });
  });

  it("pre-auth rejections share one row per reason, so an unauthenticated caller cannot mint rows", async () => {
    // No session, no rate limit on this route: the ids in the body are whatever the caller sent. Two floods with
    // different ids in the same window must land on ONE row, or anyone can write rows in a loop.
    await POST(verifyReq({ order_id: "order_flood_1", payment_id: "pay_1", razorpay_signature: "sig" }));
    await POST(verifyReq({ order_id: "order_flood_2", payment_id: "pay_2", razorpay_signature: "sig" }));
    expect(recorded.map((r) => r.eventId)).toEqual([recorded[0].eventId, recorded[0].eventId]);
    expect(recorded[0].eventId).toMatch(/^verify-reject:no_auth_header:bucket-\d+$/);
    // The caller-supplied id never becomes the key.
    expect(recorded[0].eventId).not.toContain("order_flood");
  });

  it("the pre-auth bucket rolls over, so a later incident is still a separate row", async () => {
    const spy = vi.spyOn(Date, "now");
    try {
      spy.mockReturnValue(Date.UTC(2026, 11, 11, 4, 0, 0));
      await POST(verifyReq({ order_id: "order_b1" }));
      spy.mockReturnValue(Date.UTC(2026, 11, 11, 4, 20, 0));
      await POST(verifyReq({ order_id: "order_b2" }));
    } finally {
      spy.mockRestore();
    }
    expect(recorded).toHaveLength(2);
    expect(recorded[0].eventId).not.toBe(recorded[1].eventId);
    expect(recorded[1].eventId).toMatch(/^verify-reject:no_auth_header:bucket-\d+$/);
  });

  it("an invalid session is pre-auth too: bucketed, not keyed on the body id", async () => {
    await POST(
      verifyReq(
        { order_id: "order_iv", payment_id: "pay_iv", razorpay_signature: "sig" },
        { auth: "Bearer stale-token", admin: admin({ user: null }) }
      )
    );
    expect(lastRecord().eventId).toMatch(/^verify-reject:invalid_session:bucket-\d+$/);
  });

  it("each reason is its own idempotency key, so a retry does not overwrite a different failure", async () => {
    await POST(verifyReq({ order_id: "order_k", payment_id: "pay_k" }, { auth: "Bearer tok" }));
    await POST(verifyReq({ order_id: "order_k", payment_id: "pay_k", razorpay_signature: "bad" }, { auth: "Bearer tok" }));
    expect(recorded.map((r) => r.eventId)).toEqual([
      "verify-reject:missing_fields:order_k",
      "verify-reject:invalid_signature:order_k",
    ]);
  });
});
