import { describe, expect, it, vi } from "vitest";
import { adminDeleteUser, forceLogoutUser, getAiUsage, getBillingOverview, getScraperHealth, listAuditLog } from "../adminOps";

const UID = "11111111-1111-4111-8111-111111111111";
const ADMIN = "22222222-2222-4222-8222-222222222222";
const NOW = Date.parse("2026-12-06T10:00:00Z");

/** Chainable fake of the PostgREST builder: every method returns itself; awaiting resolves to `result`. */
function builder(result: any, log: any[] = []) {
  const b: any = new Proxy(function () {}, {
    get(_t, prop: string) {
      if (prop === "then") return (res: any) => Promise.resolve(result).then(res);
      return (...args: any[]) => { log.push([prop, ...args]); return b; };
    },
  });
  return b;
}
function fakeAdmin(tables: Record<string, any>, extra: any = {}) {
  const log: any[] = [];
  return {
    log,
    from: (t: string) => { log.push(["from", t]); return builder(tables[t] ?? { data: [], error: null }, log); },
    rpc: extra.rpc,
    auth: { admin: extra.authAdmin ?? {} },
    storage: extra.storage,
  };
}

describe("listAuditLog", () => {
  it("is read-only: only select/order/limit/filters, newest first, and returns a cursor on a full page", async () => {
    const rows = [{ created_at: "2026-12-06T09:00:00Z" }, { created_at: "2026-12-06T08:00:00Z" }];
    const admin = fakeAdmin({ admin_audit_log: { data: rows, error: null } });
    const out = await listAuditLog(admin, { limit: 2, action: "user.block", before: "2026-12-06T10:00:00Z" });
    const methods = admin.log.map((l) => l[0]);
    expect(methods).not.toContain("insert");
    expect(methods).not.toContain("update");
    expect(methods).not.toContain("delete");
    expect(out.nextBefore).toBe("2026-12-06T08:00:00Z");
  });
  it("reports a missing table clearly", async () => {
    const admin = fakeAdmin({ admin_audit_log: { data: null, error: { code: "42P01", message: "x" } } });
    await expect(listAuditLog(admin)).rejects.toThrow("admin_audit_log table is missing");
  });
});

describe("getBillingOverview", () => {
  it("totals paid by plan and counts failed/expired", async () => {
    const orders = [
      { status: "paid", plan_code: "monthly", amount_paise: 79900 },
      { status: "paid", plan_code: "monthly", amount_paise: 79900 },
      { status: "failed", plan_code: "weekly", amount_paise: 49900 },
      { status: "expired", plan_code: "weekly", amount_paise: 49900 },
    ];
    const admin = fakeAdmin({ payment_orders: { data: orders, error: null }, subscriptions: { data: null, error: null, count: 3 } });
    const o = await getBillingOverview(admin, 30, NOW);
    expect(o.paidPaise).toBe(159800);
    expect(o.byPlan.monthly).toEqual({ paidCount: 2, paidPaise: 159800 });
    expect(o.failedCount).toBe(2);
    expect(o.activeSubscriptions).toBe(3);
  });
});

describe("getAiUsage", () => {
  it("aggregates by day, feature and user and ranks top users", async () => {
    const rows = [
      { user_id: "a", feature: "cover", total_tokens: 100, status: "completed", created_at: "2026-12-05T01:00:00Z" },
      { user_id: "b", feature: "cover", total_tokens: 900, status: "failed", created_at: "2026-12-05T02:00:00Z" },
      { user_id: "b", feature: "match", total_tokens: 100, status: "completed", created_at: "2026-12-06T02:00:00Z" },
    ];
    const u = await getAiUsage(fakeAdmin({ ai_generations: { data: rows, error: null } }), 7, NOW);
    expect(u.totalTokens).toBe(1100);
    expect(u.byDay["2026-12-05"]).toEqual({ calls: 2, tokens: 1000, failed: 1 });
    expect(u.topUsers[0]).toEqual({ userId: "b", calls: 2, tokens: 1000 });
  });
});

