import { beforeEach, describe, expect, it, vi } from "vitest";

const state = {
  factors: [] as any[],
  listError: null as any,
  deleteError: null as any,
  deleted: [] as string[],
  isAdmin: true,
  claims: new Set<string>(),
};

vi.mock("@/lib/admin/auth", () => ({
  verifyAdminSession: vi.fn(async () => ({ isAdmin: state.isAdmin, user: { id: "user-1" } })),
  getSupabaseAdmin: () => ({
    auth: { admin: { mfa: {
      listFactors: async () => ({ data: { factors: state.factors }, error: state.listError }),
      deleteFactor: async ({ id }: { id: string }) => {
        if (state.deleteError) return { data: null, error: state.deleteError };
        state.deleted.push(id);
        return { data: { id }, error: null };
      },
    } } },
  }),
  extractToken: () => token("aal1"),
}));

vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: vi.fn(async (key: string) => {
    if (state.claims.has(key)) return { allowed: false, retryAfter: 60, currentCount: 1 };
    state.claims.add(key);
    return { allowed: true, retryAfter: 0, currentCount: 1 };
  }),
}));

vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: vi.fn() }));

const { hashRecoveryCode } = await import("@/lib/admin/mfa");
import { GET } from "../mfa/route";
import { POST } from "../mfa/recover/route";

function token(aal: string): string {
  const payload = Buffer.from(JSON.stringify({ aal })).toString("base64url");
  return `h.${payload}.s`;
}

const CODES = ["AAAA-BBBB-CCCC", "DDDD-EEEE-FFFF", "GGGG-HHHH-IIII"];
let hashes: string[] = [];

function setEnv(over: Record<string, string | undefined> = {}) {
  const env: Record<string, string | undefined> = {
    ADMIN_REQUIRE_AAL2: "true",
    ADMIN_MFA_RECOVERY_CODE_HASHES: hashes.join(","),
    ADMIN_MFA_RECOVERY_EXPIRES_AT: new Date(Date.now() + 86_400_000).toISOString(),
    ...over,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}

const post = (code?: string) =>
  POST(new Request("https://x.test/api/admin/mfa/recover", { method: "POST", headers: code ? { "x-admin-recovery-code": code } : {} }));

beforeEach(async () => {
  state.factors = [];
  state.listError = null;
  state.deleteError = null;
  state.deleted = [];
  state.isAdmin = true;
  state.claims.clear();
  hashes = await Promise.all(CODES.map(hashRecoveryCode));
  setEnv();
});

describe("GET /api/admin/mfa", () => {
  it("refuses a caller who is not an admin, and reports nothing", async () => {
    state.isAdmin = false;
    expect((await GET(new Request("https://x.test/api/admin/mfa"))).status).toBe(403);
  });

  it("reports this caller's factors, their verified count, the token's level and the readiness", async () => {
    state.factors = [
      { id: "f1", factor_type: "totp", status: "verified", friendly_name: "Phone", created_at: "2026-12-01T00:00:00Z" },
      { id: "f2", factor_type: "totp", status: "unverified" },
      { id: "f3", factor_type: "phone", status: "verified" },
    ];
    const body = await (await GET(new Request("https://x.test/api/admin/mfa"))).json();
    expect(body.factors.map((f: any) => f.id)).toEqual(["f1", "f2"]);
    expect(body.verifiedFactors).toBe(1);
    expect(body.assuranceLevel).toBe("aal1");
    expect(body.readiness).toMatchObject({ enforced: true, reason: "enforced" });
  });
});

describe("POST /api/admin/mfa/recover", () => {
  it("refuses a caller who is not an admin and deletes nothing", async () => {
    state.isAdmin = false;
    state.factors = [{ id: "f1", factor_type: "totp", status: "verified" }];
    expect((await post(CODES[0])).status).toBe(403);
    expect(state.deleted).toEqual([]);
  });

  it("refuses to reset when the recovery path is not provisioned", async () => {
    setEnv({ ADMIN_MFA_RECOVERY_CODE_HASHES: hashes[0] });
    state.factors = [{ id: "f1", factor_type: "totp", status: "verified" }];
    const res = await post(CODES[0]);
    expect(res.status).toBe(409);
    expect(state.deleted).toEqual([]);
  });

  it("refuses a wrong code and deletes nothing", async () => {
    state.factors = [{ id: "f1", factor_type: "totp", status: "verified" }];
    const res = await post("ZZZZ-ZZZZ-ZZZZ");
    expect(res.status).toBe(403);
    expect((await res.json()).error).toContain("no_match");
    expect(state.deleted).toEqual([]);
  });

  it("refuses a code that has already been spent", async () => {
    state.factors = [{ id: "f1", factor_type: "totp", status: "verified" }];
    expect((await post(CODES[0])).status).toBe(200);
    const second = await post(CODES[0]);
    expect(second.status).toBe(403);
    expect((await second.json()).error).toContain("already_used");
  });

  it("clears every TOTP factor on a valid code, so a fresh enrolment is the only way back", async () => {
    state.factors = [
      { id: "f1", factor_type: "totp", status: "verified" },
      { id: "f2", factor_type: "totp", status: "unverified" },
      { id: "f3", factor_type: "phone", status: "verified" },
    ];
    const res = await post(CODES[1]);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ redeemed: true, factorsRemoved: 2 });
    expect(state.deleted).toEqual(["f1", "f2"]);
  });

  it("says so when the code was accepted but the factor list could not be read", async () => {
    state.listError = { message: "boom" };
    const res = await post(CODES[2]);
    expect(res.status).toBe(502);
  });
});
