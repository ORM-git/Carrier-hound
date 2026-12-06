import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: (t: string) => m.getUser(t) } }),
}));
vi.mock("../security/authMonitor", () => ({
  noteAdminAuthFailure: async () => {},
  getRequestIp: () => "1.2.3.4",
}));
vi.mock("../security/progressiveLockout", () => ({
  isLockedOut: async () => ({ locked: false }),
  recordFailureAndMaybeLock: async () => ({ locked: false }),
}));

import { verifyAdminSession } from "../admin/auth";

const adminUser = {
  email: "xbsuryakant@gmail.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "google", providers: ["google"] },
};
const cookie = `sb-x-auth-token=${encodeURIComponent(JSON.stringify({ access_token: "good" }))}`;

describe("verifyAdminSession bearer then cookie", () => {
  beforeEach(() => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "svc";
    m.getUser.mockReset();
    m.getUser.mockImplementation(async (t: string) =>
      t === "good" ? { data: { user: adminUser }, error: null } : { data: { user: null }, error: new Error("expired") }
    );
  });
  it("stale bearer token does not hide a valid cookie session", async () => {
    const r = await verifyAdminSession(new Request("http://x/api/admin/users", { headers: { authorization: "Bearer stale", cookie } }));
    expect(r.isAdmin).toBe(true);
  });
  it("stale bearer and no cookie stays forbidden", async () => {
    const r = await verifyAdminSession(new Request("http://x/api/admin/users", { headers: { authorization: "Bearer stale" } }));
    expect(r.isAdmin).toBe(false);
  });
  it("non-admin cookie user stays forbidden", async () => {
    m.getUser.mockResolvedValue({ data: { user: { ...adminUser, email: "other@x.com" } }, error: null });
    const r = await verifyAdminSession(new Request("http://x/api/admin/users", { headers: { cookie } }));
    expect(r.isAdmin).toBe(false);
  });
  it("cookie-only POST without a same-origin Origin header is forbidden (CSRF)", async () => {
    const r = await verifyAdminSession(new Request("http://x/api/admin/users/block", { method: "POST", headers: { cookie } }));
    expect(r.isAdmin).toBe(false);
  });
  it("cookie-only POST with a cross-site Origin is forbidden", async () => {
    const r = await verifyAdminSession(new Request("http://x/api/admin/users/block", { method: "POST", headers: { cookie, origin: "https://evil.example" } }));
    expect(r.isAdmin).toBe(false);
  });
  it("cookie POST with same-origin Origin is allowed", async () => {
    const r = await verifyAdminSession(new Request("http://x/api/admin/users/block", { method: "POST", headers: { cookie, origin: "http://x" } }));
    expect(r.isAdmin).toBe(true);
  });
  it("bearer POST works without Origin", async () => {
    const r = await verifyAdminSession(new Request("http://x/api/admin/users/block", { method: "POST", headers: { authorization: "Bearer good" } }));
    expect(r.isAdmin).toBe(true);
  });
});
