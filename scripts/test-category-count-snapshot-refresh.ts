/**
 * The category count snapshot's refresh gate and its shrink guard, and this is what says so.
 *
 * Why it exists: `public.job_category_count_snapshot` is the row /api/jobs/categories reads before it calls the RPC, and
 * two things about it can be wrong without anything looking broken.
 *
 *   1. The GATE. If it refreshes every tick it pays a whole-corpus aggregate every 30 minutes for numbers that only move
 *      when an ingest writes jobs; if it never refreshes, the drawer serves counts that describe an older corpus. So the
 *      rule is the facet snapshot's, with this module's own 6 h bound: refresh when the data moved, refresh when the row
 *      is over age, skip only when neither.
 *   2. The GUARD. Two ingest runs overlap on this project, and a refresh that lands mid-run can count a half-loaded
 *      corpus. A refused write leaves the previous row answering and is invisible to readers; a written half-count blanks
 *      the category list for up to the freshness bound. So the guard is tested here rather than trusted.
 *
 * The source checks at the end pin the two shapes that would quietly undo both: a delete-then-insert (a window where the
 * drawer reads an empty table) and a second spelling of the table name (two names, one fix, the defect class this repo has
 * already paid for).
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-category-count-snapshot-refresh.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CATEGORY_COUNT_SNAPSHOT_TABLE,
  CATEGORY_SNAPSHOT_FRESH_MS,
  CATEGORY_SNAPSHOT_MIN_TOTAL_RATIO,
  categoryCountShrinkRefused,
  categorySnapshotRefreshNeeded,
  readBackOnce,
  shrinkGuardOffNotice,
  snapshotWriteVisible,
} from "../src/lib/cache/categoryCountSnapshot";

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail === undefined ? "" : `\n    ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const NOW = Date.parse("2026-12-29T16:00:00Z");
const iso = (msAgo: number) => new Date(NOW - msAgo).toISOString();
const MINUTE = 60 * 1000;

// ---------------------------------------------------------------------------------------------------------------
// The gate.
// ---------------------------------------------------------------------------------------------------------------

/**
 * A refresh cell has to pin BOTH halves: `refresh === true` and the reason. Asserting the reason alone let a mutant
 * that returns the right words with `refresh: false` pass every one of them - found by mutating the gate to skip
 * whenever a row exists, which red only two of the four (30 Dec 2026).
 */
const refreshes = (args: Parameters<typeof categorySnapshotRefreshNeeded>[0], reason: string) => {
  const r = categorySnapshotRefreshNeeded(args);
  return r.refresh === true && r.reason === reason;
};

check("no stored row refreshes", refreshes({ hasSnapshot: false, now: NOW }, "no-snapshot"));

check(
  "a row with no readable computed_at refreshes rather than being treated as current",
  refreshes({ hasSnapshot: true, computedAt: "not-a-date", now: NOW }, "unreadable-computed-at"),
);

check(
  "an ingest that finished after the row was computed refreshes (data-moved)",
  refreshes({ hasSnapshot: true, computedAt: iso(10 * MINUTE), newestIngestFinishedAt: iso(5 * MINUTE), now: NOW }, "data-moved"),
);

check(
  "a row older than the freshness bound refreshes even when no ingest has finished (over-age)",
  refreshes(
    {
      hasSnapshot: true,
      computedAt: iso(CATEGORY_SNAPSHOT_FRESH_MS + MINUTE),
      newestIngestFinishedAt: iso(CATEGORY_SNAPSHOT_FRESH_MS + 10 * MINUTE),
      now: NOW,
    },
    "over-age",
  ),
);

check(
  "a fresh row carrying the newest completed ingest is skipped",
  !categorySnapshotRefreshNeeded({
    hasSnapshot: true,
    computedAt: iso(10 * MINUTE),
    newestIngestFinishedAt: iso(20 * MINUTE),
    now: NOW,
  }).refresh,
);

check(
  "no ingest at all does not make a fresh row refresh",
  !categorySnapshotRefreshNeeded({ hasSnapshot: true, computedAt: iso(10 * MINUTE), newestIngestFinishedAt: null, now: NOW })
    .refresh,
);

