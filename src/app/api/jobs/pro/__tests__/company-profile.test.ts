import { beforeEach, describe, expect, it, vi } from "vitest";

const { getUserMock, fromMock, entitlementMock, banMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  fromMock: vi.fn(),
  entitlementMock: vi.fn(),
  banMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({ createClient: () => ({ auth: { getUser: getUserMock }, from: fromMock }) }));
// The route reads the OrNull form since 28 Dec 2026 (a failed read is not a Free verdict), so the same mock answers
// both names: these cells are about the gate, not about which reader the route uses.
vi.mock("@/lib/billing/serverEntitlement", () => ({ getServerEntitlement: entitlementMock, getServerEntitlementOrNull: entitlementMock }));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));

import { GET, POST } from "../route";

describe("Pro company profile endpoint gate", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    getUserMock.mockReset(); fromMock.mockReset(); entitlementMock.mockReset(); banMock.mockReset();
    banMock.mockResolvedValue({ isBlocked: false });
    entitlementMock.mockResolvedValue({ isPro: false });
  });

  it("answers a retryable 503 when the entitlement read does not answer inside its budget", async () => {
    // 18 Dec: the entitlement read had no budget, so a hung entitlement server held this route open. It now shares
    // RECOMMENDED_PREPOOL_BUDGET_MS with the feed's identical read. A read that does not answer is not a "no", so it
    // must not become the 403 that tells a paying reader they are not Pro.
    process.env.RECOMMENDED_PREPOOL_BUDGET_MS = "200";
    getUserMock.mockResolvedValue({ data: { user: { id: "hung-entitlement", user_metadata: {} } }, error: null });
    entitlementMock.mockImplementationOnce(() => new Promise(() => {}));
    const started = Date.now();
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    const elapsed = Date.now() - started;
    expect(response.status).toBe(503);
    expect(elapsed, `waited ${elapsed}ms, budget was 200ms`).toBeLessThan(2000);
    expect(fromMock).not.toHaveBeenCalled();
    delete process.env.RECOMMENDED_PREPOOL_BUDGET_MS;
  });

  it("does not query protected profile tables for a guest", async () => {
    getUserMock.mockResolvedValue({ data: { user: null }, error: new Error("no session") });
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1"));
    expect(response.status).toBe(401);
    expect(fromMock).not.toHaveBeenCalled();
    expect(await response.json()).not.toHaveProperty("companyProfile");
  });

  it("does not query protected profile tables for a free account", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "free-user", user_metadata: {} } }, error: null });
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    expect(response.status).toBe(403);
    expect(fromMock).not.toHaveBeenCalled();
    expect(await response.json()).not.toHaveProperty("companyProfile");
  });

  it("keeps expired subscriptions and entitlement failures outside the profile query path", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "expired-user", user_metadata: {} } }, error: null });
    entitlementMock.mockResolvedValueOnce({ isPro: false, status: "expired" });
    const expired = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    expect(expired.status).toBe(403);
    entitlementMock.mockRejectedValueOnce(new Error("entitlement lookup failed"));
    const failed = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    expect(failed.status).toBe(500);
    expect(fromMock).not.toHaveBeenCalled();
  });

  it("keeps banned accounts outside the profile query path", async () => {
    getUserMock.mockResolvedValue({ data: { user: { id: "banned-user", user_metadata: {} } }, error: null });
    banMock.mockResolvedValueOnce({ isBlocked: true, error: "Account suspended" });
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    expect(response.status).toBe(403);
    expect(entitlementMock).not.toHaveBeenCalled();
    expect(fromMock).not.toHaveBeenCalled();
  });

  describe("batch POST uses the same gate (no profile or job table read before it passes)", () => {
    const post = (headers: Record<string, string> = {}) =>
      POST(new Request("https://careermonke.test/api/jobs/pro", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify({ ids: ["job-1"] }) }));
    it("guest gets 401 and no table is read", async () => {
      getUserMock.mockResolvedValue({ data: { user: null }, error: new Error("no session") });
      const r = await post();
      expect(r.status).toBe(401);
      expect(fromMock).not.toHaveBeenCalled();
      expect(await r.json()).not.toHaveProperty("jobs");
    });
    it("free account gets 403 and no table is read", async () => {
      getUserMock.mockResolvedValue({ data: { user: { id: "free-user", user_metadata: {} } }, error: null });
      const r = await post({ authorization: "Bearer test-session" });
      expect(r.status).toBe(403);
      expect(fromMock).not.toHaveBeenCalled();
      expect(await r.json()).not.toHaveProperty("jobs");
    });
    it("banned account never reaches the entitlement or table reads", async () => {
      getUserMock.mockResolvedValue({ data: { user: { id: "banned-user", user_metadata: {} } }, error: null });
      banMock.mockResolvedValueOnce({ isBlocked: true, error: "Account suspended" });
      const r = await post({ authorization: "Bearer test-session" });
      expect(r.status).toBe(403);
      expect(entitlementMock).not.toHaveBeenCalled();
      expect(fromMock).not.toHaveBeenCalled();
    });
  });
});

// 28 Dec 2026. The route was calling the fail-closed wrapper, so a subscriptions read that ERRORED (or missing service
// credentials) came back as Free and the route answered 403 - "Pro subscription required" - to a paying reader. That is
// the state that drew "Details are locked" over a Pro reader's own job detail.
describe("a failed entitlement read is not a verdict about the reader", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
    getUserMock.mockReset(); fromMock.mockReset(); entitlementMock.mockReset(); banMock.mockReset();
    banMock.mockResolvedValue({ isBlocked: false });
    getUserMock.mockResolvedValue({ data: { user: { id: "paying-reader", user_metadata: {} } }, error: null });
  });

  it("answers the retryable 503, never a 403, when the read did not answer", async () => {
    // null is the OrNull reader's answer for a read that failed: an error on the subscriptions row, or no service
    // credentials at all. The reader's plan is unknown, which is not the same fact as "not Pro".
    entitlementMock.mockResolvedValueOnce(null);
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    expect(response.status, "a failed read answered a verdict about the reader's plan").toBe(503);
    const body = await response.json();
    expect(String(body.error ?? ""), "the sentence does not say the check failed").toContain("could not check your plan");
    expect(String(body.error ?? "")).not.toContain("Pro subscription required");
  });

  it("still answers 403 when a row was read and it says this reader is not Pro", async () => {
    // The other direction: a definitive answer from a row that exists must keep the gate. Only the failed read changed.
    entitlementMock.mockResolvedValueOnce({ isPro: false, status: "none", planName: "Free Tier", inGracePeriod: false });
    const response = await GET(new Request("https://careermonke.test/api/jobs/pro?id=job-1", { headers: { authorization: "Bearer test-session" } }));
    expect(response.status).toBe(403);
  });
});
