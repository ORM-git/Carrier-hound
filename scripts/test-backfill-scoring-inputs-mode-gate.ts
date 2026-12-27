/**
 * A backfill that can only be dry when its author remembers is not safe; the mode must be decided once and the
 * writing job must be unreachable without it.
 *
 * Until 21 Dec 2026 `.github/workflows/backfill-scoring-inputs.yml` always ran the writing script and gated only on a
 * typed word, so the script's own `--dry-run` was unreachable from the workflow: the only way to learn what a run
 * would cover was to run it for real. Both dispatches ever made (18 Dec, 03:59 and 05:16 UTC) died in the ingest
 * guard, which is the only reason nothing was written.
 *
 * This pins the shape that replaces it: a `plan` job decides dry or write in one place, `dry-run` runs only on
 * mode=dry, `write` only on mode=write, and the plan's own shell is executed here across the input combinations that
 * matter - because a condition nobody runs is a condition nobody has checked.
 *
 * Run: npx tsx scripts/test-backfill-scoring-inputs-mode-gate.ts
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? "" : ` -> ${JSON.stringify(detail)}`}`); }
}

const WF = path.join(process.cwd(), ".github", "workflows", "backfill-scoring-inputs.yml");
const src = fs.readFileSync(WF, "utf8");

/** The body of a `run: |` block, found by the line that opens it, de-indented by its own indentation. */
function runBlock(afterPattern: RegExp): string | null {
  const lines = src.split("\n");
  const start = lines.findIndex((l) => afterPattern.test(l));
  if (start === -1) return null;
  let i = start;
  while (i < lines.length && !/^\s*run:\s*\|/.test(lines[i])) i++;
  if (i >= lines.length) return null;
  const indent = lines[i].match(/^(\s*)/)![1].length;
  const body: string[] = [];
  for (let j = i + 1; j < lines.length; j++) {
    const line = lines[j];
    if (line.trim() === "") { body.push(""); continue; }
    const lineIndent = line.match(/^(\s*)/)![1].length;
    if (lineIndent <= indent) break;
    body.push(line.slice(Math.min(lineIndent, indent + 2)));
  }
  return body.join("\n");
}

const planScript = runBlock(/^\s*id:\s*decide\s*$/);

// --- the triggers -------------------------------------------------------------------------------------------
check("the workflow is dispatchable by hand", /^on:\s*$/m.test(src) && /^\s{2}workflow_dispatch:\s*$/m.test(src));
check("it cannot fire on a schedule", !/^\s{2}schedule:/m.test(src));
check("it cannot fire on push or pull_request", !/^\s{2}(push|pull_request):/m.test(src));

// --- the inputs ---------------------------------------------------------------------------------------------
check("a dry_run input exists", /^\s{6}dry_run:\s*$/m.test(src));
check("dry_run is a boolean that defaults to true", /dry_run:[\s\S]{0,200}?type:\s*boolean[\s\S]{0,120}?default:\s*true/.test(src));
check("a confirm input exists", /^\s{6}confirm:\s*$/m.test(src));

// --- the two jobs and their conditions ----------------------------------------------------------------------
check("the plan job publishes a mode", /outputs:[\s\S]{0,120}?mode:\s*\$\{\{\s*steps\.decide\.outputs\.mode\s*\}\}/.test(src));
check("the dry job runs only on mode=dry", /dry-run:[\s\S]{0,300}?if:\s*needs\.plan\.outputs\.mode\s*==\s*'dry'/.test(src));
check("the write job runs only on mode=write", /\n\s{2}write:[\s\S]{0,300}?if:\s*needs\.plan\.outputs\.mode\s*==\s*'write'/.test(src));
check("the dry job waits on the plan", /dry-run:[\s\S]{0,200}?needs:\s*plan/.test(src));
check("the write job waits on the plan", /\n\s{2}write:[\s\S]{0,200}?needs:\s*plan/.test(src));

// --- what each job does with the script ---------------------------------------------------------------------
const scriptLines = src.split("\n").filter((l) => l.includes("backfill-scoring-inputs.ts") && l.includes("tsx"));
check("the script is invoked from exactly two steps", scriptLines.length === 2, scriptLines.length);
check("the dry job's invocation carries --dry-run", scriptLines[0]?.includes("--dry-run") === true, scriptLines[0]);
check("the write job's invocation does not", scriptLines[1]?.includes("--dry-run") === false, scriptLines[1]);
check("the dry job never runs the script without --dry-run", !scriptLines.slice(0, 1).some((l) => !l.includes("--dry-run")));
check("the write job cannot continue on error", !/npx tsx scripts\/backfill-scoring-inputs\.ts[\s\S]{0,80}?continue-on-error/.test(src));
check("the write job re-checks the typed confirm itself", /CONFIRM[\s\S]{0,400}?"\$CONFIRM" != "backfill"/.test(src));

// --- the mode decision, executed ----------------------------------------------------------------------------
check("the plan's decision script was found", planScript !== null && planScript!.length > 100);

function decide(dryRun: string, confirm: string, limit = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bf-gate-"));
  const out = path.join(dir, "out");
  fs.writeFileSync(out, "");
  const res = spawnSync("bash", ["-c", planScript ?? ""], {
    env: { ...process.env, DRY_RUN: dryRun, CONFIRM: confirm, LIMIT: limit, GITHUB_OUTPUT: out },
    encoding: "utf8",
  });
  const got: Record<string, string> = {};
  for (const line of fs.readFileSync(out, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) got[line.slice(0, i)] = line.slice(i + 1);
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { status: res.status, mode: got.mode, limitArg: got.limit_arg, stderr: res.stderr || "" };
}

const cases: Array<[string, string, string, string | undefined, number]> = [
  ["dry_run unset means dry", "", "", "dry", 0],
  ["dry_run true is dry", "true", "", "dry", 0],
  ["dry_run true with the confirm word is still dry", "true", "backfill", "dry", 0],
  ["dry_run false with no confirm refuses", "false", "", undefined, 1],
  ["dry_run false with the wrong word refuses", "false", "yes", undefined, 1],
  ["dry_run false with the typed word writes", "false", "backfill", "write", 0],
];
for (const [name, dry, confirm, wantMode, wantStatus] of cases) {
  const r = decide(dry, confirm);
  check(`plan: ${name}`, r.status === wantStatus && r.mode === wantMode, { status: r.status, mode: r.mode, wantMode });
}

const limited = decide("true", "", "500");
check("plan: a numeric limit rides along as --limit 500", limited.limitArg === "--limit 500", limited.limitArg);
check("plan: a non-numeric limit is refused", decide("true", "", "5; rm -rf /").status === 1);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
