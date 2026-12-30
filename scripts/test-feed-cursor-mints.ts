/**
 * Offline guard: every feed cursor mint must carry the rows its page served.
 *
 * The defect this exists for (30 Dec 2026): the hand-off from the ranked region to the tail re-served a page's rows
 * because the exclusion set was built from two of the three cursors - and then, when that was fixed, because NO tail
 * cursor was ever minted with names at all. Six of the seven `signFeedTailCursor` call sites passed `{ at, id }` and
 * nothing else, so the guard read a field nothing wrote. A guard that cannot fire is worse than no guard: it reads as
 * coverage, and the walk that finally caught it took 25 pages and a hand-off.
 *
 * So this is a STATIC guard, not a behavioural one: it reads the route and refuses a mint that omits `served`. A unit
 * test cannot catch this, because the mints are inline in a 5,000-line route and the only thing that observes the
 * omission is a walk. Reading the source is the cheapest cell that reds on the exact mutation.
 *
 * Run: npx tsx scripts/test-feed-cursor-mints.ts
 */
import * as fs from "fs";

const ROUTE = "src/app/api/jobs/recommended/route.ts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.log(`FAIL ${name}`);
  }
}

/** Every `signFeedTailCursor(` call in the source, with the balanced argument text that follows it. */
export function tailCursorMints(src: string): string[] {
  const out: string[] = [];
  const needle = "signFeedTailCursor(";
  let from = 0;
  for (;;) {
    const at = src.indexOf(needle, from);
    if (at === -1) break;
    // Skip the import line, which names the function without calling it.
    const lineStart = src.lastIndexOf("\n", at) + 1;
    const line = src.slice(lineStart, src.indexOf("\n", at));
    if (line.trimStart().startsWith("import")) {
      from = at + needle.length;
      continue;
    }
    // Walk the parentheses to the matching close.
    let depth = 0;
    let i = at + needle.length - 1;
    for (; i < src.length; i++) {
      const ch = src[i];
      if (ch === "(") depth++;
      else if (ch === ")") {
        depth--;
        if (depth === 0) break;
      }
    }
    out.push(src.slice(at, i + 1));
    from = i + 1;
  }
  return out;
}

const src = fs.readFileSync(ROUTE, "utf8");
const mints = tailCursorMints(src);

check(`the route has tail cursor mints (${mints.length})`, mints.length >= 6);
const missing = mints.filter((m) => !/\bserved\b/.test(m));
check(
  `every tail cursor mint carries served (${missing.length} without: ${missing.map((m) => m.slice(0, 60).replace(/\s+/g, " ")).join(" | ") || "none"})`,
  missing.length === 0
);

// The detector's own self-test: a mint without served must be flagged, or this guard is the next one that cannot fire.
const fixtureNoServed = `signFeedTailCursor({ at: null, id: String(lastRow.id) }, cursorSecret)`;
const fixtureWithServed = `signFeedTailCursor({ at: null, id: String(lastRow.id), served: tailServedNow }, cursorSecret)`;
check("detector flags a mint with no served", !/\bserved\b/.test(fixtureNoServed));
check("detector accepts a mint with served", /\bserved\b/.test(fixtureWithServed));

console.log(
  `\n[PASS-LOCAL] ${passed} feed-cursor mint checks passed${failed ? `; ${failed} FAILED` : ""}\n`
);
process.exit(failed ? 1 : 0);
