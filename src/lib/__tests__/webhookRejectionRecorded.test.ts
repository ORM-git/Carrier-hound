/**
 * A refused delivery leaves a trace (23 Dec 2026).
 *
 * Razorpay's webhook went silent on 13 Dec and our own tables could not say whether deliveries had stopped arriving
 * or were arriving and being refused: every rejection returned a 4xx and wrote nothing, so a rotated secret looked
 * exactly like silence. The provider's dashboard is the founder's account, so the next gap has to be answerable from
 * our side. One row per code per minute is enough for that and cannot be flooded.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ from: vi.fn(), auth: { getSession: async () => ({ data: { session: null } }) } }) }));

import { webhookRejectionRecord } from "@/lib/billing/webhookRejection";

const headers = (init: Record<string, string> = {}) => new Headers(init);

describe("a refused webhook delivery is recorded", () => {
  it("names the code and the minute, so one row covers a burst", () => {
    const at = Date.UTC(2026, 11, 23, 3, 34, 10);
    const a = webhookRejectionRecord("INVALID_SIGNATURE", headers({ "x-razorpay-signature": "deadbeef" }), 512, at);
    const b = webhookRejectionRecord("INVALID_SIGNATURE", headers({ "x-razorpay-signature": "deadbeef" }), 640, at + 20_000);
    expect(a.source).toBe("razorpay_webhook_rejected");
    expect(a.eventId).toBe(b.eventId); // same minute, same row
    expect(a.payload.code).toBe("INVALID_SIGNATURE");
    expect(a.payload.hasSignature).toBe(true);
    expect(a.payload.bytes).toBe(512);
  });

  it("separates the codes and carries the provider's event id when there is one", () => {
    const at = Date.UTC(2026, 11, 23, 3, 34, 10);
    const invalid = webhookRejectionRecord("INVALID_SIGNATURE", headers({ "x-razorpay-signature": "x" }), 10, at);
    const missing = webhookRejectionRecord("MISSING_SIGNATURE", headers(), 0, at);
    expect(invalid.eventId).not.toBe(missing.eventId);
    expect(missing.payload.hasSignature).toBe(false);
    const withId = webhookRejectionRecord("INVALID_SIGNATURE", headers({ "x-razorpay-event-id": "evt_1", "x-razorpay-signature": "x" }), 10, at);
    expect(withId.payload.providerEventId).toBe("evt_1");
  });

  it("a delivery with a bad signature is still refused with 400", async () => {
    Object.assign(process.env, {
      NEXT_PUBLIC_BILLING_ENABLED: "true",
      RAZORPAY_WEBHOOK_SECRET: "rzp_webhook_secret_abcdef1234567890",
      NEXT_PUBLIC_RAZORPAY_KEY_ID: "rzp_test_rejection_key",
      RAZORPAY_KEY_SECRET: "test_key_secret_value",
    });
    const { POST } = await import("@/app/api/billing/razorpay/webhook/route");
    const req = new Request("https://careermonke.com/api/billing/razorpay/webhook", {
      method: "POST",
      headers: { "content-type": "application/json", "x-razorpay-signature": "deadbeef" },
      body: JSON.stringify({ event: "payment.captured" }),
    });
    const res = await POST(req as any);
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.code).toBe("INVALID_SIGNATURE");
  });
});
