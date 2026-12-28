import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * 28 Dec 2026. The gate called the fail-closed entitlement reader, so a subscriptions read that errored (or missing
 * service credentials) came back as Free and this route answered 403 "Pro subscription required" to a paying reader -
 * the same lie the per-job detail page was telling. Fail-closed is right for a gate on an ACTION; this one decides what
 * to SHOW, so a read that did not answer is the retryable answer, not a verdict about the reader.
 */
const { getUserMock, fromMock, entitlementMock, banMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  fromMock: vi.fn(),
  entitlementMock: vi.fn(),
  banMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser: getUserMock }, from: fromMock }) }));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: entitlementMock,
  getServerEntitlementOrNull: entitlementMock,
}));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));

import { POST } from "../route";

const call = () =>
  POST(
    new Request("https://careermonke.test/api/jobs/top10", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ candidate: { skills: ["react"] }, limit: 5 }),
    })
  );

describe("a failed entitlement read is not a verdict about the reader", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    getUserMock.mockReset(); fromMock.mockReset(); entitlementMock.mockReset(); banMock.mockReset();
    getUserMock.mockResolvedValue({ data: { user: { id: "paying-reader", user_metadata: {} } }, error: null });
    banMock.mockResolvedValue({ isBlocked: false });
  });

  it("answers the retryable 503, never a 403, when the read did not answer", async () => {
    entitlementMock.mockResolvedValueOnce(null);
    const res = await call();
    expect(res.status, "a failed read answered a verdict about the reader's plan").toBe(503);
    const body = await res.json();
    expect(String(body.error ?? ""), "the sentence does not say the check failed").toContain("could not check your plan");
  });

  it("still answers 403 when a row was read and it says this reader is not Pro", async () => {
    entitlementMock.mockResolvedValueOnce({ isPro: false, status: "none", planName: "Free Tier", inGracePeriod: false });
    const res = await call();
    expect(res.status).toBe(403);
  });
});
