import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  isAdmin: true,
  audit: true,
  patches: [] as any[],
  probeError: null as any,
  updated: { id: "11111111-2222-4333-8444-555555555555", title: "Staff Engineer", hidden: true, hidden_at: "2026-12-13T06:00:00.000Z", hidden_reason: "spam" } as any,
};
const audit = vi.fn(async (_o?: unknown) => state.audit);

vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: vi.fn(async () => ({
    isAdmin: state.isAdmin,
    user: state.isAdmin ? { id: "99999999-8888-4777-8666-555555555555" } : null,
  })),
  getSupabaseAdmin: () => ({
    from: () => ({
      select: () => ({
        limit: async () => ({ error: state.probeError }),
        eq: () => ({ order: () => ({ limit: async () => ({ data: [], error: null }) }) }),
      }),
      update: (patch: any) => {
        state.patches.push(patch);
        return { eq: () => ({ select: () => ({ maybeSingle: async () => ({ data: state.updated, error: null }) }) }) };
      },
    }),
  }),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: (o: any) => audit(o) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { GET, POST } from "../moderation/route";
import { resetModerationProbe } from "@/lib/admin/jobModeration";

const JOB_ID = "11111111-2222-4333-8444-555555555555";
const post = (body: unknown) =>
  POST(new Request("https://x.test/api/admin/jobs/moderation", { method: "POST", body: JSON.stringify(body) }));
const get = () => GET(new Request("https://x.test/api/admin/jobs/moderation?limit=10"));

beforeEach(() => {
  state.isAdmin = true;
  state.audit = true;
  state.patches = [];
  state.probeError = null;
  audit.mockClear();
  resetModerationProbe();
});

describe("POST /api/admin/jobs/moderation", () => {
  it("refuses a non-admin before it reads the body or audits", async () => {
    state.isAdmin = false;
    const res = await post({ id: JOB_ID, hidden: true, reason: "spam" });
    expect(res.status).toBe(403);
    expect(audit).not.toHaveBeenCalled();
    expect(state.patches).toEqual([]);
  });

  it("refuses a malformed request before it audits, so no audit row claims an attempt that never happened", async () => {
    expect((await post({ id: "nope", hidden: true, reason: "spam" })).status).toBe(400);
    expect((await post({ id: JOB_ID, hidden: true, reason: "" })).status).toBe(400);
    expect((await post({ id: JOB_ID, hidden: "true", reason: "spam" })).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
    expect(state.patches).toEqual([]);
  });

  it("fails closed when the audit entry cannot be written", async () => {
    state.audit = false;
    const res = await post({ id: JOB_ID, hidden: true, reason: "spam" });
    expect(res.status).toBe(503);
    expect(state.patches).toEqual([]);
  });

  it("stays inert with a 409 naming the migration while jobs.hidden does not exist", async () => {
    state.probeError = Object.assign(new Error("column jobs.hidden does not exist"), { code: "42703" });
    const res = await post({ id: JOB_ID, hidden: true, reason: "spam" });
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.available).toBe(false);
    expect(body.error).toMatch(/migration has not been applied/);
    expect(state.patches).toEqual([]);
  });

  it("hides a job, audits job.hide with the reason, and returns the row", async () => {
    const res = await post({ id: JOB_ID, hidden: true, reason: "spam" });
    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ action: "job.hide", targetType: "job", targetId: JOB_ID, metadata: { reason: "spam" } })
    );
    expect(state.patches[0]).toMatchObject({ hidden: true, hidden_reason: "spam" });
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.job.id).toBe(JOB_ID);
  });

  it("unhides a job and audits job.unhide", async () => {
    state.updated = { id: JOB_ID, title: "Staff Engineer", hidden: false, hidden_at: null, hidden_reason: null };
    const res = await post({ id: JOB_ID, hidden: false });
    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "job.unhide", targetId: JOB_ID }));
    expect(state.patches[0]).toEqual({ hidden: false, hidden_at: null, hidden_reason: null, hidden_by: null });
  });
});

describe("GET /api/admin/jobs/moderation", () => {
  it("refuses a non-admin", async () => {
    state.isAdmin = false;
    expect((await get()).status).toBe(403);
  });

  it("answers available:false with the reason while the migration is missing", async () => {
    state.probeError = Object.assign(new Error("column jobs.hidden does not exist"), { code: "42703" });
    const res = await get();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.available).toBe(false);
    expect(body.jobs).toEqual([]);
    expect(body.reason).toMatch(/migration has not been applied/);
  });

  it("answers available:true with an empty list once the column exists", async () => {
    const body = await (await get()).json();
    expect(body.available).toBe(true);
    expect(body.jobs).toEqual([]);
  });
});
