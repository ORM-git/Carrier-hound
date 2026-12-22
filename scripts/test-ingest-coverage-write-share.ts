/**
 * The two coverage counts, pinned apart.
 *
 * `sources_with_rows` means fetched>0 (boards that answered); `sources_with_write` means inserted+updated>0 (boards
 * that wrote). They are one letter apart in name and 28 points apart in practice on the 22 Dec shard-5 visit
 * (710/722 = 98% against a real write-share of 505/720 = 70%), and the first was twice read as the second. This
 * suite fails if either predicate drifts into the other, if the write-share denominator changes meaning, or if the
 * run's coverage line stops printing both numbers.
 *
 * Run: npx tsx scripts/test-ingest-coverage-write-share.ts
 */
import * as fs from "fs";
import {
  countSourcesWithRows,
  countSourcesWithWrite,
  writeSharePct,
  type SourceCounts,
} from "../src/lib/ingest/coverageCounts";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.log(`FAIL ${name}`); }
}

// A visit shaped like a real one: boards that answered and wrote, boards that answered and wrote nothing (all rows
// unchanged), a board that never answered, and a quarantined skip recorded with no fetch at all.
const VISIT: SourceCounts[] = [
  { fetched: 42, inserted: 40, updated: 2 },   // answered, wrote
  { fetched: 18, inserted: 0, updated: 0 },    // answered, nothing new
  { fetched: 0, inserted: 0, updated: 0 },     // did not answer
  { fetched: 0, inserted: 0, updated: 0 },     // quarantined skip, recorded with no fetch
  { fetched: 7, inserted: 0, updated: 7 },     // answered, wrote via update only
];

check("sources_with_rows counts boards that answered (fetched>0)", countSourcesWithRows(VISIT) === 3);
check("sources_with_write counts boards that wrote (inserted+updated>0)", countSourcesWithWrite(VISIT) === 2);
check("the two counts differ on a visit where answering and writing diverge",
  countSourcesWithRows(VISIT) !== countSourcesWithWrite(VISIT));
check("an update-only write counts as a write", countSourcesWithWrite([{ fetched: 1, updated: 5 }]) === 1);
check("an insert-only write counts as a write", countSourcesWithWrite([{ fetched: 1, inserted: 5 }]) === 1);
check("a fetch with no write is not a write", countSourcesWithWrite([{ fetched: 9 }]) === 0);
check("a fresh stats object with no fields is neither", countSourcesWithRows([{}]) === 0 && countSourcesWithWrite([{}]) === 0);

check("write-share is the write count over the recorded sources (2/5 = 40%)", writeSharePct(VISIT) === 40);
check("write-share is null on a visit that recorded no sources", writeSharePct([]) === null);
check("write-share is 0 when nothing wrote", writeSharePct([{ fetched: 3 }, { fetched: 0 }]) === 0);

// The wiring: ingest.ts must compute both from the same array and print both, or the field is decorative.
const ingest = fs.readFileSync("scripts/ingest.ts", "utf8");
check("ingest.ts computes sources_with_rows with countSourcesWithRows", /sources_with_rows:\s*countSourcesWithRows\(summary\.sources\)/.test(ingest));
check("ingest.ts computes sources_with_write with countSourcesWithWrite", /sources_with_write:\s*countSourcesWithWrite\(summary\.sources\)/.test(ingest));
check("ingest.ts no longer hand-rolls either predicate inline",
  !/sources_with_rows:\s*summary\.sources\.filter/.test(ingest) && !/sources_with_write:\s*summary\.sources\.filter/.test(ingest));
check("the run summary line prints both numbers", /returned rows, \$\{shardProgress\.sources_with_write\} wrote/.test(ingest));
check("the coverage console line prints both numbers",
  (ingest.match(/returned rows, \$\{shardProgress\.sources_with_write\} wrote/g) || []).length >= 2);
check("the ShardProgress type carries sources_with_write", /sources_with_write:\s*number;/.test(ingest));

console.log(`\n[PASS-LOCAL] ${passed} coverage-count checks passed${failed ? `; ${failed} FAILED` : ""}\n`);
if (failed > 0) process.exit(1);
