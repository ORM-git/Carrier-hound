import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { audit: true, boardCount: 5, existing: null as any, writes: [] as string[], saveError: false };
const audit = vi.fn(async (_o?: unknown) => state.audit);

vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: vi.fn(async () => ({ isAdmin: true, user: { id: "11111111-1111-4111-8111-111111111111" } })),
  getSupabaseAdmin: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: state.existing, error: null }),
          then: (r: any) => r({ count: state.boardCount, error: null }),
        }),
      }),
      upsert: async () => { state.writes.push(`${table}.upsert`); return { error: state.saveError ? { message: "x" } : null }; },
      delete: () => ({ eq: async () => { state.writes.push(`${table}.delete`); return { error: null }; } }),
    }),
  }),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: (o: any) => audit(o) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { PUT } from "../sources/route";

const put = (body: unknown) => PUT(new Request("https://x.test/api/admin/sources", { method: "PUT", body: JSON.stringify(body) }));

beforeEach(() => { state.audit = true; state.boardCount = 5; state.existing = null; state.writes = []; state.saveError = false; audit.mockClear(); });

describe("PUT /api/admin/sources", () => {
  it("rejects a bad type, a non-boolean paused, and a pause with no reason", async () => {
    expect((await put({ atsType: "Bad Type", paused: true, reason: "x" })).status).toBe(400);
    expect((await put({ atsType: "lever", paused: "yes", reason: "x" })).status).toBe(400);
    expect((await put({ atsType: "lever", paused: true, reason: "  " })).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });
  it("refuses an unknown source type", async () => {
    state.boardCount = 0;
    expect((await put({ atsType: "nope", paused: true, reason: "x" })).status).toBe(404);
    expect(state.writes).toEqual([]);
  });
  it("fails closed when the audit row cannot be written", async () => {
    state.audit = false;
    expect((await put({ atsType: "lever", paused: true, reason: "api down" })).status).toBe(503);
    expect(state.writes).toEqual([]);
  });
  it("audits then pauses", async () => {
    const res = await put({ atsType: "lever", paused: true, reason: "api down" });
    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "source.pause", targetId: "lever" }));
    expect(state.writes).toEqual(["source_controls.upsert"]);
  });
  it("audits then resumes (delete), even for a type with no boards that is already controlled", async () => {
    state.boardCount = 0; state.existing = { ats_type: "lever" };
    const res = await put({ atsType: "lever", paused: false });
    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "source.resume" }));
    expect(state.writes).toEqual(["source_controls.delete"]);
  });
  it("reports a save failure", async () => {
    state.saveError = true;
    expect((await put({ atsType: "lever", paused: true, reason: "r" })).status).toBe(503);
  });
});
