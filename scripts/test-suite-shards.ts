/**
 * Guards the shard split used by the CI matrix in .github/workflows/ci.yml.
 *
 * CI runs the script suite as three shards in parallel. If the split ever stopped
 * covering the registered list exactly once, a shard would report green for
 * suites nobody ran, and the gate would still pass. This checks the split
 * itself: no gap, no duplicate, no empty shard, and no silent fallback to the
 * full list when a shard flag is given.
 *
 * Run: npx tsx scripts/test-suite-shards.ts
 */
import { SUITES, parseShard, selectShard } from "./suite-runner";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

// The matrix in ci.yml uses 6; the others are checked so a future change to the
// shard count cannot land a split that drops or duplicates suites.
const SHARD_COUNTS = [2, 3, 4, 6, 8, 12];

for (const total of SHARD_COUNTS) {
  const assigned: string[] = [];
  const sizes: number[] = [];
  for (let index = 1; index <= total; index++) {
    const slice = selectShard(SUITES, { index, total });
    sizes.push(slice.length);
    assigned.push(...slice.map((suite) => suite.name));
  }
  const unique = new Set(assigned);
  check(
    `${total} shards cover all ${SUITES.length} registered suites exactly once`,
    assigned.length === SUITES.length && unique.size === SUITES.length
  );
  check(
    `${total} shards differ in size by at most one (${Math.min(...sizes)}-${Math.max(...sizes)})`,
    Math.max(...sizes) - Math.min(...sizes) <= 1
  );
  check(`${total} shards leave no shard empty`, Math.min(...sizes) > 0);
}

// Every registered suite name is unique, otherwise a duplicate would hide a gap.
const names = SUITES.map((suite) => suite.name);
check("registered suite names are unique", new Set(names).size === names.length);

// No flag means the whole list, which is what `npm run test:all` relies on.
check("no --shard flag runs every suite", selectShard(SUITES, null).length === SUITES.length);

// A shard selection is stable: same list and same flag give the same slice.
const first = selectShard(SUITES, { index: 3, total: 6 }).map((s) => s.name);
const second = selectShard(SUITES, { index: 3, total: 6 }).map((s) => s.name);
check("shard membership is deterministic", first.join("|") === second.join("|"));

// Parsing: the forms CI and a person would type.
check("--shard 1/6 parses", JSON.stringify(parseShard(["--shard", "1/6"])) === '{"index":1,"total":6}');
check("--shard=3/6 parses", JSON.stringify(parseShard(["--shard=3/6"])) === '{"index":3,"total":6}');
check("no flag parses to null", parseShard([]) === null);

for (const bad of ["0/6", "7/6", "1/0", "6", "a/b", "", "-1/6"]) {
  let threw = false;
  try { parseShard(["--shard", bad]); } catch { threw = true; }
  check(`rejects invalid --shard value ${JSON.stringify(bad)}`, threw);
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
