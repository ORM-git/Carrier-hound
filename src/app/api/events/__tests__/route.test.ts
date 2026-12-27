import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ inserted: [] as any[], tokenUser: "u1" as string | null, insertError: null as any }));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimit: async () => ({ allowed: true, retryAfter: 0 }), TRACK_RATE_LIMIT: { maxRequests: 100, windowSeconds: 60 }, trackRateLimitStore: {} }));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getClientIpFromRequest: () => "1.1.1.1", checkRateLimit: () => ({ allowed: true }),
  getSupabaseAdminClient: () => ({
    auth: { getUser: async (t: string) => (t === "good" && m.tokenUser ? { data: { user: { id: m.tokenUser } }, error: null } : { data: { user: null }, error: { message: "bad" } }) },
    from: () => ({ insert: async (rows: any[]) => (m.inserted.push(...rows), { error: m.insertError }) }),
  }),
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

import { POST } from "../route";
const J = "11111111-1111-4111-8111-111111111111";
const post = (body: unknown, token: string | null = "good") =>
  POST(new Request("http://localhost/api/events", { method: "POST", headers: token ? { Authorization: `Bearer ${token}` } : {}, body: typeof body === "string" ? body : JSON.stringify(body) }));

describe("POST /api/events", () => {
  beforeEach(() => { m.inserted = []; m.tokenUser = "u1"; m.insertError = null; });
  it("stores validated events under the session user, ignoring any body user id", async () => {
    const res = await post({ userId: "attacker", events: [{ type: "job_click", user_id: "attacker", path: "/jobs", properties: { jobId: J } }, { type: "bogus" }] });
    expect(res.status).toBe(200);
    expect(m.inserted).toHaveLength(1);
    expect(m.inserted[0]).toMatchObject({ user_id: "u1", event_type: "job_click" });
    expect(JSON.stringify(m.inserted)).not.toContain("attacker");
  });
  it("stores nothing without a valid session (anonymous, bad token)", async () => {
    expect((await post({ events: [{ type: "login", properties: {} }] }, null)).status).toBe(204);
    expect((await post({ events: [{ type: "login", properties: {} }] }, "forged")).status).toBe(204);
    expect(m.inserted).toHaveLength(0);
  });
  it("ignores malformed or oversized bodies", async () => {
    expect((await post("{not json")).status).toBe(204);
    expect((await post("x".repeat(40_000))).status).toBe(204);
  });

  it.each(["42P01", "PGRST205"])("a missing user_events table (%s) is a loud 503, never a silent 200", async (code) => {
    m.insertError = { code, message: "no table" };
    const res = await post({ events: [{ type: "login", properties: {} }] });
    expect(res.status).toBe(503);
    const json = await res.json();
    expect(json.ok).toBe(false);
    expect(json.error).toBe("user_events_table_missing");
  });

  it("other insert errors stay fail-open with stored 0", async () => {
    m.insertError = { code: "23505", message: "dup" };
    const res = await post({ events: [{ type: "login", properties: {} }] });
    expect(res.status).toBe(200);
    expect((await res.json()).stored).toBe(0);
  });
});
