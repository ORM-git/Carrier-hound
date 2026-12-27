/**
 * The performance budget's verdict line has to say what it is.
 *
 * The step that prints it carries `continue-on-error: true` in .github/workflows/ci.yml, so it cannot fail the build. It
 * used to print `FAIL: performance 72 is below the hard floor 77` under a green job: a reader scanning the log sees a
 * hard failure that never happened. One head measured 49, 74 and 72 across runs - a 25-point spread - so the median
 * alone says nothing about how settled the number is, and the spread has to travel with it.
 *
 * These checks pin the contract of the line, not the wording of any one sentence: advisory status, every run beside the
 * median, the spread, and the condition that would make it blocking.
 *
 * Run: node scripts/test-perf-budget-verdict.mjs
 */
import { perfVerdict, medianOf, BLOCKING_CONDITION } from "./lib/perfBudgetVerdict.mjs";

let passed = 0;
let failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}${detail ? ` - ${detail}` : ""}`); }
}

const belowFloor = perfVerdict({ scores: [74, 49, 72], floor: 77, baseline: 82 });
const between = perfVerdict({ scores: [80, 78, 79], floor: 77, baseline: 82 });
const atBaseline = perfVerdict({ scores: [82, 90, 84], floor: 77, baseline: 82 });

check("below the floor is advisory-below-floor", belowFloor.level === "advisory-below-floor", belowFloor.level);
check("below the floor still exits 1 for a human reader", belowFloor.exitCode === 1, String(belowFloor.exitCode));
check("below the baseline but above the floor is advisory-below-baseline", between.level === "advisory-below-baseline", between.level);
check("above the baseline is a pass", atBaseline.level === "pass", atBaseline.level);
check("only the below-floor verdict exits non-zero", between.exitCode === 0 && atBaseline.exitCode === 0);

for (const [name, verdict] of [["below floor", belowFloor], ["below baseline", between], ["pass", atBaseline]]) {
  check(`the ${name} line never says FAIL`, !/\bFAIL\b/.test(verdict.line), verdict.line.slice(0, 80));
}
check("the below-floor line says ADVISORY", /\bADVISORY\b/.test(belowFloor.line));
check("the below-floor line says non-blocking", /non-blocking/i.test(belowFloor.line));
check("the below-floor line names the step's continue-on-error", /continue-on-error/.test(belowFloor.line));
check("the below-floor line states what would make it blocking", belowFloor.line.includes(BLOCKING_CONDITION));

check("the line carries every run it took the median from", [74, 49, 72].every((n) => belowFloor.line.includes(String(n))), belowFloor.line);
check("the line states the median", /\bmedian 72\b/.test(belowFloor.line), belowFloor.line);
check("the line states the spread", /spread 25 points across 3 runs/.test(belowFloor.line), belowFloor.line);
check("the spread is measured, not assumed", belowFloor.spread === 25 && between.spread === 2, `${belowFloor.spread}/${between.spread}`);

check("median of an odd count is the middle value", medianOf([74, 49, 72]) === 72, String(medianOf([74, 49, 72])));
check("median of an even count averages the middle two", medianOf([10, 20, 30, 40]) === 25, String(medianOf([10, 20, 30, 40])));
check("median of one run is that run", medianOf([66]) === 66);

const single = perfVerdict({ scores: [60], floor: 77, baseline: 82 });
check("a single run says one run, not three", /across 1 run\b/.test(single.line) && /spread 0 points/.test(single.line), single.line);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
