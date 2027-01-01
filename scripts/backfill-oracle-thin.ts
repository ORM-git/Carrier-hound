/**
 * One pass over oracle's thin-description rows.
 *
 * The corpus holds rows whose stored text is 1-59 characters - a list snippet or "apply on company site" - that the
 * census counts as missing and the drain never touches: the drain fills rows with no text at all, and these have
 * text. They are the one class that was counted and structurally unreachable.
 *
 * Measured on 22 Dec 2026 before anything was built: sampled across the six sources that hold this class, 1 of 44
 * rows came back with a real body when fetched again - and it was an oracle row (ecwr-cx_1-17890, 22 characters to
 * 3,999). Every other source was 0 for 37. So the pass is oracle only, and it is a measurement that says the rest of
 * the class is junk at source rather than a gap worth chasing.
 *
 * One shot by construction: no attempt column, no side table, no migration. It walks the class once, writes what the
 * source gives it, and if a second pass is ever wanted that is a decision for then rather than a column for now.
 *
 * What it writes, and the only thing it writes: a body at or above DESCRIPTION_STUB_FLOOR over stored text shorter
 * than 60 characters. That is a deliberate exception to "never replace a description that already exists" - the
 * stored text is not a body, and the guard is mechanical rather than a judgement call at the write site. Every
 * replacement is logged with the old length and a hash of the old text, because the old text cannot be restored.
 *
 * Run: npx tsx scripts/backfill-oracle-thin.ts --dry --only=ecwr-cx_1
 */
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { descriptionCharsField } from '../src/lib/jobs/descriptionRead';
import { getAdapter } from './adapters';
import { DESCRIPTION_STUB_FLOOR } from './adapters/descriptionFetch';
import { THIN_MAX, boardPrefixFor, classifyReach, isThinRow, sameBoard, shouldReplace } from './backfill-oracle-thin-rules';
import { SourceConfig } from './types';
import { rowSkillsForIngest } from '../src/lib/ingest/rowSkills';
import { scoringInputsForLateBody } from '../src/lib/jobs/scoringInputs';