check(
  "the bound is this module's own 6 h, not the facet snapshot's 12 h",
  CATEGORY_SNAPSHOT_FRESH_MS === 6 * 60 * 60 * 1000,
);

// ---------------------------------------------------------------------------------------------------------------
// The shrink guard.
// ---------------------------------------------------------------------------------------------------------------

check("the first write is allowed", !categoryCountShrinkRefused({ previousTotal: null, incomingTotal: 700_000, ratio: 0.8 }));

check(
  "a total at 85% of the stored one is written",
  !categoryCountShrinkRefused({ previousTotal: 800_000, incomingTotal: 680_000, ratio: 0.8 }),
);

check(
  "a total at 70% of the stored one is refused - that is what a half-loaded corpus looks like",
  categoryCountShrinkRefused({ previousTotal: 800_000, incomingTotal: 560_000, ratio: 0.8 }),
);

check(
  "an empty count is refused even with the guard overridden to 0",
  categoryCountShrinkRefused({ previousTotal: 800_000, incomingTotal: 0, ratio: 0 }),
);

check(
  "an empty count is refused with no stored row either - nothing would be written over nothing",
  categoryCountShrinkRefused({ previousTotal: null, incomingTotal: 0, ratio: 0.8 }),
);

check(
  "an override of 0 accepts any positive shrink, which is what a deliberate bypass means",
  !categoryCountShrinkRefused({ previousTotal: 800_000, incomingTotal: 1, ratio: 0 }),
);

check(
  "a stored total of zero is not evidence of a shrink",
  !categoryCountShrinkRefused({ previousTotal: 0, incomingTotal: 700_000, ratio: 0.8 }),
);

check("the default ratio is the facet snapshot's 0.8", CATEGORY_SNAPSHOT_MIN_TOTAL_RATIO === 0.8);

// ---------------------------------------------------------------------------------------------------------------
// The source shapes that would undo both.
// ---------------------------------------------------------------------------------------------------------------

const scriptSource = fs.readFileSync(path.join(here, "refresh-category-counts.ts"), "utf8");
const migrationSource = fs.readFileSync(
  path.join(here, "..", "supabase", "migrations", "20261229h_job_category_count_snapshot.sql"),
  "utf8",
);
const workflowSource = fs.readFileSync(
  path.join(here, "..", ".github", "workflows", "job-function-facets-refresh.yml"),
  "utf8",
);

check(
  "the writer writes with one upsert keyed on the pair, so there is no window where the row is absent",
  /\.upsert\(/.test(scriptSource) && /onConflict:\s*"country_code,job_type"/.test(scriptSource),
);
check("the writer never truncates", !/\.truncate\(/i.test(scriptSource));
check("the writer never deletes", !/\.delete\(/.test(scriptSource));
check(
  "the writer reads the table name from the module, so there is one spelling of it",
  scriptSource.includes("CATEGORY_COUNT_SNAPSHOT_TABLE") && !/["']job_category_count_snapshot["']/.test(scriptSource),
);
check(
  "the writer asks the function for the unfiltered pair and nothing else",
  /p_country_code:\s*null/.test(scriptSource) && /p_job_type:\s*null/.test(scriptSource),
);
check(
  "the writer runs both the gate and the guard",
  scriptSource.includes("categorySnapshotRefreshNeeded") && scriptSource.includes("categoryCountShrinkRefused"),
);

check(
  "the table's primary key is the pair the reader queries",
  /primary key \(country_code, job_type\)/.test(migrationSource),
);
check("the table stores the array the reader parses", /rows\s+jsonb not null/.test(migrationSource));
check("the table stores the freshness column the reader checks", /computed_at\s+timestamptz not null/.test(migrationSource));
check(
  "the table is service-role only, like the facet snapshot",
  /revoke all on public\.job_category_count_snapshot from public, anon, authenticated/.test(migrationSource),
);

check(
  "the workflow that refreshes the facet snapshot also refreshes these counts",
  workflowSource.includes("scripts/refresh-category-counts.ts"),
);

check("the table name the module exports is the one the migration creates", migrationSource.includes(CATEGORY_COUNT_SNAPSHOT_TABLE));

// ---------------------------------------------------------------------------------------------------------------
// The read-back. A rebuild step that writes nothing looks exactly like one that works, so the script reads its own
// write back and the decision is here, offline, rather than trusted to a console line.
// ---------------------------------------------------------------------------------------------------------------

const WRITTEN_AT = "2026-12-30T02:00:00.000Z";

check(
  "a row carrying this run's timestamp and total verifies",
  snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: { computedAt: WRITTEN_AT, total: 23130 } }).ok,
);

check(
  "a row from an older run does not verify, and the reason names both timestamps",
  (() => {
    const r = snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: { computedAt: iso(30 * MINUTE), total: 23130 } });
    return !r.ok && r.reason.includes(WRITTEN_AT) && r.reason.includes(iso(30 * MINUTE));
  })(),
);

