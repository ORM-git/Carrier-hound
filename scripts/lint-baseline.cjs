#!/usr/bin/env node
"use strict";

/**
 * Regenerate .eslint-baseline.json from the current tree.
 *
 * Run this on purpose, on main, in its own commit, and say why in the message. Raising the
 * baseline to get a branch green is the same failure the old total-count ceiling had, with
 * more steps.
 */

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const rootDir = process.cwd();
const isWindows = process.platform === "win32";
const eslintCmd = isWindows ? "npx.cmd" : "npx";

const result = spawnSync(eslintCmd, ["eslint", "src", "--format", "json"], {
  shell: isWindows,
  cwd: rootDir,
  encoding: "utf8",
  maxBuffer: 128 * 1024 * 1024,
});

if (result.error || typeof result.stdout !== "string" || result.stdout.trim() === "") {
  process.stderr.write(result.stderr || (result.error && result.error.message) || "");
  console.error("[lint-baseline] eslint produced no JSON report; not writing a baseline.");
  process.exit(1);
}

const report = JSON.parse(result.stdout);
const byRule = {};
const byFileRule = {};
let total = 0;
let errors = 0;

for (const file of report) {
  const rel = path.relative(rootDir, file.filePath).split(path.sep).join("/");
  for (const message of file.messages) {
    if (message.severity === 2) {
      errors += 1;
      continue;
    }
    const rule = message.ruleId || "(no rule)";
    total += 1;
    byRule[rule] = (byRule[rule] || 0) + 1;
    byFileRule[rel] = byFileRule[rel] || {};
    byFileRule[rel][rule] = (byFileRule[rel][rule] || 0) + 1;
  }
}

if (errors > 0) {
  console.error("[lint-baseline] eslint reported " + errors + " error(s); fix them before recording a baseline.");
  process.exit(1);
}

const baseline = {
  description:
    "Per-file, per-rule ESLint warning counts for main. The lint gate (scripts/run-lint.cjs) fails only on " +
    "warnings that exceed these counts, so a branch pays for the warnings it adds, not for the repo's existing " +
    "debt. Regenerate deliberately, on main, with scripts/lint-baseline.cjs.",
  maxWarnings: total,
  warningCountsByRule: byRule,
  warningCountsByFileRule: byFileRule,
};

fs.writeFileSync(path.join(rootDir, ".eslint-baseline.json"), JSON.stringify(baseline, null, 2) + "\n");
console.log("[lint-baseline] recorded " + total + " warning(s) across " + Object.keys(byFileRule).length + " file(s).");