describe("getScraperHealth", () => {
  it("returns a health verdict and the latest run without the bulky per-source blob in the run rows", async () => {
    const runs = [{ id: "1", started_at: "2026-12-06T08:00:00Z", finished_at: "2026-12-06T09:00:00Z", status: "success", total_active: 10, per_source_counts: { greenhouse: 5 } }];
    const h = await getScraperHealth(fakeAdmin({ ingest_runs: { data: runs, error: null } }), NOW);
    expect(h.health.status).toBe("healthy");
    expect(h.perSourceLatest).toEqual({ greenhouse: 5 });
    expect((h.recentRuns[0] as any).per_source_counts).toBeUndefined();
  });
});

describe("forceLogoutUser", () => {
  it("rejects a bad id, calls the revoke function, and says so when the SQL is not applied", async () => {
    const rpc = vi.fn(async () => ({ error: null }));
    expect(await forceLogoutUser({ rpc }, "nope")).toMatchObject({ ok: false, status: 400 });
    expect(await forceLogoutUser({ rpc }, UID)).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledWith("admin_revoke_user_sessions", { target_user: UID });
    const missing = vi.fn(async () => ({ error: { code: "PGRST202", message: "Could not find the function" } }));
    expect(await forceLogoutUser({ rpc: missing }, UID)).toMatchObject({ ok: false, status: 501 });
  });
});

describe("adminDeleteUser", () => {
  const protectedEmail = (e?: string | null) => e === "boss@example.com";
  const mk = (over: any = {}) => {
    const deleteUser = vi.fn(async () => ({ error: null }));
    const updateUserById = vi.fn(async () => ({}));
    const admin = fakeAdmin(over.tables ?? {}, {
      authAdmin: { getUserById: async () => ({ data: { user: over.user === undefined ? { id: UID, email: "u@example.com" } : over.user }, error: null }), deleteUser, updateUserById },
      storage: { from: () => ({ list: async () => ({ data: [], error: null }), remove: vi.fn() }) },
    });
    return { admin, deleteUser, updateUserById };
  };
  const base = { userId: UID, confirmEmail: "u@example.com", actingAdminId: ADMIN, isProtectedEmail: protectedEmail };

  it("deletes after the email confirmation matches", async () => {
    const { admin, deleteUser } = mk();
    const r = await adminDeleteUser(admin, base, NOW);
    expect(r.ok).toBe(true);
    expect(deleteUser).toHaveBeenCalledWith(UID);
    expect(r.steps?.auth_user).toBe("deleted");
  });
  it("refuses a wrong confirmation, self, protected admins, unknown users", async () => {
    const m = mk();
    expect((await adminDeleteUser(m.admin, { ...base, confirmEmail: "x@example.com" }, NOW)).status).toBe(400);
    expect((await adminDeleteUser(m.admin, { ...base, actingAdminId: UID }, NOW)).status).toBe(400);
    expect((await adminDeleteUser(mk({ user: { id: UID, email: "boss@example.com" } }).admin, { ...base, confirmEmail: "boss@example.com" }, NOW)).status).toBe(400);
    expect((await adminDeleteUser(mk({ user: null }).admin, base, NOW)).status).toBe(404);
    expect(m.deleteUser).not.toHaveBeenCalled();
  });
  it("refuses while a subscription is active and deletes nothing", async () => {
    const { admin, deleteUser, updateUserById } = mk({ tables: { subscriptions: { data: [{ id: "s", status: "active", current_period_end: "2027-01-01T00:00:00Z" }], error: null } } });
    const r = await adminDeleteUser(admin, base, NOW);
    expect(r.status).toBe(409);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(updateUserById).not.toHaveBeenCalled();
  });
  it("keeps the auth user when a data delete fails, so it can be retried", async () => {
    const { admin, deleteUser } = mk({ tables: { saved_jobs: { data: null, error: { code: "XX000", message: "boom" } } } });
    const r = await adminDeleteUser(admin, base, NOW);
    expect(r.ok).toBe(false);
    expect(r.status).toBe(500);
    expect(deleteUser).not.toHaveBeenCalled();
  });
});