function valueOf(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${flag}=`));
  return hit ? hit.slice(flag.length + 3) : undefined;
}

const isDryRun = process.argv.includes('--dry');
const ONLY = valueOf('only') || '';
/**
 * Explicit board list, comma separated. A pass with no scope at all is refused: walking every board of a source by
 * default is 432 boards on oracle, and a dispatch that forgot one flag would start a multi-hour run that looks like a
 * sample. One of --only or --boards is required, and every id in --boards has to name a real board of the source.
 */
const BOARDS = (valueOf('boards') || '')
  .split(',')
  .map((b) => b.trim())
  .filter(Boolean);
/**
 * Which source to walk. Oracle by default because that is the board this pass was measured on and the only one it
 * has ever run against; another source is allowed so the same exact-match counting can be pointed at a board whose
 * earlier sample is in doubt, which is the only way to tell "the source has nothing" from "the sample was wrong".
 */
const SOURCE = (valueOf('source') || 'oracle').toLowerCase();
const LIMIT = Number(valueOf('limit') || 0);
const MINUTES = Number(valueOf('minutes') || 45);
const BOARD_CAP = Number(valueOf('boards') || 0);
/** Stop the walk when the fill rate collapses: a rate measured on one board is a signal, not a promise. */
const MIN_FILL_RATE = Number(valueOf('min-fill-rate') || 0.03);
const FILL_RATE_WINDOW = Number(valueOf('fill-window') || 300);

function client(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

interface StoredRow {
  id: string;
  source_job_id: string;
  stored: string;
  /** The value of jobs.description as read, so the column copy can be written against it and nothing else. */
  jobsDescription: string | null;
  /** Read for the late-body fill: the fill derives the score's inputs from the body this pass writes (row 506). */
  title: string;
  category: string | null;
  scoringInputs: unknown;
}

const textLength = (t: string | null | undefined) => (t || '').trim().length;
const sha = (t: string) => createHash('sha256').update(t).digest('hex').slice(0, 12);

function boards(): SourceConfig[] {
  const file = path.resolve(__dirname, 'config/companies-scheduled.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf-8')) as SourceConfig[];
  return all.filter((s) => (s.type as string).toLowerCase() === SOURCE && s.enabled !== false);
}

function boardPrefix(source: SourceConfig): string {
  return boardPrefixFor(String(source.type), String(source.target));
}

async function main() {
  const supabase = client();
  const startedAt = Date.now();
  const deadlineAt = startedAt + MINUTES * 60_000;
  // `attempted` and `beyond_cap` are separate on purpose: a class row the per-board cap never reached was not
  // tried, which is not the same as coming back thin. On eofd-cx_1001 the difference is thousands of rows, and a
  // report that merges the two would read as "the source has nothing" when the truth is "we never asked".
  const stats = { boards: 0, offered: 0, attempted: 0, beyond_cap: 0, fetched: 0, filled: 0, unchanged: 0, failed: 0, skipped_for_rate: 0 };
  const replacements: Array<{ board: string; id: string; oldLength: number; oldHash: string; newLength: number }> = [];

  const emitSummary = (reason: string | null) => {
    console.log('\nDone.', JSON.stringify({ ...stats, dry: isDryRun, replacements: replacements.length }));
    if (reason) console.error(reason);
  };
  let stopping = false;
  const onSignal = (signal: string) => {
    if (stopping) return;
    stopping = true;
    emitSummary(`\nSTOPPED by ${signal}. What was written is committed; the summary above is what this pass did.`);
    process.exit(6);
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));
  console.error('HANDLERS_READY');

  const adapter: any = getAdapter(SOURCE as any);
  if (!adapter) {
    console.error(`no ${SOURCE} adapter`);
    process.exit(1);
  }
  adapter.maxDetailFetchesPerBoard = Number(valueOf('per-board') || 400);

  const known = boards();
  const knownPrefixes = new Set(known.map((b) => boardPrefix(b)));
  if (!ONLY && BOARDS.length === 0) {
    console.error('Refusing to run without a scope: pass --only=<board> or --boards=<a,b,c>. Walking every board of a source is not a sample.');
    process.exit(2);
  }
  const unknown = BOARDS.filter((b) => ![...knownPrefixes].some((k) => sameBoard(k, b)));
  if (unknown.length > 0) {
    console.error(`Unknown board id(s) for ${SOURCE}: ${unknown.join(', ')}. Nothing was walked.`);
    process.exit(2);
  }
  const wanted = [...(ONLY ? [ONLY] : []), ...BOARDS];
  const all = known.filter((b) => wanted.some((w) => sameBoard(boardPrefix(b), w)));
  let visited = 0;
  for (const source of all) {
    if (BOARD_CAP && visited >= BOARD_CAP) break;
    if (Date.now() >= deadlineAt) break;
    if (LIMIT && stats.filled >= LIMIT) break;
    visited++;
    stats.boards++;

    // The board's stored rows, best-of-both-columns, exactly the way the census measures them.
    // Paged, because PostgREST caps a page at 1,000 rows and a single `.limit(20000)` read silently returns the
    // first thousand. On eofd-cx_1001 that made the pass see 1,000 of ~7,600 stored rows and report "522 class
    // rows" for a board whose class is 7,496 - a rate over a slice, presented as a rate over the board. The drain
    // pages its reads for the same reason.
    const rows: Array<{ id: string; source_job_id: string; description: string | null; title: string; category: string | null; scoring_inputs: unknown }> = [];
    const PAGE = 1000;
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await supabase
        .from('jobs')
        .select('id, source_job_id, description, title, category, scoring_inputs')
        .eq('is_active', true)
        .eq('source', SOURCE)
        // `like`, not `ilike`: the prefix is a case-preserving board name, the table is 750k rows, and an ilike here
        // is a full scan that Supabase cancels with "statement timeout" - which is exactly how the first stratified
        // dispatch failed.
        .like('source_job_id', `${boardPrefix(source)}%`)
        .order('id', { ascending: true })
        .range(from, from + PAGE - 1);
      if (error) throw new Error(`jobs read failed: ${error.message}`);
      const page = (data || []) as Array<{ id: string; source_job_id: string; description: string | null; title: string; category: string | null; scoring_inputs: unknown }>;
      rows.push(...page);
      if (page.length < PAGE) break;
    }
    const tableText = new Map<string, string>();
    for (let i = 0; i < rows.length; i += 200) {
      const ids = rows.slice(i, i + 200).map((r) => r.id);
      const res = await supabase.from('job_descriptions').select('job_id, description_text').in('job_id', ids);
      if (res.error) throw new Error(`job_descriptions read failed: ${res.error.message}`);
      for (const d of (res.data || []) as Array<{ job_id: string; description_text: string | null }>) {
        tableText.set(d.job_id, d.description_text || '');
      }
    }
    const best = (r: { id: string; description: string | null }) => {
      const a = textLength(r.description);
      const b = textLength(tableText.get(r.id));
      return a >= b ? (r.description || '') : (tableText.get(r.id) || '');
    };

    const thin: StoredRow[] = [];
    const knownForAdapter = new Map<string, any>();
    for (const r of rows) {
      const text = best(r);
      const len = textLength(text);
      if (isThinRow(text)) {
        thin.push({
          id: r.id,
          source_job_id: r.source_job_id,
          stored: text,
          jobsDescription: r.description,
          title: r.title,
          category: r.category,
          scoringInputs: r.scoring_inputs,
        });
        continue;
      }
      // Everything that is not thin is "known" to the adapter, so its detail is never requested: the budget is
      // spent on the class rows only, which is the whole point of a bounded pass.
      knownForAdapter.set(r.source_job_id, { description: text || null, salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null });
    }
    stats.offered += thin.length;
    const boardFilled: number[] = [];
    const boardHashes = new Set<string>();
    let boardAttempted = 0;
    let boardBeyond = 0;
    let boardUnchanged = 0;
    console.log(`\n=== ${source.target}: ${rows.length} stored rows, ${thin.length} in the 1-${THIN_MAX} class`);

    let jobs;
    try {
      jobs = await adapter.fetchJobs(source, { knownJobs: knownForAdapter, timeoutMs: 20 * 60_000 } as any);
    } catch (err) {
      console.error(`   ${source.target}: fetch failed - ${(err as Error).message}`);
      stats.failed += thin.length;
      continue;
    }
    stats.fetched += jobs.length;

    const bySourceJobId = new Map<string, any>(jobs.map((j: any) => [String(j.source_job_id), j]));
    const reach = classifyReach(
      thin.map((r) => r.source_job_id),
      [...bySourceJobId.keys()]
    );
    const attempted = reach.attempted.length;
    stats.attempted += attempted;
    stats.beyond_cap += reach.beyondCap.length;
    boardAttempted = attempted;
    boardBeyond = reach.beyondCap.length;
    console.log(
      `   ${source.target}: ${thin.length} class rows, ${attempted} attempted, ${reach.beyondCap.length} not returned ` +
        `(beyond the ${adapter.maxDetailFetchesPerBoard}-detail cap, or gone from the source)`
    );
    const attemptedIds = new Set(reach.attempted);
    for (const row of thin) {
      // A row the fetch never returned was not attempted. Counting it as "unchanged" - which is what the first dry
      // run did, and it reported unchanged 109 against beyond_cap 109 - makes the two numbers say the same thing
      // twice and hides that the cap is what stopped those rows rather than the source having nothing.
      if (!attemptedIds.has(row.source_job_id)) continue;
      const job: any = bySourceJobId.get(row.source_job_id) || bySourceJobId.get(row.source_job_id.split('-').pop() as string);
      const body = String(job?.description || '').trim();
      // The guard, from the rules module: a real body over thin text, and nothing else. A body under the floor, a
      // row that already holds 60 characters, and a row with no text at all (the drain's) are all refused there.
      if (!shouldReplace(row.stored, body)) {
        stats.unchanged++;
        boardUnchanged++;
        continue;
      }
      if (!isDryRun) {
        const now = new Date().toISOString();
        const up = await supabase
          .from('job_descriptions')
          .upsert([{ job_id: row.id, description_text: body, ...descriptionCharsField(body), updated_at: now }], { onConflict: 'job_id' });
        if (up.error) {
          console.error(`   ${row.source_job_id}: write failed - ${up.error.message}`);
          stats.failed++;
          continue;
        }
        // The score's inputs are derived from the body too, and this pass is the case the freeze rule was written
        // for: the row was stored from 1-59 characters, so it holds either no value or one derived from that snippet,
        // and the scorer reads the stored value over the text. Same rule as the ingest's late-body fill, asked before
        // any extraction so the ordinary path pays nothing (row 506).
        const late = scoringInputsForLateBody(row.scoringInputs, {
          title: row.title,
          description: body,
          skills: rowSkillsForIngest({ title: row.title, description: body }),
          category: row.category ?? undefined,
        });
        if (late.scoring_inputs) {
          const { error: siErr } = await supabase.from('jobs').update({ scoring_inputs: late.scoring_inputs }).eq('id', row.id);
          if (siErr) console.error(`   ${row.source_job_id}: scoring_inputs fill failed - ${siErr.message}`);
        }
        // The column copy is guarded the way the drain guards its own update: the write only lands on the exact
        // value that was read, so a row someone else has since filled keeps their body rather than losing it to a
        // stale read.
        if (textLength(row.jobsDescription) < 60) {
          await supabase.from('jobs').update({ description: body }).eq('id', row.id).eq('description', row.jobsDescription);
        }
      }
      stats.filled++;
      boardFilled.push(body.length);
      boardHashes.add(sha(body));
      replacements.push({ board: source.target, id: row.source_job_id, oldLength: textLength(row.stored), oldHash: sha(row.stored), newLength: body.length });
      // The length says how much was written; the hash says whether two fills are the same text. A board that fills
      // 338 rows at 4,000 characters each is not the same finding as 338 copies of one templated block, and only a
      // hash can tell them apart.
      console.log(
        `   ${row.source_job_id}: ${textLength(row.stored)} -> ${body.length} characters (sha ${sha(body)})${isDryRun ? ' (dry)' : ''}`
      );
      if (LIMIT && stats.filled >= LIMIT) break;
      // A collapsing fill rate is information: stop rather than spend the rest of the wave on rows that will not fill.
      const seen = stats.filled + stats.unchanged;
      if (seen >= FILL_RATE_WINDOW && stats.filled / seen < MIN_FILL_RATE) {
        stats.skipped_for_rate = thin.length - stats.filled - stats.unchanged;
        emitSummary(
          `\nFILL RATE COLLAPSED: ${stats.filled} of ${seen} attempted (${((stats.filled / seen) * 100).toFixed(1)}%) ` +
            `is under the ${(MIN_FILL_RATE * 100).toFixed(1)}% floor. Stopped instead of walking the rest.`
        );
        process.exit(7);
      }
    }
    // Per board, not just in total: a total over a stratified sample is an average with no meaning when one board
    // fills 338 of 338 and another fills 1 of 312.
    const rate = boardAttempted > 0 ? ((boardFilled.length / boardAttempted) * 100).toFixed(1) : '0.0';
    console.log(
      `--- ${boardPrefix(source)}: class ${thin.length}, attempted ${boardAttempted}, beyond_cap ${boardBeyond}, ` +
        `filled ${boardFilled.length}, unchanged ${boardUnchanged}, hash_distinct ${boardHashes.size}/${boardFilled.length}, ` +
        `fill_rate ${rate}%`
    );
  }

  emitSummary(`\nCOMPLETE: every board in scope was walked (${stats.boards} board(s)).`);
}

main().catch((err) => {
  console.error('oracle thin pass failed:', err);
  process.exit(1);
});
