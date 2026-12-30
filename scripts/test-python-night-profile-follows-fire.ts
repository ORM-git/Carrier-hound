/**
 * The night profile follows the FIRE, not the clock (30 Dec 2026), and the dispatcher and the workflow agree about it.
 *
 * Why this exists: python-ingest.yml chose the Workday night profile from the wall clock (`date -u +%H` inside a
 * 00-03Z window) and only for a `schedule` event. Two failures came out of that one line. A fire delivered late lost the
 * night profile entirely - and late is the normal case here, the 12:20Z slot on 23 Dec ran at 14:07Z and source-health
 * slots have arrived 6-17 hours late. And a fire that arrived by `workflow_dispatch` could never get it at all, which is
 * every fire the Cloudflare dispatcher sends - so the profile was reachable only through the delivery that misses.
 *
 * The rule now: a fire that names the slot it replaces IS that slot's fire, whatever time it arrives. The clock remains
 * the fallback for a schedule event, which carries no slot.
 *
 * This test is text-based on the workflow plus a cross-check against the worker's own dispatch inputs, because the two
 * sides have to move together: a workflow that reads a slot the worker never sends is the same bug wearing a new coat.
 *
 * Offline only: no network, no database.
 * Run: npx tsx scripts/test-python-night-profile-follows-fire.ts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DECLARED_FIRES, dispatchInputs } from "../workers/ingest-dispatcher/src/index";

const here = path.dirname(fileURLToPath(import.meta.url));
const workflow = fs.readFileSync(path.join(here, "..", ".github", "workflows", "python-ingest.yml"), "utf8");

// The step, isolated: everything from its name to the next step. Assertions below are about this block only, so a
// phrase that happens to appear elsewhere in the file cannot satisfy them.
const stepStart = workflow.indexOf("- name: Workday profile for this fire");
assert.ok(stepStart > 0, "the workday profile step exists");
const stepEnd = workflow.indexOf("- name:", stepStart + 10);
const step = workflow.slice(stepStart, stepEnd > 0 ? stepEnd : undefined);

// 1. The workflow accepts the slot it is replacing.
{
  const dispatchBlock = workflow.slice(workflow.indexOf("workflow_dispatch:"), workflow.indexOf("concurrency:"));
  assert.match(
    dispatchBlock,
    /^ {6}fire:\s*$/m,
    "workflow_dispatch declares a fire input, so a dispatch can name the slot it replaces"
  );
  assert.match(step, /FIRE: \$\{\{ github\.event\.inputs\.fire \}\}/, "the step reads the fire input through the environment");
  console.log("ok - the workflow accepts the slot a dispatch replaces");
}

// 2. The fire input decides the hour BEFORE the clock does, and the clock is only the schedule fallback.
{
  const fireAt = step.indexOf('if [ -n "${FIRE:-}" ]');
  const clockAt = step.indexOf("hour=$(date -u +%H)");
  assert.ok(fireAt > 0, "the step reads the fire input");
  assert.ok(clockAt > fireAt, "the fire input is consulted before the clock");
  const scheduleGuard = step.lastIndexOf('github.event_name', clockAt);
  assert.ok(scheduleGuard > fireAt && scheduleGuard < clockAt, "the clock is reached only through the schedule branch");
  console.log("ok - the fire decides first, and the clock is only the schedule fallback");
}

// 3. The input must name a declared slot, so it is a slot and never a way to ask for the night profile by hand.
{
  assert.match(step, /slot_minute=\$\(printf '%s' "\$FIRE" \| awk '\{print \$1\}'\)/, "the minute is read from the input");
  assert.match(step, /slot_hour=\$\(printf '%s' "\$FIRE" \| awk '\{print \$2\}'\)/, "the hour is read from the input");
  assert.match(step, /case "\$slot_minute" in\s*\n\s*20\)/, "only a :20 slot is accepted");
  assert.match(step, /case "\$slot_hour" in\s*\n\s*0\|00\|6\|06\|12\|18\)/, "only a declared python slot is accepted");
  assert.match(step, /exit 2/, "an unrecognised slot fails the step instead of picking a profile silently");
  console.log("ok - the input is validated as a declared slot");
}

// 4. The night window is applied to the derived hour, not to the delivery hour.
{
  const caseAt = step.indexOf('case "$hour" in\n            00|01|02|03) max_boards=20');
  const fallbackAt = step.indexOf("hour=$(date -u +%H)");
  assert.ok(caseAt > fallbackAt, "the night window is applied after the hour is settled, whichever way it was settled");
  assert.match(step, /max_boards=20; run_budget=9000/, "the night profile is still 20 boards and 9000s");
  console.log("ok - the night window is applied to the slot the fire names");
}

// 5. A late fire says so, so the run log can tell a late night fire from an on-time one.
{
  assert.match(step, /Late fire/, "a fire that names one slot and arrives in another names the lateness");
  assert.match(step, /from=\$\{source\}/, "the profile line says where the slot came from");
  console.log("ok - a late fire is named in the run log");
}

// 6. The dispatcher and the workflow agree: every declared python fire sends a fire input naming its own slot, and
//    that slot is one the workflow accepts.
{
  const pythonFires = DECLARED_FIRES.filter((f) => f.workflow === "python-ingest.yml");
  assert.ok(pythonFires.length > 0, "the worker declares python fires");
  const acceptedHours = new Set(["00", "06", "12", "18"]);
  for (const fire of pythonFires) {
    const inputs = dispatchInputs(fire) as Record<string, unknown>;
    const named = inputs.fire;
    assert.equal(
      named,
      `${fire.minute} ${fire.hour} * * *`,
      `the ${fire.hour}:${String(fire.minute).padStart(2, "0")}Z python fire names its own slot`
    );
    const [minute, hour] = String(named).split(" ");
    assert.equal(minute, "20", "the named slot is a :20 slot, which the workflow accepts");
    assert.ok(acceptedHours.has(String(hour).padStart(2, "0")), `the named hour ${hour} is one the workflow accepts`);
  }
  const night = pythonFires.filter((f) => f.hour === 0);
  assert.equal(night.length, 1, "exactly one declared python fire is the night fire");
  console.log("ok - every declared python fire names its own slot, and the workflow accepts it");
}

console.log("\nAll night-profile checks passed.");
