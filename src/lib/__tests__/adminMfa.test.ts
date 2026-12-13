import { beforeEach, describe, expect, it, vi } from "vitest";

const claims = new Set<string>();
const storeDown = { value: false };

vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: vi.fn(async (key: string) => {
    if (storeDown.value) throw new Error("store unavailable");
    if (claims.has(key)) return { allowed: false, retryAfter: 60, currentCount: 1 };
    claims.add(key);
    return { allowed: true, retryAfter: 0, currentCount: 1 };
  }),
}));

const {
  hashRecoveryCode,
  readAssuranceLevel,
  redeemRecoveryCode,
  requiresSecondFactor,
  secondFactorSatisfied,
} = await import("@/lib/admin/mfa");

function token(aal: string | null): string {
  const payload = Buffer.from(JSON.stringify({ aal, sub: "user-1" })).toString("base64url");
  return `header.${payload}.signature`;
}

const CODE = "ABCD-EFGH-IJKL";
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = new Date(Date.now() - 86_400_000).toISOString();

let hashes: string[] = [];

beforeEach(async () => {
  claims.clear();
  storeDown.value = false;
  hashes = [await hashRecoveryCode(CODE)];
});

function env(extra: Record<string, string | undefined> = {}) {
  return {
    ADMIN_REQUIRE_AAL2: "true",
    ADMIN_MFA_RECOVERY_CODE_HASHES: hashes.join(","),
    ADMIN_MFA_RECOVERY_EXPIRES_AT: FUTURE,
    ...extra,
  } as Record<string, string | undefined>;
}

describe("admin second factor", () => {
  it("is off by default, so nothing changes while the flag is unset", async () => {
    expect(requiresSecondFactor({})).toBe(false);
    expect(requiresSecondFactor({ ADMIN_REQUIRE_AAL2: "false" })).toBe(false);
    expect(await secondFactorSatisfied(token("aal1"), null, { env: {} })).toEqual({ ok: true, reason: "not_required" });
  });

  it("reads the assurance level off the token and refuses an unreadable one", () => {
    expect(readAssuranceLevel(token("aal2"))).toBe("aal2");
    expect(readAssuranceLevel(token("aal1"))).toBe("aal1");
    expect(readAssuranceLevel(token(null))).toBeNull();
    expect(readAssuranceLevel("not-a-jwt")).toBeNull();
    expect(readAssuranceLevel(undefined)).toBeNull();
  });

  it("lets an aal2 session through without a code", async () => {
    expect(await secondFactorSatisfied(token("aal2"), null, { env: env() })).toEqual({ ok: true, reason: "aal2" });
  });

  it("refuses an aal1 session with no code", async () => {
    const r = await secondFactorSatisfied(token("aal1"), null, { env: env() });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("no_match");
  });

  it("accepts a configured recovery code once and never twice", async () => {
    const first = await secondFactorSatisfied(token("aal1"), CODE, { env: env() });
    expect(first).toEqual({ ok: true, reason: "recovery_code" });
    const second = await secondFactorSatisfied(token("aal1"), CODE, { env: env() });
    expect(second.ok).toBe(false);
    expect(second.reason).toBe("already_used");
  });

  it("matches the code with or without the dashes and in any case", async () => {
    const r = await redeemRecoveryCode("abcdefghijkl", { env: env() });
    expect(r.ok).toBe(true);
  });

  it("refuses a code that was never issued", async () => {
    const r = await redeemRecoveryCode("ZZZZ-ZZZZ-ZZZZ", { env: env() });
    expect(r).toEqual({ ok: false, reason: "no_match" });
  });

  it("refuses an expired set", async () => {
    const r = await redeemRecoveryCode(CODE, { env: env({ ADMIN_MFA_RECOVERY_EXPIRES_AT: PAST }) });
    expect(r).toEqual({ ok: false, reason: "expired" });
  });

  it("refuses when no bound is set at all", async () => {
    const r = await redeemRecoveryCode(CODE, { env: env({ ADMIN_MFA_RECOVERY_EXPIRES_AT: "" }) });
    expect(r).toEqual({ ok: false, reason: "expired" });
  });

  it("fails closed when no codes are configured", async () => {
    const r = await redeemRecoveryCode(CODE, { env: env({ ADMIN_MFA_RECOVERY_CODE_HASHES: "" }) });
    expect(r).toEqual({ ok: false, reason: "not_configured" });
  });

  it("fails closed when the shared store is down, rather than letting a code be reused", async () => {
    storeDown.value = true;
    const r = await redeemRecoveryCode(CODE, { env: env() });
    expect(r).toEqual({ ok: false, reason: "unavailable" });
  });
});
