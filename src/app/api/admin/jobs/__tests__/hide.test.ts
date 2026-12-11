import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  isAdmin: true,
  audit: true,
  job: { status: "active", is_active: true } as { status: string; is_active: boolean } | null,
  readError: null as any,
  updateError: null as any,
  priorMeta: null as any,
  updates: [] as any[],
  cachePages: [] as Array<{ cursor: string; keys: string[] }>,
  cacheThrows: false,
  deleted: 0,
};

const audit = vi.fn(async (_o: any) => state.audit);

vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: vi.fn(async () => (state.isAdmin ? { isAdmin: true, user: { id: "admin-1" } } : { isAdmin: false, user: null })),
  getSupabaseAdmin: () => ({
    from: (table: string) => {
      if (table === "jobs") {
        return {
          select: () => ({
            eq: () => ({
              limit: async () => ({
                data: state.job ? [{ id: "job-1", status: state.job.status, is_active: state.job.is_active }] : [],
                error: state.readError,
              }),
            }),
          }),
          update: (patch: any) => ({
            eq: async () => {
              state.updates.push(patch);
              return { error: state.updateError };
            },
          }),
        };
      }
      // admin_audit_log: the prior-state lookup on unhide
      return {
        select: () => ({
          eq: () => ({
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: state.priorMeta ? [{ metadata: state.priorMeta }] : [], error: null }),
              }),
            }),
          }),
        }),
      };
    },
  }),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: (o: any) => audit(o) }));
