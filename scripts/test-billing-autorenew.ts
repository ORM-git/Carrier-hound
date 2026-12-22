/**
 * scripts/test-billing-autorenew.ts
 *
 * Off-switch verification suite for the auto-renew subscription route.
 *
 * NARROWED TO THE OFF-SWITCH, NOT RETIRED (22 Dec 2026): the owner settled billing as one-time
 * prepaid on all three plans, so no plan renews automatically and the subscription route stays
 * switched off. The suite now pins only that off-switch:
 * 1) NEXT_PUBLIC_AUTORENEW_ENABLED is registered strict_true, default off.
 * 2) netlify.toml still routes /api/billing/razorpay/subscription to the function, so the gate
 *    below is what a reader meets there rather than a missing route.
 * 3) The policy pages promise no auto-renewal and exclude false renewal reminders.
 * 4) /api/billing/razorpay/subscription answers 503 AUTORENEW_DISABLED while the flag is off,
 *    including before any credential check, so no reader reaches the flow.
 * 5) The prepaid order route stays isolated from subscription plan IDs and the subscription API.
 *
 * Removed here, because they pinned a flow that is off and that no reader can reach: plan creation
 * and consent storage, plan-amount validation, gateway cancellation semantics, and Netlify function
 * parity. They come back with the feature if the owner ever turns it on.
 *
 * Deliberately not covered: cancellation. The route hands action:"cancel" and DELETE straight to the
 * cancellation handler before the flag checks, and that handler reads no autorenew flag, so a reader
 * can always cancel while the flow is off. That is intended - being able to cancel must never depend
 * on a feature flag - so this suite pins neither behaviour. Do not "fix" it by putting cancellation
 * behind the flag.
 */

import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { getFlagDefinition, isFlagEnabled } from "../src/lib/flags/flags";
import { POST as nextSubscriptionPOST } from "../src/app/api/billing/razorpay/subscription/route";

const ROOT = path.resolve(__dirname, "..");
const IS_NEGATIVE_CONTROL = process.argv.includes("--negative-control");

