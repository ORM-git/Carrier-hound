/**
 * The shield row for every board type (25 Dec 2026).
 *
 * The defect: the whole board-seen block sat inside `if (isAts …)`, so a feed or aggregator board could never write
 * a shield row, and its stored jobs expired on the 7-day clock while the board was still being read successfully.
 * Two more holes sat inside applyBoardSeen: a complete listing that returned no jobs took the `stamp` path (one
 * last_seen_at per job, no row), and the shield-only boards would have had to read the board's rows and expire.
 *
 * What must stay true: one board row per board per visit, nothing per job on the shield path, and the expiry
 * decision still ATS-only. Those are properties of boardSeenPlanFor, so they are tested here without a database.
 *
 * Run: npx tsx scripts/test-board-seen-all-tiers.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { boardSeenEntriesOutsideChecks, boardSeenPlanFor, boardSeenQualifies, type BoardSeenEntry } from './ingest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const stats = {} as never;
function entry(over: Partial<BoardSeenEntry> & { skipReason?: 'empty' | 'incomplete' | null; jobs?: number }): BoardSeenEntry {
  const jobs = over.jobs ?? 3;
  return {
    check: {
      sourceId: 'greenhouse:acme',
      atsType: 'greenhouse',
      target: 'acme',
      companyName: 'Acme',
      companyId: null,
      returned: new Set(Array.from({ length: jobs }, (_, i) => `job-${i}`)),
      skipReason: over.skipReason === undefined ? null : over.skipReason,
      closeVerdict: { complete: true, reason: 'all_pages_ok_total_matches' },
    } as never,
    ids: [],
    stats,
    sourceName: 'greenhouse/acme',
    fetchInstant: '2026-12-25T14:00:00.000Z',
    ...over,
  } as BoardSeenEntry;
}

function main() {
  // ---- 1. Eligibility: what counts as "this board was seen" ---------------------------------
  check('a whole listing counts as seen', boardSeenQualifies(null) === true);
  check('a complete listing that returned nothing counts as seen', boardSeenQualifies('empty') === true);
  check('a cut, partial, capped or failed listing does not', boardSeenQualifies('incomplete') === false);

  // ---- 2. ATS boards: unchanged behaviour, plus the empty hole -------------------------------
  {
    const p = boardSeenPlanFor(entry({}));
    check('an ATS board with jobs is judged and expires', p.write === true && p.expire === true && p.jobCount === 3, p);
  }
  {
    const p = boardSeenPlanFor(entry({ skipReason: 'empty', jobs: 0 }));
    check('an ATS board read complete and empty WRITES a row', p.write === true, p);
    check('and expires nothing, because there is nothing to expire', p.expire === false, p);
    check('and its job_count is 0', p.jobCount === 0, p);
  }
  {
    const p = boardSeenPlanFor(entry({ skipReason: 'incomplete' }));
    check('an ATS board whose read was cut writes no row', p.write === false && p.expire === false, p);
  }

  // ---- 3. Feed and aggregator boards: the 8,690 ----------------------------------------------
  {
    const p = boardSeenPlanFor(entry({ mode: 'shield' }));
    check('a feed board with jobs writes a shield row', p.write === true && p.jobCount === 3, p);
    check('and never expires', p.expire === false, p);
  }
  {
    const p = boardSeenPlanFor(entry({ mode: 'shield', skipReason: 'empty', jobs: 0 }));
    check('a feed board read complete and empty writes a shield row', p.write === true && p.jobCount === 0, p);
    check('and still never expires', p.expire === false, p);
  }
  {
    const p = boardSeenPlanFor(entry({ mode: 'shield', skipReason: 'incomplete' }));
    check('a feed board whose read was cut writes no row', p.write === false, p);
  }
  {
    const p = boardSeenPlanFor(entry({ mode: 'shield', check: { sourceId: null, returned: new Set<string>() } as never }));
    check('a board with no canonical source id writes no row', p.write === false, p);
  }

  // ---- 3c. Routing: a feed entry must reach applyBoardSeen, not be dropped ---------------------
  // The first cut of this patch queued feed entries and drained by check, so a feed entry was spliced off the queue
  // and never judged. This is the cell that would have caught it.
  {
    const feed = entry({ mode: 'shield' });
    const ats = entry({});
    const outside = boardSeenEntriesOutsideChecks([ats, feed], [ats.check]);
    check('a feed entry is outside the check-loop, so it needs its own drain', outside.length === 1 && outside[0] === feed, outside.length);
    check('an ATS entry is not drained twice', boardSeenEntriesOutsideChecks([ats], [ats.check]).length === 0);
    check('and with no checks at all every entry is drained', boardSeenEntriesOutsideChecks([ats, feed], []).length === 2);
  }

  // ---- 4. The row count, and no per-job write ------------------------------------------------
  {
    const src = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
    check('the shield is exactly one board entry in one RPC call',
      /p_boards: \[\{ source_id: sourceId, seen_at: seenAt, job_count: jobCount \}\]/.test(src));
    const applyBody = src.slice(src.indexOf('export async function applyBoardSeen('), src.indexOf('export async function expireDisappearedLegacy('));
    const shieldBranch = applyBody.slice(applyBody.indexOf('if (!plan.expire)'), applyBody.indexOf('let active:'));
    check('the shield branch reads no board rows', !/readActiveBoardRows/.test(shieldBranch), shieldBranch.slice(0, 120));
    check('the shield branch stamps no job', !/touchUnchangedLastSeen/.test(shieldBranch), shieldBranch.slice(0, 120));
    check('the shield branch expires nothing', !/expireJobIds/.test(shieldBranch), shieldBranch.slice(0, 120));
    check('it writes the row and returns', /writeBoardSeenRow\(/.test(shieldBranch) && /expired: 0/.test(shieldBranch));
  }

  // ---- 5. The feed queue exists, and expiry stayed inside isAts ------------------------------
  {
    const src = fs.readFileSync(path.join(__dirname, 'ingest.ts'), 'utf8');
    check('feed boards queue a shield entry', /if \(!isAts && supabase && !isDryRun && hasSourceIdColumn && hasBoardSeenTable && ingestFlagOn/.test(src));
    check('the shield entry is marked as shield mode', /mode: 'shield',/.test(src));
    const atsBlock = src.slice(src.indexOf('if (isAts && supabase && !isDryRun) {'), src.indexOf('if (!isAts && supabase && !isDryRun && hasSourceIdColumn'));
    check('the disappearance/expiry queue stays inside the ATS block', /detectQueue\.push\(disappearanceCheck\)/.test(atsBlock));
    check('the flush drains the entries its check-loop cannot reach', /for \(const entry of boardSeenEntriesOutsideChecks\(boardSeenEntries, checks\)\)/.test(src));
    check('and that drain is what calls applyBoardSeen for them', /boardSeenEntriesOutsideChecks\(boardSeenEntries, checks\)\)[\s\S]{0,400}applyBoardSeen\(supabase, entry\)/.test(src));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
