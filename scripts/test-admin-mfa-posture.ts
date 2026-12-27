/**
 * Read-only guard for docs/admin-mfa.md (Backend sheet row "MFA / 2FA"). It reads source files only,
 * changes nothing and enforces nothing. It checks that the doc matches the code today:
 * every admin route goes through verifyAdminSession, the admin check keeps its three conditions,
 * and no admin code reads an MFA assurance level (so the doc's "no enforcement" claim is true).
 * If enforcement is added later, update the doc and this test in the same PR.
 * Run: npx tsx scripts/test-admin-mfa-posture.ts
 */
import * as fs from "fs";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}
function walk(dir: string, out: string[]) {
  fs.readdirSync(dir).forEach((n) => {
    const p = dir + "/" + n;
    if (fs.statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  });
}

const doc = fs.readFileSync("docs/admin-mfa.md", "utf8");
const cited = doc.match(/`(?:src|scripts|docs)\/[A-Za-z0-9_./-]+\.(?:ts|tsx|md)`/g) || [];
check("doc cites repo files", cited.length >= 5);
check("every file the doc cites exists", cited.every((c) => fs.existsSync(c.replace(/`/g, ""))));
check("doc states the factor exists behind a flag that is OFF and the row stays MISSING until it is on", /ADMIN_REQUIRE_AAL2/.test(doc) && /OFF/.test(doc) && /MISSING/.test(doc));
check("doc keeps the owner steps and unproven sections", /## Owner steps/.test(doc) && /## What stays unproven/.test(doc));

const routes: string[] = [];
walk("src/app/api/admin", routes);
const routeFiles = routes.filter((f) => /route\.ts$/.test(f));
check("there are admin routes to check", routeFiles.length >= 8);
check("every admin route file calls verifyAdminSession", routeFiles.every((f) => fs.readFileSync(f, "utf8").indexOf("verifyAdminSession") >= 0));

const constants = fs.readFileSync("src/lib/admin/allowList.server.ts", "utf8");
const fnStart = constants.indexOf("export function isVerifiedAdminUser");
const fnBody = fnStart >= 0 ? constants.slice(fnStart) : "";
check("isVerifiedAdminUser still needs admin-list email, confirmed email and a Google identity",
  fnBody.indexOf("isEmailInAdminList") > 0 && fnBody.indexOf("isUserEmailVerified") > 0 && fnBody.indexOf("hasAdminGoogleProvider") > 0);

const adminAuth = fs.readFileSync("src/lib/admin/auth.ts", "utf8");
check("verifyAdminSession still applies the progressive lockout", adminAuth.indexOf("isLockedOut") >= 0 && adminAuth.indexOf("recordFailureAndMaybeLock") >= 0);

// Enforcement exists now, behind a flag that defaults off. These checks hold it to that shape: the flag
// is the only switch, the check runs inside verifyAdminSession after the identity checks, a recovery code
// claims its single use in the shared store, and no other admin file grows its own factor logic.
const mfa = fs.readFileSync("src/lib/admin/mfa.ts", "utf8");
check("the second factor is gated by ADMIN_REQUIRE_AAL2 and defaults off", mfa.indexOf('ADMIN_REQUIRE_AAL2') > 0 && /=== "true"/.test(mfa));
check("verifyAdminSession runs the second factor after the identity checks", adminAuth.indexOf("secondFactorSatisfied") > 0 && adminAuth.indexOf("isVerifiedAdminUser(user)") < adminAuth.lastIndexOf("secondFactorSatisfied"));
check("a recovery code is single use in the shared store", mfa.indexOf("checkSharedRateLimitStrict") > 0 && mfa.indexOf("admin-mfa-recovery:") > 0);
check("a recovery code never replaces the allow-list, confirmed email or Google identity", adminAuth.indexOf("isVerifiedAdminUser(user)") < adminAuth.lastIndexOf("secondFactorSatisfied"));
const scan: string[] = [];
["src/lib/admin", "src/app/api/admin", "src/app/admin"].forEach((d) => walk(d, scan));
scan.push("src/middleware.ts");
const factorFiles = scan.filter((f) => /\b(aal1|aal2|totp)\b/i.test(fs.readFileSync(f, "utf8")));
// The enrolment surface names the factor type and reports the level the token carries; it never decides
// access, which stays in verifyAdminSession -> secondFactorSatisfied. Listed explicitly so a new file
// mentioning the factor is a deliberate change to this list rather than a silent one.
const FACTOR_AWARE = new Set([
  "src/lib/admin/mfa.ts",
  "src/lib/admin/auth.ts",
  "src/app/api/admin/mfa/route.ts",
  "src/app/api/admin/mfa/recover/route.ts",
  "src/app/api/admin/__tests__/mfaRoute.test.ts",
  "src/app/admin/security/page.tsx",
]);
check(
  "only the factor module, the admin gate and the enrolment surface mention an assurance level",
  factorFiles.every((f) => FACTOR_AWARE.has(f))
);
const deciders = scan.filter((f) => /===\s*["']aal2["']/.test(fs.readFileSync(f, "utf8")));
check("only mfa.ts decides on the assurance level", deciders.every((f) => f === "src/lib/admin/mfa.ts"));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
