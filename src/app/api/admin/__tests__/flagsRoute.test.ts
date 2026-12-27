import { beforeEach, describe, expect, it, vi } from "vitest";

const state = { audit: true, writes: [] as string[], saveError: false, rows: [] as any[], readError: null as any };
const audit = vi.fn(async (_o?: unknown) => state.audit);

vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: vi.fn(async () => ({ isAdmin: true, user: { id: "11111111-1111-4111-8111-111111111111" } })),
  getSupabaseAdmin: () => ({
    from: (table: string) => ({
      select: async () => ({ data: state.rows, error: state.readError }),
      upsert: async () => { state.writes.push(`${table}.upsert`); return { error: state.saveError ? { message: "x" } : null }; },
      delete: () => ({ eq: async () => { state.writes.push(`${table}.delete`); return { error: null }; } }),
    }),
  }),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: (o: any) => audit(o) }));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { GET, PUT } from "../flags/route";

const put = (body: unknown) => PUT(new Request("https://x.test/api/admin/flags", { method: "PUT", body: JSON.stringify(body) }));

beforeEach(() => { state.audit = true; state.writes = []; state.saveError = false; state.rows = []; state.readError = null; audit.mockClear(); });

describe("PUT /api/admin/flags", () => {
  it("refuses a flag that is not on the runtime allowlist", async () => {
    expect((await put({ flag: "NEXT_PUBLIC_BILLING_ENABLED", value: false })).status).toBe(400);
    expect((await put({ flag: "", value: true })).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
    expect(state.writes).toEqual([]);
  });

  it("refuses a non-boolean value", async () => {
    expect((await put({ flag: "PLATFORM_JOBS_API_PAUSED", value: "true" })).status).toBe(400);
    expect(state.writes).toEqual([]);
  });

  it("requires a reason to switch a platform switch on", async () => {
    expect((await put({ flag: "PLATFORM_JOBS_API_PAUSED", value: true })).status).toBe(400);
    expect((await put({ flag: "PLATFORM_JOBS_API_PAUSED", value: true, reason: "   " })).status).toBe(400);
    expect(audit).not.toHaveBeenCalled();
  });

  it("fails closed when the audit row cannot be written", async () => {
    state.audit = false;
    expect((await put({ flag: "PLATFORM_JOBS_API_PAUSED", value: true, reason: "db incident" })).status).toBe(503);
    expect(state.writes).toEqual([]);
  });

  it("audits then saves a switch on, and a switch off without a reason", async () => {
    expect((await put({ flag: "PLATFORM_JOBS_API_PAUSED", value: true, reason: "db incident" })).status).toBe(200);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "flag_override.set", targetId: "PLATFORM_JOBS_API_PAUSED" }));
    expect((await put({ flag: "PLATFORM_JOBS_API_PAUSED", value: false })).status).toBe(200);
    expect(state.writes).toEqual(["admin_flag_overrides.upsert", "admin_flag_overrides.upsert"]);
  });

  it("clears an override back to the environment value", async () => {
    const res = await put({ flag: "PUBLIC_EDGE_CACHE_DISABLED", value: null });
    expect(res.status).toBe(200);
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "flag_override.clear" }));
    expect(state.writes).toEqual(["admin_flag_overrides.delete"]);
  });

  it("refuses a row that can never take effect because the environment sets the switch on", async () => {
    process.env.PLATFORM_SIGNUPS_PAUSED = "true";
    try {
      const res = await put({ flag: "PLATFORM_SIGNUPS_PAUSED", value: false });
      expect(res.status).toBe(409);
      expect((await res.json()).error).toMatch(/cannot cancel it/);
      expect(audit).not.toHaveBeenCalled();
      expect(state.writes).toEqual([]);
      // switching it on is a harmless no-op row and is still accepted
      expect((await put({ flag: "PLATFORM_SIGNUPS_PAUSED", value: true, reason: "keep on" })).status).toBe(200);
      const body = await (await put({ flag: "PLATFORM_SIGNUPS_PAUSED", value: true, reason: "keep on" })).json();
      expect(body.note).toMatch(/environment already sets this switch on/);
    } finally {
      delete process.env.PLATFORM_SIGNUPS_PAUSED;
    }
  });

  it("reports a save failure instead of claiming success", async () => {
    state.saveError = true;
    expect((await put({ flag: "PLATFORM_INGEST_PAUSED", value: true, reason: "r" })).status).toBe(503);
  });
});

describe("GET /api/admin/flags", () => {
  it("shows the environment value, the override and the effective state", async () => {
    state.rows = [{ flag: "PLATFORM_SIGNUPS_PAUSED", enabled: true, reason: "incident", updated_by: null, updated_at: null }];
    const res = await GET(new Request("https://x.test/api/admin/flags"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.tableReady).toBe(true);
    expect(body.editable.map((f: any) => f.flag)).toContain("PLATFORM_JOBS_API_PAUSED");
    const signups = body.flags.find((f: any) => f.flag === "PLATFORM_SIGNUPS_PAUSED");
    expect(signups.runtime).toBe(true);
    expect(signups.enabled).toBe(false);
    expect(signups.effective).toBe(true);
    const billing = body.flags.find((f: any) => f.flag === "NEXT_PUBLIC_BILLING_ENABLED");
    expect(billing.runtime).toBe(false);
  });

  it("reports the table as not ready instead of failing when it is missing", async () => {
    state.readError = { message: "relation does not exist" };
    const res = await GET(new Request("https://x.test/api/admin/flags"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.tableReady).toBe(false);
    expect(body.overrides).toEqual([]);
  });
});
