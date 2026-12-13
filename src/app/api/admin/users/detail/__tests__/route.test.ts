import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ isAdmin: false, audit: vi.fn(), detail: vi.fn() }));
vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: async () => ({ isAdmin: m.isAdmin, user: m.isAdmin ? { id: "admin-1" } : null }),
  getSupabaseAdmin: () => ({}),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: (a: unknown) => m.audit(a) }));
vi.mock("@/lib/admin/userDetail", async (orig) => ({ ...(await orig<typeof import("@/lib/admin/userDetail")>()), getUserDetail: (...a: unknown[]) => m.detail(...a) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { GET } from "../route";
const U = "079b959c-b049-4a50-bd5d-8451e1c94621";
const call = (q: string) => GET(new Request(`http://localhost/api/admin/users/detail${q}`));

describe("GET /api/admin/users/detail", () => {
  beforeEach(() => { m.isAdmin = false; m.audit.mockReset(); m.detail.mockReset(); });
  it("403 for non-admins and reads nothing", async () => {
    expect((await call(`?userId=${U}`)).status).toBe(403);
    expect(m.detail).not.toHaveBeenCalled();
    expect(m.audit).not.toHaveBeenCalled();
  });
  it("400 for a missing or malformed user id", async () => {
    m.isAdmin = true;
    expect((await call("")).status).toBe(400);
    expect((await call("?userId=1%20or%201=1")).status).toBe(400);
    expect(m.detail).not.toHaveBeenCalled();
  });
  it("admin gets the record, uncached, and the read is audited with section counts only", async () => {
    m.isAdmin = true;
    m.detail.mockResolvedValue({ user: { id: U }, sections: { pageViews: { status: "ok", count: 3, rows: [] } }, journey: [], jobViews: [], notStored: [] });
    const res = await call(`?userId=${U}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect((await res.json()).ok).toBe(true);
    expect(m.audit).toHaveBeenCalledWith(expect.objectContaining({ action: "pii_read", targetId: U, metadata: { view: "full_record", sections: { pageViews: 3 } } }));
  });
});