check(
  "no row at all does not verify",
  !snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: null }).ok,
);

check(
  "the right timestamp with the wrong total does not verify",
  !snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: { computedAt: WRITTEN_AT, total: 12 } }).ok,
);

// `readStored` maps a non-positive total to null, so this is the shape a zero row arrives in.
check(
  "a row whose total is unreadable does not verify",
  !snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: { computedAt: WRITTEN_AT, total: null } }).ok,
);

// 2 Jan 2027: the read-back used to answer null for a failed read as well as for an absent row, so a single failed
// read failed the run after a write that had landed. A failed read is now read once more, and a read that fails twice
// is still a failed run - loudly, naming the read.
const READ_ROW = { computedAt: WRITTEN_AT, total: 23130 };

check(
  "a read-back that fails once is read again, and the row it then finds verifies",
  await (async () => {
    let reads = 0;
    const r = await readBackOnce(async () => {
      reads += 1;
      return reads === 1 ? { value: null, error: "connection reset by peer" } : { value: READ_ROW, error: null };
    });
    return r.attempts === 2 && r.error === null && r.value === READ_ROW &&
      snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: r.value }).ok;
  })(),
);

check(
  "a read-back that fails twice still fails the run, and names the read",
  await (async () => {
    const r = await readBackOnce(async () => ({ value: null, error: "statement timeout" }));
    const verdict = snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: r.value });
    return r.attempts === 2 && r.error === "statement timeout" && !verdict.ok;
  })(),
);

check(
  "a read-back that succeeds and finds no row is not retried: that is the answer the guard refuses",
  await (async () => {
    let reads = 0;
    const r = await readBackOnce(async () => {
      reads += 1;
      return { value: null, error: null };
    });
    return reads === 1 && r.attempts === 1 && !snapshotWriteVisible({ writtenAt: WRITTEN_AT, writtenTotal: 23130, stored: r.value }).ok;
  })(),
);

// The gate read, the same retry and the same honesty (2 Jan 2027): one failed read used to refresh the run and quietly
// leave it with no previous total, so the shrink guard could not refuse anything and nothing said so.
check(
  "a gate read that fails once is retried, and the guard still refuses a genuine shrink",
  await (async () => {
    let reads = 0;
    const gate = await readBackOnce(async () => {
      reads += 1;
      return reads === 1 ? { value: null, error: "connection reset by peer" } : { value: { computedAt: WRITTEN_AT, total: 700_000 }, error: null };
    });
    return gate.attempts === 2 && gate.error === null &&
      categoryCountShrinkRefused({ previousTotal: gate.value!.total, incomingTotal: 500_000, ratio: 0.8 });
  })(),
);

check(
  "a gate read that fails twice proceeds, and the run's output names the missing guard",
  await (async () => {
    const gate = await readBackOnce(async () => ({ value: null, error: "statement timeout" }));
    const notice = shrinkGuardOffNotice(gate.attempts, String(gate.error));
    return gate.attempts === 2 && gate.value === null &&
      /WITHOUT the shrink guard/.test(notice) && /statement timeout/.test(notice) && /2 attempt/.test(notice);
  })(),
);

console.log(`\n${checks - failures} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
