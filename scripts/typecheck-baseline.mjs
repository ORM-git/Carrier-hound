#!/usr/bin/env node
/**
 * The scripts/ type-check gate.
 *
 * tsconfig.json excludes scripts/, so `tsc --noEmit` never looked at the ingest and scraper code; tsconfig.scripts.json
 * (npm run typecheck:scripts) does, and on 12 Dec it found 258 errors in 119 files that had been invisible. Requiring
 * all of them fixed before the check can land would mean the check never lands, so this is a ratchet: the errors that
 * exist today are recorded in scripts/typecheck-baseline.json and CI fails only on errors that are not in it.
 *
 * Keys are file path + error code + a hash of the message, never line numbers: lines move on every edit, and a baseline
 * keyed by line would churn on every unrelated change and be regenerated carelessly.
 *
 * Usage:
 *   node scripts/typecheck-baseline.mjs --check     fail on any error not in the baseline, print the delta
 *   node scripts/typecheck-baseline.mjs --update    rewrite the baseline (a deliberate, reviewed commit)
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const BASELINE = path.join(ROOT, "scripts", "typecheck-baseline.json");
const CONFIG = "tsconfig.scripts.json";
// The whole tree needs about 6 GB; the default heap dies in a scavenge OOM, and an OOM must never read as success.
const HEAP_MB = process.env.TYPECHECK_HEAP_MB || "6144";

const mode = process.argv.includes("--update") ? "update" : process.argv.includes("--check") ? "check" : null;
if (!mode) {
  console.error("usage: typecheck-baseline.mjs --check | --update");
  process.exit(2);
}

function runTsc() {
  try {
    return execFileSync("npx", ["tsc", "-p", CONFIG, "--noEmit"], {
      cwd: ROOT,
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: `--max-old-space-size=${HEAP_MB}` },
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    // tsc exits non-zero when it reports errors: that is the expected path, and its output is on stdout.
    if (typeof err.stdout === "string" && err.stdout.length > 0) return err.stdout;
    // Anything else - a crash, an OOM, a missing config - is a failure of the check itself, never a clean result.
    const detail = (err.stderr || err.message || "").toString().slice(0, 800);
    console.error(`[typecheck:scripts] the type check did not run: ${detail}`);
    process.exit(2);
  }
}

const output = runTsc();
const lines = output.split("\n");
const errors = [];
const ERROR_LINE = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
/**
 * tsc puts absolute paths inside some messages ("Cannot find module '/tmp/ch/node_modules/x'"), and the prefix
 * differs on every checkout. Hashing the message as written makes a pre-existing error look new on any machine but
 * the one that captured the baseline, which would block every PR from a different clone. Normalise the directory
 * part of any absolute path to a placeholder and keep the last segment, so the key is about the error and still
 * separates two different modules.
 */
function normaliseMessage(message) {
  return message
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s"'`()]+)+/g, (match) => `<path>/${match.split(/[\\/]/).pop()}`)
    .replace(/\s+/g, " ")
    .trim();
}

for (const line of lines) {
  const m = line.match(ERROR_LINE);
  if (!m) continue;
  const [, file, , , code, message] = m;
  const normalised = normaliseMessage(message);
  const key = `${file}|${code}|${createHash("sha256").update(normalised).digest("hex").slice(0, 12)}`;
  errors.push({ key, file, code, message: message.trim(), normalised });
}

if (errors.length === 0 && !/error TS\d+/.test(output) && output.trim().length > 0 && !/^$/.test(output.trim())) {
  // tsc printed something but no error parsed: fail rather than assume clean.
  console.error(`[typecheck:scripts] tsc produced output that could not be parsed as errors:\n${output.slice(0, 800)}`);
  process.exit(2);
}

// Occurrence-suffixed, so N identical errors in one file count as N and a new copy of a known error still fails the
// check. Without the suffix the baseline would collapse them and a second copy would look pre-existing.
const seen = new Map();
for (const e of errors) {
  const n = (seen.get(e.key) || 0) + 1;
  seen.set(e.key, n);
  e.key = `${e.key}#${n}`;
}
const unique = [...new Map(errors.map((e) => [e.key, e])).values()].sort((a, b) => a.key.localeCompare(b.key));

if (mode === "update") {
  const payload = {
    note: "Errors that exist today under tsconfig.scripts.json. CI fails on anything not listed here. Regenerate with `node scripts/typecheck-baseline.mjs --update` and commit the result - never let CI write this file.",
    config: CONFIG,
    count: unique.length,
    errors: unique.map((e) => ({ key: e.key, file: e.file, code: e.code, message: e.message })),
  };
  fs.writeFileSync(BASELINE, JSON.stringify(payload, null, 2) + "\n");
  console.log(`[typecheck:scripts] baseline written: ${unique.length} errors in ${new Set(unique.map((e) => e.file)).size} files`);
  process.exit(0);
}

if (!fs.existsSync(BASELINE)) {
  console.error(`[typecheck:scripts] no baseline at ${path.relative(ROOT, BASELINE)}; run --update and commit it.`);
  process.exit(2);
}
const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8"));
const known = new Set(baseline.errors.map((e) => e.key));
const added = unique.filter((e) => !known.has(e.key));
const present = new Set(unique.map((e) => e.key));
const fixed = baseline.errors.filter((e) => !present.has(e.key));

console.log(`[typecheck:scripts] ${unique.length} errors now, ${baseline.count} in the baseline, ${added.length} new, ${fixed.length} fixed.`);
if (added.length > 0) {
  console.error(`\n[typecheck:scripts] ${added.length} error(s) not in the baseline:`);
  for (const e of added.slice(0, 40)) console.error(`  ${e.file}: ${e.code} ${e.message}`);
  if (added.length > 40) console.error(`  ... and ${added.length - 40} more`);
  console.error("\nFix them, or if they are pre-existing debt you are deliberately accepting, run `node scripts/typecheck-baseline.mjs --update` and commit the baseline with the reason in the message.");
  process.exit(1);
}
if (fixed.length > 0) {
  console.log(`[typecheck:scripts] ${fixed.length} baseline error(s) no longer present. Shrink the baseline with --update so the ratchet holds.`);
}
console.log("[typecheck:scripts] no new errors under scripts/.");
