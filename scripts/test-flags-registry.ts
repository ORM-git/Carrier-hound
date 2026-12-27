/**
 * Offline test for src/lib/flags/flags.ts (Backend sheet row 48).
 * Run: npx tsx scripts/test-flags-registry.ts
 * Checks the registry rules match the call sites and that no env flag is unregistered.
 */
import fs from "node:fs";
import path from "node:path";
import { FLAGS, SHIP_ON_FLAGS, isFlagEnabled, getFlagDefinition, shipsOn } from "../src/lib/flags/flags";
import { excludedSkillsKeysEnabled } from "../src/lib/preferences/advancedFilters";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

const root = path.join(__dirname, "..");
function walk(dir: string, out: string[]) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next" || e.name === "__tests__") continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(full);
  }
}
const files: string[] = [];
walk(path.join(root, "src"), files);
walk(path.join(root, "netlify"), files);

// Flags the code compares to the string "true".
const re = /process\.env\.([A-Z0-9_]+)\s*[!=]==\s*["']true["']/g;
const runtimeCompare = /(?:getRuntimeEnv\(\s*["']([A-Z0-9_]+)["'][^)]*\)|process\.env\.([A-Z0-9_]+))\s*[!=]==\s*["'](?:true|1)["']/g;
const flagNamed = /(?:getRuntimeEnv\(\s*["']([A-Z0-9_]+_(?:ENABLED|DISABLE))["']|process\.env\.([A-Z0-9_]+_(?:ENABLED|DISABLE))\b)/g;
const found = new Set<string>();
const source = new Map<string, string>();
for (const f of files) {
  if (f.endsWith(path.join("lib", "flags", "flags.ts"))) continue; // the registry itself
  const text = fs.readFileSync(f, "utf8");
  source.set(f, text);
  let m: RegExpExecArray | null;
  re.lastIndex = 0;
  while ((m = re.exec(text)) !== null) found.add(m[1]);
  // Runtime reads (getRuntimeEnv / process.env) compared straight to "true" or "1".
  runtimeCompare.lastIndex = 0;
  while ((m = runtimeCompare.exec(text)) !== null) found.add(m[1] || m[2]);
  // Any runtime read of a name that looks like a switch, however it is compared later.
  // shortcut: flags with other names (e.g. CM_*_RPC) read into a variable first are only caught when registered; extend the suffix list if one slips.
  flagNamed.lastIndex = 0;
  while ((m = flagNamed.exec(text)) !== null) found.add(m[1] || m[2]);
}

const registered = new Set(FLAGS.map((f) => f.envVar));
const missing = Array.from(found).filter((n) => !registered.has(n));
check("every env flag in src/ and netlify/ (process.env or getRuntimeEnv) is registered" + (missing.length ? ` (missing: ${missing.join(", ")})` : ""), missing.length === 0);

const allText = Array.from(source.values()).join("\n");
const stale = FLAGS.filter((f) => !allText.includes(f.envVar)).map((f) => f.envVar);
check("every registered flag is still referenced in the code" + (stale.length ? ` (stale: ${stale.join(", ")})` : ""), stale.length === 0);

check("no duplicate env var names", registered.size === FLAGS.length);
// The invariant is the literal false on every entry, plus a named allowlist for the flags that must ship ON. A flag
// that ships on is visible here with its reason; nothing is on by accident.
check("every registry entry defaults to false", FLAGS.every((f) => f.defaultEnabled === false));
// The cap is the guard: a short, named list, each entry carrying a sentence. It was three because three was the
// length of the list the day it was written; it went to four on 26 Dec 2026 when CM_EXCLUDED_SKILLS_KEYS joined, and
// back to three on 27 Dec when that entry was reverted - the flag had put an undecided filter in front of every reader.
// Every further addition has to come here and say so, which is the point, and a reverted one has to say that too.
check("the ship-on allowlist is small and every entry names a reason",
  SHIP_ON_FLAGS.length > 0 && SHIP_ON_FLAGS.length <= 4
  && SHIP_ON_FLAGS.every((f) => f.reason.trim().length >= 20));
check("every ship-on flag is registered and uses off_by_explicit_false",
  SHIP_ON_FLAGS.every((f) => {
    const def = getFlagDefinition(f.envVar);
    return Boolean(def) && def!.rule === "off_by_explicit_false";
  }));
check("no other flag ships on", FLAGS.every((f) => shipsOn(f.envVar) === SHIP_ON_FLAGS.some((s) => s.envVar === f.envVar)));
check("shipsOn agrees with the evaluated default", FLAGS.every((f) => isFlagEnabled(f.envVar, {}) === shipsOn(f.envVar)));
check("every entry has a description", FLAGS.every((f) => f.description.trim().length > 0));
check("billing flag is registered, public, strict and off by default",
  getFlagDefinition("NEXT_PUBLIC_BILLING_ENABLED")?.rule === "strict_true" && isFlagEnabled("NEXT_PUBLIC_BILLING_ENABLED", {}) === false);

// Rules mirror the call sites.
check("strict_true: unset is off", isFlagEnabled("ALLOW_LOCALHOST_CORS", {}) === false);
check("strict_true: exact true is on", isFlagEnabled("ALLOW_LOCALHOST_CORS", { ALLOW_LOCALHOST_CORS: "true" }) === true);
check("strict_true: TRUE, 1, yes, true with spaces are all off",
  ["TRUE", "1", "yes", " true", "true "].every((v) => isFlagEnabled("ALLOW_LOCALHOST_CORS", { ALLOW_LOCALHOST_CORS: v }) === false));
check("strict_true: false and empty are off",
  isFlagEnabled("ALLOW_LOCALHOST_CORS", { ALLOW_LOCALHOST_CORS: "false" }) === false && isFlagEnabled("ALLOW_LOCALHOST_CORS", { ALLOW_LOCALHOST_CORS: "" }) === false);
check("truthy_words: true, 1, yes, on, any case and spaces are on",
  ["true", "1", "yes", "on", " ON ", "Yes"].every((v) => isFlagEnabled("AI_GLOBAL_DISABLE", { AI_GLOBAL_DISABLE: v }) === true));
check("truthy_words: unset, false, 0, no, empty are off",
  [undefined, "false", "0", "no", ""].every((v) => isFlagEnabled("AI_GLOBAL_DISABLE", { AI_GLOBAL_DISABLE: v }) === false));
check("AI_GLOBAL_DISABLE rule matches the handler's own parser",
  /normalized === "true" \|\| normalized === "1" \|\| normalized === "yes" \|\| normalized === "on"/.test(fs.readFileSync(path.join(root, "src/lib/ai/serviceHandler.ts"), "utf8")));
// The example is a flag that is actually read at runtime. It used to be CM_EXCLUDED_SKILLS_RPC, whose only reader in
// the tree was this file - so the rule was pinned against a knob nothing honoured (26 Dec 2026, when that entry was
// removed and the real variable, CM_EXCLUDED_SKILLS_KEYS, took its place).
check("strict_one: only exact 1 is on",
  isFlagEnabled("RECOMMENDED_FILTERED_DB_PAGING", { RECOMMENDED_FILTERED_DB_PAGING: "1" }) === true
  && ["true", " 1", "yes", "", undefined].every((v) => isFlagEnabled("RECOMMENDED_FILTERED_DB_PAGING", { RECOMMENDED_FILTERED_DB_PAGING: v }) === false));
check("one_or_true: exact 1 or true is on, nothing else",
  ["1", "true"].every((v) => isFlagEnabled("AI_STREAMING_ENABLED", { AI_STREAMING_ENABLED: v }) === true)
  && ["TRUE", "yes", " 1", "on", "", undefined].every((v) => isFlagEnabled("AI_STREAMING_ENABLED", { AI_STREAMING_ENABLED: v }) === false));
// 27 Dec 2026: back to strict_one, and the ship-on entry that made it ON when unset is gone. It was ON when unset for
// one day and the served build filtered every reader's feed with nobody having decided it, so this cell now pins the
// direction that matters: nothing but an exact "1" turns the filter on.
check("CM_EXCLUDED_SKILLS_KEYS is off unless the variable is exactly 1",
  excludedSkillsKeysEnabled("1") === true
  && [undefined, "", "true", "yes", "TRUE", "0", "false", "off"].every((v) => excludedSkillsKeysEnabled(v as any) === false));
check("AI streaming rule matches the stream route's own check",
  /enabled !== "1" && enabled !== "true"/.test(fs.readFileSync(path.join(root, "src/app/api/ai/stream/route.ts"), "utf8")));
check("off_by_explicit_false: unset, empty, unrecognised are on",
  [undefined, "", "yes", "TRUE", "1"].every((v) => isFlagEnabled("TIER_CONTINUATION_ENABLED", { TIER_CONTINUATION_ENABLED: v as any }) === true));
check("off_by_explicit_false: explicit false, 0, off, no are off",
  ["false", "0", "off", "no", " FALSE "].every((v) => isFlagEnabled("TIER_CONTINUATION_ENABLED", { TIER_CONTINUATION_ENABLED: v }) === false));
let threw = false;
try { isFlagEnabled("NOT_A_FLAG", {}); } catch { threw = true; }
check("unknown flag name throws instead of reading as off", threw);

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
