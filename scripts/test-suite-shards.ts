/**
 * Guards the shard split used by the CI matrix in .github/workflows/ci.yml.
 *
 * CI runs the script suite as six shards in parallel. If the split ever stopped
 * covering the registered list exactly once, a shard would report green for
 * suites nobody ran, and the gate would still pass. This checks the split
 * itself: no gap, no duplicate, no empty shard, and no silent fallback to the
 * full list when a shard flag is given.
 *
 * Run: npx tsx scripts/test-suite-shards.ts
 */
import {
  DEFAULT_SUITE_SECONDS,
  HEAVY_SUITES,
  HEAVY_SUITES_MEASURED_AT,
  MAX_PREDICTED_SPREAD,
  SUITES,
  WEIGHTS_STALE_AFTER_DAYS,
  parseShard,
  selectShard,
  suiteWeightSeconds,
} from "./suite-runner";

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
  // A COST split, not a count split: shard sizes are allowed to differ now, because the deal puts the heavy suites
  // where the room is. What must hold instead is that no shard is predicted to run much longer than another - a
  // count-balanced split put four suites worth 197 seconds into one 424-second shard, and no size assertion saw it.
  const loads = [];
  for (let index = 1; index <= total; index++) {
    const slice = selectShard(SUITES, { index, total });
    loads.push(slice.reduce((sum, suite) => sum + suiteWeightSeconds(suite.name), 0));
  }
  const spread = Math.max(...loads) / Math.min(...loads);
  check(
    `${total} shards are predicted to finish within ${MAX_PREDICTED_SPREAD}x of each other (spread ${spread.toFixed(2)}x, loads ${loads.map((l) => Math.round(l)).join("/")})`,
    spread <= MAX_PREDICTED_SPREAD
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

// Every declared heavy suite must still be a registered suite: a typo would silently do nothing and the split would
// quietly go back to being alphabetical for that entry.
const registered = new Set(SUITES.map((suite) => suite.name));
for (const heavy of HEAVY_SUITES) {
  check(`heavy suite ${heavy.name} is registered`, registered.has(heavy.name));
}

// The weights are a measurement with a date on them, and a stale measurement is how a list that was right in December
// goes quietly wrong in March.
const measuredAt = Date.parse(`${HEAVY_SUITES_MEASURED_AT}T00:00:00Z`);
const ageDays = (Date.now() - measuredAt) / 86_400_000;
check(
  `the declared suite weights were measured within ${WEIGHTS_STALE_AFTER_DAYS} days (measured ${HEAVY_SUITES_MEASURED_AT}, ${Math.floor(ageDays)} days ago)`,
  Number.isFinite(measuredAt) && ageDays <= WEIGHTS_STALE_AFTER_DAYS
);
check("the default suite weight is a positive number of seconds", DEFAULT_SUITE_SECONDS > 0);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
