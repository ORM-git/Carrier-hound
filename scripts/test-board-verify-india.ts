/**
 * An India match needs a word boundary in both directions.
 *
 * Why this exists: two of the nine India counters in scripts/board-verify-all.ts tested
 * /india|bengaluru|bangalore/i against free text - the whole teamtailor item, the whole personio position
 * element - so "Indianapolis, USA" and any title containing "Indian" counted as an India role. The other
 * seven paths in that file already used \b, which is why the defect sat in the two that scan text rather
 * than a location field. The fix was two lines; this cell is what stops them drifting back.
 *
 * BOTH DIRECTIONS ARE ASSERTED, and that is the point of the file rather than a detail of it. A boundary
 * that stops matching "Indianapolis" is easy; a boundary that also stops matching "Bangalore, India" hides
 * real jobs, and hiding a job is the worse failure - an inflated count is a wrong number, a hidden job is a
 * posting nobody ever sees. A cell that only tested the false positives would pass while doing that.
 *
 * Run: npx tsx scripts/test-board-verify-india.ts
 */
import assert from "node:assert";
import { INDIA_TEXT } from "./board-verify-all";

/** The rule the two counters run, imported from the script rather than copied: a cell that keeps its own copy of the
 *  rule is a third copy of it, and it stays green when the script's copy drifts. */
const INDIA = INDIA_TEXT;

/** What the two counters used before 27 Dec 2026. Asserted below so the defect stays documented. */
const LOOSE = /india|bengaluru|bangalore/i;

const MUST_NOT_MATCH = ["Indianapolis, USA", "Indian"];
const MUST_MATCH = ["Bangalore, India", "India", "india (remote)", "Bengaluru"];

let failures = 0;
function check(name: string, cond: boolean) {
  if (!cond) {
    failures++;
    console.error(`FAIL ${name}`);
  } else {
    console.log(`PASS ${name}`);
  }
}

for (const text of MUST_NOT_MATCH) {
  check(`does not match ${JSON.stringify(text)}`, INDIA.test(text) === false);
  check(`the old pattern DID match ${JSON.stringify(text)} - the defect this file records`, LOOSE.test(text) === true);
}
for (const text of MUST_MATCH) {
  check(`matches ${JSON.stringify(text)}`, INDIA.test(text) === true);
  check(`and the old pattern matched it too, so the fix lost nothing`, LOOSE.test(text) === true);
}

console.log(`\n${failures === 0 ? "board-verify india boundary test: all passed" : `${failures} failed`}`);
process.exit(failures === 0 ? 0 : 1);