async function runAutorenewTests() {
  console.log("================================================================================");
  console.log("   BILLING AUTO-RENEW OFF-SWITCH SUITE                                           ");
  console.log("================================================================================\n");

  if (IS_NEGATIVE_CONTROL) {
    console.log("[NEGATIVE CONTROL MODE] Intentionally asserting invalid condition...");
    const def = getFlagDefinition("NEXT_PUBLIC_AUTORENEW_ENABLED");
    assert.strictEqual(
      (def as any)?.defaultEnabled,
      true,
      "Negative control: defaultEnabled should be false, not true"
    );
    return;
  }

  // TEST 1: Flag registration
  console.log("[TEST 1] Verifying NEXT_PUBLIC_AUTORENEW_ENABLED in flags registry...");
  const flagDef = getFlagDefinition("NEXT_PUBLIC_AUTORENEW_ENABLED");
  assert.ok(flagDef, "NEXT_PUBLIC_AUTORENEW_ENABLED must be registered in FLAGS");
  assert.strictEqual(flagDef.rule, "strict_true");
  assert.strictEqual(flagDef.scope, "public-build");
  assert.strictEqual(flagDef.defaultEnabled, false);
  assert.strictEqual(isFlagEnabled("NEXT_PUBLIC_AUTORENEW_ENABLED", {}), false);
  console.log("  ✓ Flag registered, default off.\n");

  // TEST 2: netlify.toml redirect
  console.log("[TEST 2] Verifying netlify.toml redirect for subscription route...");
  const netlifyToml = fs.readFileSync(path.join(ROOT, "netlify.toml"), "utf8");
  assert.ok(netlifyToml.includes('from = "/api/billing/razorpay/subscription"'));
  assert.ok(netlifyToml.includes('to = "/.netlify/functions/billing-razorpay-subscription"'));
  console.log("  ✓ Redirect present.\n");

  // TEST 3: Policy pages copy
  console.log("[TEST 3] Verifying the policy pages promise no auto-renewal, and still exclude false reminders...");
  const termsFile = fs.readFileSync(path.join(ROOT, "src/app/terms-and-conditions/page.tsx"), "utf8");
  const refundFile = fs.readFileSync(path.join(ROOT, "src/app/refund-policy/page.tsx"), "utf8");

  assert.ok(termsFile.includes("799"), "Terms must mention 799 price");
  // Owner, 22 Dec 2026: no plan renews automatically - billing is one-time prepaid on all three plans - so the
  // policy pages must not describe an auto-renewing subscription at all.
  assert.ok(!termsFile.includes("auto-renew"), "Terms must NOT promise auto-renew");
  assert.ok(!termsFile.includes("12 monthly billing cycles"), "Terms must NOT promise a 12-cycle subscription");
  assert.ok(!termsFile.includes("How to cancel auto-renewal"), "Terms must NOT explain cancelling an auto-renewal that does not exist");
  assert.ok(!termsFile.includes("reminder"), "Terms must NOT promise false email renewal reminders");

  assert.ok(refundFile.includes("799"), "Refund must mention 799 price");
  assert.ok(!refundFile.includes("auto-renew"), "Refund must NOT promise auto-renew");
  assert.ok(!refundFile.includes("12 monthly cycles"), "Refund must NOT promise a 12-cycle subscription");
  assert.ok(!refundFile.includes("How to cancel auto-renewal"), "Refund must NOT explain cancelling an auto-renewal that does not exist");
  assert.ok(!refundFile.includes("reminders"), "Refund must NOT promise false email renewal reminders");

  console.log("  ✓ Policy pages promise no auto-renewal and exclude false reminders.\n");

  // TEST 4: The off-switch itself.
  console.log("[TEST 4] Verifying /api/billing/razorpay/subscription stays switched off...");
  const originalEnv = { ...process.env };

  try {
    // 4a. Flag unset is the production default. No credentials at all: the gate must answer first,
    // so an anonymous reader is refused with the off-switch, not with an auth challenge.
    delete process.env.NEXT_PUBLIC_AUTORENEW_ENABLED;
    delete process.env.NEXT_PUBLIC_BILLING_ENABLED;
    const reqUnset = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ planCode: "monthly" }),
    });
    const resUnset = await nextSubscriptionPOST(reqUnset);
    assert.strictEqual(resUnset.status, 503, "Flag unset must return 503");
    assert.strictEqual((await resUnset.json()).code, "AUTORENEW_DISABLED");
    console.log("  ✓ Flag unset returns 503 AUTORENEW_DISABLED before any credential check");

    // 4b. Flag explicitly off refuses a signed-in caller carrying a full consent body.
    process.env.NEXT_PUBLIC_AUTORENEW_ENABLED = "false";
    process.env.NEXT_PUBLIC_BILLING_ENABLED = "true";
    const reqFlagOff = new Request("http://localhost:3000/api/billing/razorpay/subscription", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer valid_token" },
      body: JSON.stringify({
        planCode: "monthly",
        consent: { agreed: true, version: "2026-11-autorenew-v1", timestamp: new Date().toISOString() },
      }),
    });
    const resFlagOff = await nextSubscriptionPOST(reqFlagOff);
    assert.strictEqual(resFlagOff.status, 503, "Flag off must return 503");
    assert.strictEqual((await resFlagOff.json()).code, "AUTORENEW_DISABLED");
    console.log("  ✓ Flag OFF returns 503 AUTORENEW_DISABLED even with credentials and consent");

    // 4c. The gate must stay ahead of the auth check in the route source, so no later refactor can
    // move the flag check behind credentials and quietly reopen the flow.
    const routeSource = fs.readFileSync(path.join(ROOT, "src/app/api/billing/razorpay/subscription/route.ts"), "utf8");
    const gateAt = routeSource.indexOf("AUTORENEW_DISABLED");
    const authAt = routeSource.indexOf("Missing or invalid authorization header");
    assert.ok(gateAt > -1, "Subscription route must keep the AUTORENEW_DISABLED gate");
    assert.ok(authAt > -1, "Subscription route must keep its auth check");
    assert.ok(gateAt < authAt, "The auto-renew off-switch must be checked before authorization");
    console.log("  ✓ Off-switch gate is checked before authorization in the route source\n");
  } finally {
    process.env = { ...originalEnv };
  }

  // TEST 5: Prepaid order route isolation
  console.log("[TEST 5] Verifying prepaid order route remains isolated...");
  const orderContent = fs.readFileSync(path.join(ROOT, "src/app/api/billing/razorpay/order/route.ts"), "utf8");
  assert.ok(!orderContent.includes("RAZORPAY_AUTORENEW_PLAN"), "Order route must not import autorenew plan IDs");
  assert.ok(!orderContent.includes("/v1/subscriptions"), "Order route must not call Razorpay subscription API");
  console.log("  ✓ Prepaid order route remains isolated.\n");

  console.log("================================================================================");
  console.log("   ALL AUTO-RENEW TESTS PASSED SUCCESSFULLY!                                    ");
  console.log("================================================================================\n");
}

runAutorenewTests().catch((err) => {
  console.error("Test failure:", err);
  process.exit(1);
});
