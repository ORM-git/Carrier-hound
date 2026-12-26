/**
 * scripts/lib/test-account-guard.cjs
 *
 * A fixture write must refuse to touch an account that is not a known test account, and it must fail loudly.
 *
 * Owner, 26 Dec 2026: on 22 Dec a fabricated resume profile (AARAV SHARMA) was written onto his own account by a
 * fixture path, so his Pro feed has been ranked on a profile that is not his. The write itself was the bug: the script
 * signed in as an account and upserted a fabricated profile for whatever `session.user.id` came back, with nothing
 * checking that the account was a test one. A wrong email in an env var, or a script pointed at the real sign-in, is
 * enough to fabricate a profile on a real reader - and it succeeds silently.
 *
 * The rule here: a fixture write names the account it is about to touch, and the guard refuses unless that account is
 * explicitly allowlisted as a test account. Refusal is an exception with the account, the action and the way to
 * authorize it - never a skip, never a warning, never a silent success.
 *
 * The allowlist is the repo's own test accounts plus anything named in TEST_ACCOUNT_ALLOWLIST (comma-separated emails
 * or user ids). It is deliberately not a pattern: a "+test" address is a convention, not a guarantee, and the account
 * that must never be written to is the owner's.
 */

"use strict";

/** The repo's own test accounts. Add to TEST_ACCOUNT_ALLOWLIST for a run rather than editing this list for one script. */
const DEFAULT_TEST_ACCOUNTS = Object.freeze([
  "xbsuryakant+test@gmail.com",
  "xbsuryakant+free@gmail.com",
]);

/** The owner's own account is look-only. Named here so a refusal can say why, not so it can be allowlisted. */
const LOOK_ONLY_ACCOUNTS = Object.freeze(["xbsuryakant@gmail.com"]);

class FixtureAccountRefused extends Error {
  constructor(message) {
    super(message);
    this.name = "FixtureAccountRefused";
  }
}

function allowlist(env = process.env) {
  const extra = String(env.TEST_ACCOUNT_ALLOWLIST || "")
    .split(",")
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...DEFAULT_TEST_ACCOUNTS, ...extra].map((v) => v.toLowerCase()));
}

/**
 * Refuse unless `account` is a known test account.
 *
 * `account` is `{ email, id }` - whatever the caller actually holds, usually the signed-in session's user. Either one
 * matching the allowlist admits; the email is what a refusal names, because that is the thing a person recognizes.
 */
function assertTestAccount(account, options = {}) {
  const action = options.action || "write a fixture";
  const env = options.env || process.env;
  const email = String(account && account.email ? account.email : "").trim().toLowerCase();
  const id = String(account && account.id ? account.id : "").trim();
  const list = allowlist(env);

  if (!email && !id) {
    throw new FixtureAccountRefused(
      `Refusing to ${action}: the account was not named. A fixture write must name the account it touches, so the guard can check it.`
    );
  }
  if (email && LOOK_ONLY_ACCOUNTS.includes(email)) {
    throw new FixtureAccountRefused(
      `Refusing to ${action} for ${email}: that is the owner's own account and it is look-only. Fixture writes belong on a test account (TEST_ACCOUNT_ALLOWLIST).`
    );
  }
  const emailOk = email ? list.has(email) : false;
  const idOk = id ? list.has(id) : false;
  if (!emailOk && !idOk) {
    throw new FixtureAccountRefused(
      `Refusing to ${action} for ${email || id}: not a known test account. Authorize it with TEST_ACCOUNT_ALLOWLIST (comma-separated emails or user ids) if it really is a test account; never point a fixture at a real reader.`
    );
  }
  return true;
}

module.exports = { assertTestAccount, FixtureAccountRefused, DEFAULT_TEST_ACCOUNTS, LOOK_ONLY_ACCOUNTS };
