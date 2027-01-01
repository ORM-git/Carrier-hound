/**
 * The positive half of board coverage (28 Dec 2026).
 *
 * The per-source staleness rule needs, per board, how often it was read WHOLE and with what gaps: at least 3 complete
 * reads with a mean gap under 48h classifies a board healthy, everything else keeps the 168h window. Nothing recorded
 * that. `blocked_boards` names the boards a run lost; there was no equivalent for the boards it read and could prove
 * whole, and the two assumptions are not close - the same rule expires 71,121 rows with every board slow and 474,334
 * with every board healthy.
 *
 * What these cells hold:
 *   1. A board whose read was complete appears in the run's `completed` list, with the reason the evidence recorded.
 *   2. A board whose read was NOT complete does not appear, and a run that completed nothing carries NO key rather
 *      than an empty array: "completed nothing" and "could not say" are different facts.
 *   3. A source the run never judged (no verdict) is never counted as completed.
 *   4. The column has its own probe, so a database with the older migration still writes the other three.
 *
 * Run: npx tsx scripts/test-ingest-completed-boards.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { __getDegradedFeaturesForTests, reportSourceRow, runCoverageRecord } from './ingest';
import type { SourceStats } from './types';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

function stats(over: Partial<SourceStats>): SourceStats {
  return {
    sourceId: 'greenhouse:acme', sourceName: 'Acme', type: 'greenhouse' as any,
    fetched: 10, normalized: 10, inserted: 5, updated: 5, skipped: 0, failed: 0,
    ...over,
  } as SourceStats;
}

// 1. A complete read is listed.
const complete = stats({ readComplete: true, readReason: 'all_pages_ok_total_matches' });
const record = runCoverageRecord({ coverage: {}, sources: [complete] });
check('a complete read appears in the completed list', Array.isArray(record.completed) && record.completed.length === 1, record.completed);
check('and carries the board identity and the reason the evidence recorded',
  record.completed[0].name === 'Acme' && record.completed[0].type === 'greenhouse' &&
  record.completed[0].source_id === 'greenhouse:acme' && record.completed[0].reason === 'all_pages_ok_total_matches',
  record.completed[0]);

// 2. An incomplete or unjudged read is not.
const incomplete = stats({ sourceId: 'greenhouse:beta', sourceName: 'Beta', readComplete: false, readReason: 'total_unknown' });
const unjudged = stats({ sourceId: 'greenhouse:gamma', sourceName: 'Gamma' });
const mixed = runCoverageRecord({ coverage: {}, sources: [complete, incomplete, unjudged] });
check('an incomplete read is not counted as completed', mixed.completed.length === 1 && mixed.completed[0].source_id === 'greenhouse:acme', mixed.completed);
check('a source the run never judged is not counted either', !mixed.completed.some((c: any) => c.source_id === 'greenhouse:gamma'), mixed.completed);

const noneComplete = runCoverageRecord({ coverage: {}, sources: [incomplete, unjudged] });
check('a run that completed nothing carries NO key, not an empty array', !('completed' in noneComplete), Object.keys(noneComplete));
const emptyInput = runCoverageRecord({ coverage: {}, sources: [] });
check('a run with no sources carries no key', !('completed' in emptyInput), Object.keys(emptyInput));

// 3. The per-source report row says which verdict a board earned.
const row = reportSourceRow(complete) as any;
check('the report row carries the read verdict', row.read_complete === true && row.read_reason === 'all_pages_ok_total_matches', row);
const rowUnjudged = reportSourceRow(unjudged) as any;
check('an unjudged source reports null rather than false', rowUnjudged.read_complete === null && rowUnjudged.read_reason === null, rowUnjudged);

// 4. Wiring: the verdict comes from the evidence object, the column has its own probe and its own migration.
const src = fs.readFileSync(path.join(process.cwd(), 'scripts', 'ingest.ts'), 'utf8');
check('the verdict is taken from the evidence object, not re-derived', /stats\.readComplete = runEvidence\.completeness\.complete;/.test(src));
check('the run row writes completed_boards under its own flag', /if \(hasCompletedBoardsColumn\) \{\s*\n\s*runRecord\.completed_boards/.test(src));
check('the probe is separate from the older three columns', /select\('completed_boards'\)\.limit\(1\)/.test(src) && /hasCompletedBoardsColumn = probeAnswer\(completedErr, 'ingest_runs\.completed_boards'\)/.test(src));

// 5. The probe's answer, and the answer it is not allowed to swallow (29 Dec 2026).
//
// Every probe used to be `flag = !error`, which reads a permission denial, a timeout, a stale PostgREST schema cache
// and a genuinely absent column as one answer: false. A production run then finished `warning` with four NULL summary
// columns and an empty `error` column, and the statement log showed the write had simply omitted `completed_boards`.
import { isMissingColumnError, probeAnswer } from './ingest';
check('a column the schema cache cannot see is a missing column', isMissingColumnError({ code: 'PGRST204', message: "Could not find the 'completed_boards' column of 'ingest_runs' in the schema cache" }));
check('and so is the Postgres spelling of the same fact', isMissingColumnError({ code: '42703', message: 'column "completed_boards" does not exist' }));
check('a permission denial is NOT a missing column', !isMissingColumnError({ code: '42501', message: 'permission denied for table ingest_runs' }));
check('nor is a timeout', !isMissingColumnError({ message: 'canceling statement due to statement timeout' }));
check('nor is a network failure', !isMissingColumnError(new Error('fetch failed')));
check('no error at all is not a missing column', !isMissingColumnError(null));
check('a successful probe answers true and records nothing', probeAnswer(null, 'ingest_runs.completed_boards') === true);
check('a missing column answers false and stays silent', probeAnswer({ code: 'PGRST204', message: 'nope' }, 'ingest_runs.completed_boards') === false);
const before = __getDegradedFeaturesForTests().size;
check('an error it cannot read answers false AND records a degradation', probeAnswer({ code: '42501', message: 'permission denied' }, 'ingest_runs.completed_boards') === false);
const after = __getDegradedFeaturesForTests();
check('and the degradation names the capability and carries the error', after.size === before + 1 && after.get('ingest_runs.completed_boards') === 'permission denied', [...after.entries()]);
const migration = path.join(process.cwd(), 'supabase', 'migrations', '20261228c_ingest_runs_completed_boards.sql');
check('the migration exists', fs.existsSync(migration));
const sql = fs.readFileSync(migration, 'utf8');
check('and is expand-only: one nullable column, no default', /ADD COLUMN IF NOT EXISTS completed_boards JSONB;/.test(sql) && !/DEFAULT/i.test(sql.replace(/^--.*$/gm, '')));
check('and it documents that the history starts when it ships', /HISTORY STARTS THE DAY THIS SHIPS/.test(sql));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
