/**
 * Offline behavioral test for Feature Flags System (Backend sheet row 48: Feature Flags).
 *
 * Verifies runtime snapshot generation, scope filtering, strict vs truthy rule enforcement,
 * and typo protection.
 *
 * Run: npx tsx scripts/test-feature-flags-system.ts
 * Run negative control: npx tsx scripts/test-feature-flags-system.ts --negative-control (exits 1)
 */

import {
  FLAGS,
  isFlagEnabled,
  getFeatureFlagsSnapshot,
  getFlagsByScope,
  isKnownFeatureFlag,
} from "../src/lib/flags/flags";

const isNegativeControl = process.argv.includes("--negative-control");

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}`);
  }
}

// 1. Snapshot generation with default empty env
const emptyEnv: Record<string, string | undefined> = {};
const defaultSnapshot = getFeatureFlagsSnapshot(emptyEnv);
check("snapshot returns an entry for every registered flag", Object.keys(defaultSnapshot).length === FLAGS.length);
/**
 * Every flag defaults to off, with one class of exception: a kill switch.
 *
 * A kill switch is on unless someone turns it off - `rule: "off_set"` with `defaultEnabled: true` - because a
 * switch that ships off protects nothing. Those are allowed, but they are enumerated here by name with the
 * reason, so "defaults to true" stays a decision somebody made rather than a property a flag can quietly
 * acquire. Ordinary feature flags are unaffected: anything defaulting to true that is not in this list fails.
 */
const ON_BY_DEFAULT_KILL_SWITCHES: Record<string, string> = {
  // The feed's widening ladder. It ships on so a short page fills, and OFF_SET_WORDS turns it off in one env
  // value without a deploy. Its registry entry and its runtime gate are pinned to each other in
  // src/lib/flags/__tests__/tierContinuationFlag.test.ts.
  TIER_CONTINUATION_ENABLED: "kill switch: the feed widening ladder ships on and is turned off by env",
};

const defaultsTrue = Object.entries(defaultSnapshot)
  .filter(([, v]) => v !== false)
  .map(([k]) => k)
  .sort();
check(
  "only the named kill switches default to true, and each one is registered as an off_set kill switch",
  defaultsTrue.every((name) => {
    if (!ON_BY_DEFAULT_KILL_SWITCHES[name]) return false;
    const def = FLAGS.find((f) => f.envVar === name);
    return Boolean(def) && (def as any).rule === "off_set" && (def as any).defaultEnabled === true;
  })
);
check(
  "every flag that defaults to true is named in the kill-switch list",
  defaultsTrue.every((name) => name in ON_BY_DEFAULT_KILL_SWITCHES)
);
check(
  "every named kill switch is still a registered flag that defaults to true",
  Object.keys(ON_BY_DEFAULT_KILL_SWITCHES).every((name) => defaultsTrue.includes(name))
);
check(
  "all other default flag values evaluate to false",
  Object.entries(defaultSnapshot).every(([k, v]) => (k in ON_BY_DEFAULT_KILL_SWITCHES ? true : v === false))
);

// 2. Strict true rule evaluation
const strictFlag = "NEXT_PUBLIC_BILLING_ENABLED";
check("strict flag is false with empty env", isFlagEnabled(strictFlag, emptyEnv) === false);
check("strict flag is true with exact 'true'", isFlagEnabled(strictFlag, { [strictFlag]: "true" }) === true);
check("strict flag is false with '1'", isFlagEnabled(strictFlag, { [strictFlag]: "1" }) === false);
check("strict flag is false with 'yes'", isFlagEnabled(strictFlag, { [strictFlag]: "yes" }) === false);
check("strict flag is false with 'TRUE' (strict lowercase requirement)", isFlagEnabled(strictFlag, { [strictFlag]: "TRUE" }) === false);

// 3. Truthy words rule evaluation (AI_GLOBAL_DISABLE)
const truthyFlag = "AI_GLOBAL_DISABLE";
check("truthy flag is false with empty env", isFlagEnabled(truthyFlag, emptyEnv) === false);
check("truthy flag is true with 'true'", isFlagEnabled(truthyFlag, { [truthyFlag]: "true" }) === true);
check("truthy flag is true with '1'", isFlagEnabled(truthyFlag, { [truthyFlag]: "1" }) === true);
check("truthy flag is true with 'yes'", isFlagEnabled(truthyFlag, { [truthyFlag]: "yes" }) === true);
check("truthy flag is true with 'on'", isFlagEnabled(truthyFlag, { [truthyFlag]: "on" }) === true);
check("truthy flag is true with ' YES ' (trimmed, case-insensitive)", isFlagEnabled(truthyFlag, { [truthyFlag]: " YES " }) === true);
check("truthy flag is false with '0'", isFlagEnabled(truthyFlag, { [truthyFlag]: "0" }) === false);
check("truthy flag is false with 'false'", isFlagEnabled(truthyFlag, { [truthyFlag]: "false" }) === false);

// 4. Typo protection: unknown flag throws
let threw = false;
try {
  isFlagEnabled("UNKNOWN_NONEXISTENT_FLAG", emptyEnv);
} catch {
  threw = true;
}
check("isFlagEnabled throws for unknown flag name to prevent silent typos", threw === true);

// 5. Scope filtering
const serverFlags = getFlagsByScope("server");
const publicFlags = getFlagsByScope("public-build");
check("server flags returned by scope filter", serverFlags.length > 0 && serverFlags.every((f) => f.scope === "server"));
check("public flags returned by scope filter", publicFlags.length > 0 && publicFlags.every((f) => f.scope === "public-build"));
check("scope union covers all registered flags", serverFlags.length + publicFlags.length === FLAGS.length);

// 6. Validation helper
check("isKnownFeatureFlag returns true for valid flag", isKnownFeatureFlag("NEXT_PUBLIC_BILLING_ENABLED") === true);
check("isKnownFeatureFlag returns false for invalid flag", isKnownFeatureFlag("FAKE_FLAG_NAME") === false);

// 7. Negative control
if (isNegativeControl) {
  console.log("NEGATIVE CONTROL: injecting deliberate assertion failure");
  check("negative control forced failure", false);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) {
  process.exit(1);
}
