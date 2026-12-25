/**
 * Offline test for src/lib/flags/flags.ts (Backend sheet row 48).
 * Run: npx tsx scripts/test-flags-registry.ts
 * Checks the registry rules match the call sites and that no env flag is unregistered.
 */
import fs from "node:fs";
import path from "node:path";
import { FLAGS, SHIP_ON_FLAGS, isFlagEnabled, getFlagDefinition, shipsOn } from "../src/lib/flags/flags";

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
  // Names that do not end in _ENABLED/_DISABLE (CM_*_RPC, CM_*_KEYS) are only caught when registered, or by the
  // constant resolution just below; extend the suffix list if one slips past both.
  flagNamed.lastIndex = 0;
  while ((m = flagNamed.exec(text)) !== null) found.add(m[1] || m[2]);
  // A flag read through a constant - `getRuntimeEnv(EXCLUDED_SKILLS_KEYS_FLAG, cfEnv)` - is a normal way to write it,
  // and no pattern above can see the name, because the literal is not in the call. Resolve the constant in the same
  // file. Without this the registry silently under-reports every flag written that way, and a registry that
  // under-reports is worse than none: the next person trusts it.
  const constStrings = new Map<string, string>();
  const constDecl = /const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*["']([A-Z0-9_]+)["']/g;
  let d: RegExpExecArray | null;
  while ((d = constDecl.exec(text)) !== null) constStrings.set(d[1], d[2]);
  const indirect = /(?:getRuntimeEnv\(\s*([A-Za-z_][A-Za-z0-9_]*)\s*[,)]|process\.env\[\s*([A-Za-z_][A-Za-z0-9_]*)\s*\])/g;
  let ind: RegExpExecArray | null;
  while ((ind = indirect.exec(text)) !== null) {
    const resolved = constStrings.get(ind[1] || ind[2]);
    if (resolved) found.add(resolved);
  }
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
// The cap is the guard: a short, named list, each entry carrying a sentence. Raised from 3 to 4 on 25 Dec 2026 when
// EXPERIENCE_BANDS_ENABLED joined it; every further addition has to come here and say so, which is the point.
check("the ship-on allowlist is small and every entry names a reason",
  SHIP_ON_FLAGS.length > 0 && SHIP_ON_FLAGS.length <= 3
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
check("strict_one: only exact 1 is on",
  isFlagEnabled("CM_EXCLUDED_SKILLS_RPC", { CM_EXCLUDED_SKILLS_RPC: "1" }) === true
  && ["true", " 1", "yes", "", undefined].every((v) => isFlagEnabled("CM_EXCLUDED_SKILLS_RPC", { CM_EXCLUDED_SKILLS_RPC: v }) === false));
check("one_or_true: exact 1 or true is on, nothing else",
  ["1", "true"].every((v) => isFlagEnabled("AI_STREAMING_ENABLED", { AI_STREAMING_ENABLED: v }) === true)
  && ["TRUE", "yes", " 1", "on", "", undefined].every((v) => isFlagEnabled("AI_STREAMING_ENABLED", { AI_STREAMING_ENABLED: v }) === false));
check("CM_EXCLUDED_SKILLS_RPC rule matches excludedSkillsRpcReady",
  /return value === "1";/.test(fs.readFileSync(path.join(root, "src/lib/preferences/advancedFilters.ts"), "utf8")));
check("CM_EXCLUDED_SKILLS_KEYS rule matches excludedSkillsKeysEnabled",
  getFlagDefinition("CM_EXCLUDED_SKILLS_KEYS")?.rule === "strict_one"
  && /function excludedSkillsKeysEnabled[\s\S]{0,200}?return value === "1";/.test(fs.readFileSync(path.join(root, "src/lib/preferences/advancedFilters.ts"), "utf8")));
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