vi.mock("@/lib/cache/redis", () => ({
  getRedis: () => ({
    isEnabled: () => true,
    scan: async () => {
      if (state.cacheThrows) throw new Error("redis down");
      const page = state.cachePages.shift();
      return page ?? { cursor: "0", keys: [] };
    },
    delMany: async (keys: string[]) => { state.deleted += keys.length; return keys.length; },
  }),
}));
vi.mock("@/lib/monitoring/sentryErrorReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { POST } from "../hide/route";

const post = (body: unknown) => POST(new Request("https://x.test/api/admin/jobs/hide", { method: "POST", body: JSON.stringify(body) }));
const HIDE = { jobId: "job-1", action: "hide", reason: "scam listing" };

beforeEach(() => {
  state.isAdmin = true;
  state.audit = true;
  state.job = { status: "active", is_active: true };
  state.readError = null;
  state.updateError = null;
  state.priorMeta = null;
  state.updates = [];
  state.cachePages = [];
  state.cacheThrows = false;
  state.deleted = 0;
  audit.mockClear();
});

describe("POST /api/admin/jobs/hide", () => {
  it("refuses a caller who is not an admin", async () => {
    state.isAdmin = false;
    expect((await post(HIDE)).status).toBe(403);
    expect(audit).not.toHaveBeenCalled();
    expect(state.updates).toEqual([]);
  });

  it("refuses a missing id, an unknown action, and a hide with no reason", async () => {
    expect((await post({ action: "hide", reason: "x" })).status).toBe(400);
    expect((await post({ jobId: "job-1", action: "delete", reason: "x" })).status).toBe(400);
    expect((await post({ jobId: "job-1", action: "hide" })).status).toBe(400);
    expect((await post({ jobId: "job-1", action: "hide", reason: "   " })).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
    expect(state.updates).toEqual([]);
  });

  it("answers 404 for a job that is not there", async () => {
    state.job = null;
    expect((await post(HIDE)).status).toBe(404);
    expect(state.updates).toEqual([]);
  });

  it("hides a live job: audit row first, then status hidden and is_active false", async () => {
    const res = await post(HIDE);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, jobId: "job-1", status: "hidden", isActive: false });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit.mock.calls[0][0]).toMatchObject({
      action: "job.hide",
      targetType: "job",
      targetId: "job-1",
      metadata: { reason: "scam listing", from_status: "active", from_is_active: true, to_status: "hidden", to_is_active: false },
    });
    expect(state.updates).toEqual([{ status: "hidden", is_active: false }]);
  });

  it("fails closed when the audit row cannot be written", async () => {
    state.audit = false;
    const res = await post(HIDE);
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: "Audit log unavailable; nothing changed" });
    expect(state.updates).toEqual([]);
  });

  it("refuses to hide a job that is not live, rather than overwriting its state", async () => {
    state.job = { status: "expired", is_active: false };
    const res = await post(HIDE);
    expect(res.status).toBe(409);
    expect(state.updates).toEqual([]);
    expect(audit).not.toHaveBeenCalled();
  });

  it("refuses a second hide of an already hidden job", async () => {
    state.job = { status: "hidden", is_active: false };
    expect((await post(HIDE)).status).toBe(409);
    expect(state.updates).toEqual([]);
  });

  it("names the migration when the status CHECK rejects 'hidden', and records the failure", async () => {
    state.updateError = { code: "23514", message: 'new row violates check constraint "jobs_status_check"' };
    const res = await post(HIDE);
    expect(res.status).toBe(503);
    expect((await res.json()).error).toContain("20261211a_jobs_status_hidden.sql");
    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit.mock.calls[1][0]).toMatchObject({ action: "job.hide.failed", targetId: "job-1" });
  });

  it("unhides back to the state the hide recorded", async () => {
    state.job = { status: "hidden", is_active: false };
    state.priorMeta = { from_status: "active", from_is_active: true };
    const res = await post({ jobId: "job-1", action: "unhide" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, status: "active", isActive: true, restoredFrom: "audit", note: null });
    expect(state.updates).toEqual([{ status: "active", is_active: true }]);
    expect(audit.mock.calls[0][0]).toMatchObject({ action: "job.unhide", metadata: { to_status: "active", to_is_active: true, restored_from: "audit" } });
  });

  it("unhides an expired job back to expired, never to live", async () => {
    state.job = { status: "hidden", is_active: false };
    state.priorMeta = { from_status: "expired", from_is_active: false };
    expect((await post({ jobId: "job-1", action: "unhide" })).status).toBe(200);
    expect(state.updates).toEqual([{ status: "expired", is_active: false }]);
  });

  it("fails closed to expired, not live, when there is no hide record to restore from", async () => {
    state.job = { status: "hidden", is_active: false };
    const res = await post({ jobId: "job-1", action: "unhide" });
    const body = await res.json();
    expect(body.restoredFrom).toBe("default");
    expect(body).toMatchObject({ status: "expired", isActive: false });
    expect(state.updates).toEqual([{ status: "expired", is_active: false }]);
    expect(audit.mock.calls[0][0]).toMatchObject({ action: "job.unhide", metadata: { to_status: "expired", to_is_active: false, restored_from: "default" } });
    expect(String(body.note)).toContain("restored to expired");
  });

  it("refuses to unhide a job that is not hidden", async () => {
    expect((await post({ jobId: "job-1", action: "unhide" })).status).toBe(409);
    expect(state.updates).toEqual([]);
  });

  it("fails closed on unhide when the audit row cannot be written", async () => {
    state.job = { status: "hidden", is_active: false };
    state.priorMeta = { from_status: "active", from_is_active: true };
    state.audit = false;
    expect((await post({ jobId: "job-1", action: "unhide" })).status).toBe(503);
    expect(state.updates).toEqual([]);
  });

  it("drops the cached search pages after a hide, so the next request is a miss", async () => {
    state.cachePages = [
      { cursor: "42", keys: ["cc:v1:resp:a", "cc:v1:resp:b"] },
      { cursor: "0", keys: ["cc:v1:resp:c"] },
    ];
    const body = await (await post(HIDE)).json();
    expect(body.cache).toEqual({ deleted: 3, complete: true });
    expect(state.deleted).toBe(3);
  });

  it("still hides the job when the cache cannot be reached, and says the purge did not complete", async () => {
    state.cacheThrows = true;
    const res = await post(HIDE);
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.status).toBe("hidden");
    expect(body.cache).toEqual({ deleted: 0, complete: false });
    expect(state.updates).toEqual([{ status: "hidden", is_active: false }]);
  });

  it("drops the cached search pages after an unhide too", async () => {
    state.job = { status: "hidden", is_active: false };
    state.priorMeta = { from_status: "active", from_is_active: true };
    state.cachePages = [{ cursor: "0", keys: ["cc:v1:resp:a"] }];
    const body = await (await post({ jobId: "job-1", action: "unhide" })).json();
    expect(body.cache).toEqual({ deleted: 1, complete: true });
  });
});
