#!/usr/bin/env node
/**
 * Type-check runner (row 336).
 *
 * The defect this exists for: on 23 Dec a type-check was run as
 *
 *     tsc --noEmit 2>&1 | tail -5; echo "TSC_EXIT=$?"
 *
 * The box has 1 GB RAM and no swap, and `npm run type-check` sets a 6 GB heap, so the process was OOM-killed with
 * exit 137 and no output. `$?` there is tail's status, not tsc's, and tail exits 0. A killed run and a clean run
 * produced identical output, and the clean one was reported for three separate patches.
 *
 * The general form is: absence of output is not a result. So this wrapper never reports a check by its silence -
 * it prints the exit code and the error count on the success path too, because success and a kill looking identical
 * is the whole defect.
 *
 * Usage: node scripts/run-typecheck.mjs [--project tsconfig.scripts.json]
 * Wired as `npm run type-check` and `npm run typecheck:scripts` so the guard travels with the script, not with the
 * person typing the command.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

const args = process.argv.slice(2);
const projectIdx = args.indexOf("--project");
const tscArgs = ["tsc", "--noEmit"];
if (projectIdx !== -1 && args[projectIdx + 1]) tscArgs.push("--project", args[projectIdx + 1]);

// Spawn the local compiler directly, never through npx: a resolver in front of the thing being measured can fetch a
// different tsc, so a missing dependency would turn into a network call and a check that measured the wrong compiler.
// This wrapper's whole value is that it reports what actually ran.
const tscPath = join(process.cwd(), "node_modules", "typescript", "bin", "tsc");
if (!existsSync(tscPath)) {
  console.error(`type-check: tsc not found at ${tscPath}, dependencies are not installed - NOT A PASS`);
  process.exit(1);
}

// Our flag goes last so it wins over anything already in NODE_OPTIONS (V8 takes the last --max-old-space-size).
// This means "6 GB wins", not "6 GB is enforced".
const env = { ...process.env, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ""} --max-old-space-size=6144`.trim() };
const started = Date.now();
const r = spawnSync(process.execPath, [tscPath, ...tscArgs.slice(1)], { encoding: "utf8", env, shell: false, maxBuffer: 64 * 1024 * 1024 });
const ms = Date.now() - started;

// A spawn that never happened has neither a status nor a signal. Check it FIRST, or the verdict line prints
// "exit null, 0 errors" - a sentence that reads like a result and is not one.
if (r.error) {
  console.error(`type-check: could not run tsc (${r.error.code ?? r.error.message}) - NOT A PASS`);
  process.exit(1);
}

const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
const errors = (out.match(/\berror TS\d+/g) ?? []).length;
const files = new Set((out.match(/^([^\s(]+)\(\d+,\d+\): error TS\d+/gm) ?? []).map((l) => l.split("(")[0])).size;

// A signal kill is never a pass, whatever the exit status says. SIGKILL here is almost always the heap.
if (r.signal) {
  console.error(`type-check: KILLED by ${r.signal} after ${ms} ms - NOT A PASS. If this is SIGKILL, the process ran out of memory; re-run with a bigger heap and treat the result as unknown.`);
  process.exit(1);
}

if (out.trim()) console.log(out.trimEnd());

const verdict = `type-check: exit ${r.status}, ${errors} error${errors === 1 ? "" : "s"}${files ? ` in ${files} file${files === 1 ? "" : "s"}` : ""}, ${ms} ms`;
// Printed on EVERY path, including a clean one: a silent wrapper on success reproduces the bug it fixes.
console.log(verdict);

if (r.status === 0 && errors === 0) process.exit(0);
if (r.status === 0 && errors > 0) {
  // tsc reporting errors while exiting 0 is its own kind of silence; do not let it read as clean.
  console.error("type-check: exit 0 WITH errors reported - treat as a failure, the compiler and the exit code disagree.");
  process.exit(1);
}
process.exit(r.status ?? 1);
