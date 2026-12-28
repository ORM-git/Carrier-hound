/**
 * A fixture write must refuse to touch an account that is not a known test account, and it must fail loudly.
 *
 * Owner, 26 Dec 2026: on 22 Dec a fabricated resume profile (AARAV SHARMA) landed on his own account through a fixture
 * path, so his Pro feed has been ranked on a profile that is not his. The write was the bug - the script upserted for
 * whatever `session.user.id` came back, with nothing checking that the account was a test one, and it succeeded
 * silently.
 *
 * These cells are the guard's contract: a test account passes, a real one is refused with its name in the message, and
 * an unnamed account is refused rather than guessed at. The last cell pins the call site, because a guard nobody calls
 * protects nothing.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const guard = require("../../../scripts/lib/test-account-guard.cjs") as {
  assertTestAccount: (account: { email?: string; id?: string }, options?: { action?: string; env?: any }) => boolean;
  DEFAULT_TEST_ACCOUNTS: string[];
  LOOK_ONLY_ACCOUNTS: string[];
};

const noEnv = {};

describe("assertTestAccount", () => {
  it("admits the repo's own test account", () => {
    expect(guard.assertTestAccount({ email: guard.DEFAULT_TEST_ACCOUNTS[0] }, { env: noEnv })).toBe(true);
  });

  it("refuses the owner's own account, and says why", () => {
    expect(() => guard.assertTestAccount({ email: guard.LOOK_ONLY_ACCOUNTS[0] }, { env: noEnv })).toThrow(
      /owner's own account and it is look-only/
    );
  });

  it("refuses a reader who is not on the allowlist", () => {
    expect(() => guard.assertTestAccount({ email: "someone@example.com", id: "user-123" }, { env: noEnv })).toThrow(
      /not a known test account/
    );
  });

  it("refuses an unnamed account instead of guessing", () => {
    expect(() => guard.assertTestAccount({}, { env: noEnv })).toThrow(/the account was not named/);
  });

  it("lets TEST_ACCOUNT_ALLOWLIST authorize another test account", () => {
    const env = { TEST_ACCOUNT_ALLOWLIST: "qa-runner@example.com, 3f2a-user-id" };
    expect(guard.assertTestAccount({ email: "qa-runner@example.com" }, { env })).toBe(true);
    expect(guard.assertTestAccount({ id: "3f2a-user-id" }, { env })).toBe(true);
    // And it does not widen to everything.
    expect(() => guard.assertTestAccount({ email: "someone@example.com" }, { env })).toThrow(/not a known test account/);
  });

  it("is called before the live candidate_profiles upsert, on the session's own user", () => {
    const script = readFileSync(resolve(__dirname, "../../../scripts/run-full-pro-regression.js"), "utf8");
    const guardAt = script.indexOf("assertTestAccount(");
    const upsertAt = script.indexOf("from('candidate_profiles').upsert(");
    expect(guardAt).toBeGreaterThan(-1);
    expect(upsertAt).toBeGreaterThan(-1);
    expect(guardAt).toBeLessThan(upsertAt);
    // The account checked is the one the script signed in as, not the constant it meant to use.
    expect(script).toContain("email: proSession.user.email, id: proSession.user.id");
  });
});
