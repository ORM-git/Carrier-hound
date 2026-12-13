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
  secondFactorReadiness,
  secondFactorSatisfied,
  MIN_RECOVERY_CODES,
} = await import("@/lib/admin/mfa");

function token(aal: string | null): string {
  const payload = Buffer.from(JSON.stringify({ aal, sub: "user-1" })).toString("base64url");
  return `header.${payload}.signature`;
}

const CODE = "ABCD-EFGH-IJKL";
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();
const PAST = new Date(Date.now() - 86_400_000).toISOString();

let hashes: string[] = [];

// The factor only enforces when the recovery path is provisioned: MIN_RECOVERY_CODES configured and unexpired
// code hashes. Usage is not counted anywhere here - the fixtures carry a full set of hashes, not a set of
// unused ones. The under-provisioned case has its own tests below.
const OTHER_CODES = ["MNOP-QRST-UVWX", "YZAB-CDEF-GHIJ"];

beforeEach(async () => {
  claims.clear();
  storeDown.value = false;
  hashes = [await hashRecoveryCode(CODE), ...(await Promise.all(OTHER_CODES.map(hashRecoveryCode)))];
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

  it("enforces only when the flag is on and the recovery path is provisioned", () => {
    // Off is the deliberate state and the only silent one.
    expect(secondFactorReadiness({})).toMatchObject({ enforced: false, reason: "flag_off" });
    // On with a full set: enforced.
    expect(secondFactorReadiness(env())).toMatchObject({ enforced: true, reason: "enforced", recoveryCodesConfigured: MIN_RECOVERY_CODES });
    // On with too few codes: NOT enforced, and it says why rather than quietly doing nothing.
    expect(secondFactorReadiness(env({ ADMIN_MFA_RECOVERY_CODE_HASHES: hashes[0] }))).toMatchObject({
      enforced: false,
      reason: "not_enough_codes",
      recoveryCodesConfigured: 1,
    });
    // On with a full set that has expired: NOT enforced either.
    expect(secondFactorReadiness(env({ ADMIN_MFA_RECOVERY_EXPIRES_AT: PAST }))).toMatchObject({
      enforced: false,
      reason: "codes_expired",
    });
    // On with no expiry bound at all: treated as expired, not as unlimited.
    expect(secondFactorReadiness(env({ ADMIN_MFA_RECOVERY_EXPIRES_AT: "" }))).toMatchObject({
      enforced: false,
      reason: "codes_expired",
    });
  });

  it("admits the request instead of locking the only admin out when the factor cannot be enforced", async () => {
    // The flag is on but there is one code: enforcing here is one lost phone away from a lockout with no way
    // back that does not involve editing environment variables. It admits, and the reason says which state.
    const underProvisioned = env({ ADMIN_MFA_RECOVERY_CODE_HASHES: hashes[0] });
    expect(await secondFactorSatisfied(token("aal1"), null, { env: underProvisioned })).toEqual({
      ok: true,
      reason: "not_enforced:not_enough_codes",
    });
    expect(await secondFactorSatisfied(token("aal1"), null, { env: env({ ADMIN_MFA_RECOVERY_EXPIRES_AT: PAST }) })).toEqual({
      ok: true,
      reason: "not_enforced:codes_expired",
    });
  });

  it("still refuses an aal1 session once the recovery path is provisioned", async () => {
    const r = await secondFactorSatisfied(token("aal1"), null, { env: env() });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("no_match");
  });

  it("fails closed when the shared store is down, rather than letting a code be reused", async () => {
    storeDown.value = true;
    const r = await redeemRecoveryCode(CODE, { env: env() });
    expect(r).toEqual({ ok: false, reason: "unavailable" });
  });
});
