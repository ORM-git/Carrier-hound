#!/usr/bin/env node
"use strict";

/**
 * Lint gate: new warnings only.
 *
 * A total-count ceiling parked at the repo's own warning count is not a gate. At 304 of 305
 * it passed any branch that did not happen to add two, and it failed whichever branch was in
 * flight when someone else's warning landed - a lottery, not a check. This compares the run
 * against .eslint-baseline.json per file and per rule, so a branch pays for the warnings it
 * adds and nothing else, the same shape as the typecheck ratchet.
 *
 * The baseline is regenerated deliberately with scripts/lint-baseline.cjs, never as a side
 * effect of getting a branch green.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const rootDir = process.cwd();
const baselinePath = path.join(rootDir, ".eslint-baseline.json");
const userArgs = process.argv.slice(2);
const isWindows = process.platform === "win32";
const eslintCmd = isWindows ? "npx.cmd" : "npx";

function runEslint(args, options) {
  return spawnSync(eslintCmd, ["eslint", ...args], {
    shell: isWindows,
    cwd: rootDir,
    ...options,
  });
}

// A caller that passes its own ceiling keeps eslint's behaviour untouched.
if (userArgs.some((arg) => arg.startsWith("--max-warnings"))) {
  const result = runEslint(userArgs, { stdio: "inherit" });
  process.exit(result.status === null ? 1 : result.status);
}

const targets = userArgs.filter((arg) => !arg.startsWith("-"));
const eslintArgs = [...(targets.length ? targets : ["src"]), ...userArgs, "--format", "json"];

const result = runEslint(eslintArgs, { encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });

if (result.error) {
  console.error("[lint] Could not run eslint: " + result.error.message);
  process.exit(1);
}

let report;
try {
  report = JSON.parse(result.stdout);
} catch (_err) {
  // A config error or a fatal parse failure exits non-zero and prints no JSON.
  process.stderr.write(result.stderr || result.stdout || "");
  console.error("[lint] eslint produced no JSON report; the output above is the reason.");
  process.exit(result.status === null || result.status === 0 ? 1 : result.status);
}

let baseline = { warningCountsByFileRule: {} };
if (fs.existsSync(baselinePath)) {
  try {
    baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  } catch (err) {
    console.error("[lint] .eslint-baseline.json is not valid JSON: " + err.message);
    process.exit(1);
  }
} else {
  console.warn("[lint] No .eslint-baseline.json; every warning counts as new.");
}
const allowed = baseline.warningCountsByFileRule || {};

const errors = [];
const warnings = [];
for (const file of report) {
  const rel = path.relative(rootDir, file.filePath).split(path.sep).join("/");
  for (const message of file.messages) {
    const entry = {
      file: rel,
      line: message.line,
      rule: message.ruleId || "(no rule)",
      text: message.message,
    };
    if (message.severity === 2) {
      errors.push(entry);
    } else {
      warnings.push(entry);
    }
  }
}

if (errors.length > 0) {
  console.error("[lint] " + errors.length + " error(s):");
  for (const error of errors) {
    console.error("  " + error.file + ":" + error.line + "  " + error.text + "  (" + error.rule + ")");
  }
  process.exit(1);
}

const seen = new Map();
for (const warning of warnings) {
  const key = warning.file + "\u0000" + warning.rule;
  if (!seen.has(key)) seen.set(key, []);
  seen.get(key).push(warning);
}

const overBudget = [];
let allowedTotal = 0;
for (const [key, list] of seen) {
  const [file, rule] = key.split("\u0000");
  const budget = (allowed[file] && allowed[file][rule]) || 0;
  allowedTotal += budget;
  if (list.length > budget) {
    overBudget.push({ file, rule, excess: list.slice(budget) });
  }
}

if (overBudget.length === 0) {
  console.log(
    "[lint] " +
      warnings.length +
      " warning(s), 0 new against the baseline (" +
      allowedTotal +
      " allowed for the files linted), 0 errors."
  );
  process.exit(0);
}

const newCount = overBudget.reduce((sum, item) => sum + item.excess.length, 0);
console.error("[lint] " + newCount + " new warning(s) beyond the baseline:");
for (const item of overBudget) {
  console.error("  " + item.file + "  (" + item.rule + ")");
  for (const warning of item.excess) {
    console.error("    line " + warning.line + ": " + warning.text);
  }
}
console.error(
  "[lint] Fix them. If a warning is genuinely the best the code can do, raise that file's count in " +
    ".eslint-baseline.json in its own commit, with the reason in the message."
);
process.exit(1);
