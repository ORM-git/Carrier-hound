// Owner, 28 Dec 2026: "onboarding shouldn't be before payment". The gate that diverted a signed-in, not-yet-onboarded
// reader from /pricing to /onboarding was removed from src/middleware.ts that day, restoring payment before setup.
// The order has now changed twice in two days (27 Dec setup first, 28 Dec payment first), so a comment is not enough:
// this contract fails the moment the diversion is wired back in, and the next person has to argue with the owner
// rather than with a stale comment. The page itself cannot be rendered here (middleware needs next/server and a
// database), so this is a contract over the source, the same shape as the other source contracts in src/app/__tests__.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

const middleware = readFileSync("src/middleware.ts", "utf8");
const decision = readFileSync("src/lib/auth/setupBeforePayment.ts", "utf8");

describe("payment comes before matches setup (owner, 28 Dec 2026)", () => {
  it("does not send a signed-in reader from /pricing to setup", () => {
    // Both halves of the old gate: the predicate and the href it redirected to. Either one coming back is the
    // diversion returning, whether it is wired whole or half-rebuilt.
    expect(middleware).not.toContain("setupComesFirst");
    expect(middleware).not.toContain("setupHrefForPricing");
  });

  it("keeps the plans page on the public-route branch, so a guest still reaches it", () => {
    expect(middleware).toContain('if (!isProtectedRoute(gatePath)) {');
  });

  it("keeps the decision itself in the repo rather than deleting it", () => {
    expect(decision).toContain("export function setupComesFirst(");
    expect(decision).toContain("export function setupHrefForPricing(");
  });

  it("records that the gate is disabled, so a reader of the module is not misled", () => {
    expect(decision).toContain("DISABLED as a gate on 28 Dec 2026");
  });
});
