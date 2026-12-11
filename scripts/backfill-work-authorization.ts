/**
 * One-off backfill of jobs.work_authorization_requirements (row 29) with the SAME extractor ingest uses
 * (src/lib/jobs/workAuthorizationRequirements.ts, currently work-authorization-requirements-v2; v1 rows are stale
 * and are only revisited with --restamp-stale-version).
 *
 * - Default is a dry run: it reads and classifies and prints coverage counts, and writes nothing.
 * - --write updates ONLY the work_authorization_requirements column, only on rows where it is still NULL.
 *   A classified row always gets a non-null object (a "not stated" result is still an object), so a re-run
 *   resumes where it stopped and never reclassifies finished rows.
 * - A row with NO description text is never stamped: it stays NULL, is counted in noDescription, and a later run
 *   picks it up again. Writing "not stated" there would look final forever, because the resume rule skips non-null
 *   rows, and the column would silently understate coverage.
 *   Description text comes from job_descriptions.description_text. jobs.description is used only when the whole
 *   job_descriptions table is absent: production does not write jobs.description once that table exists and the
 *   descriptions upsert is not fatal, so a missing description_text means missing text, not empty text.
 * - A row counts as updated only when the write actually changed it: the update carries .select('id'), so a row a
 *   concurrent ingest write won the race for lands in raced, not updated.
 * - Only is_active = true rows are read. The feed filters that use this column only ever query active jobs, and a
 *   row that reactivates later still has the column NULL, so a later run picks it up.
 * - Keyset pagination on id (no OFFSET).
 * - Bounded: --max-rows, --concurrency (default 4), --pause-ms between batches, and it stops on a high error rate
 *   or a slow database (abort threshold) instead of pushing harder.
 * - --restamp-stale-version also revisits rows stamped by a superseded classifier version (STALE_WORK_AUTH_VERSIONS).
 *   Those rows are NOT null, so without it they keep a classification that can hide a job the candidate could do. The
 *   stored object carries its version, so this is decidable per row, and the same guarded update means a concurrent
 *   write of the current version is never overwritten. Off by default: the owner's instruction was that existing
 *   values stay, so a rewrite is a separate, explicit run.
 * Usage: npx tsx scripts/backfill-work-authorization.ts [--write] [--max-rows N] [--batch 200] [--concurrency 4] [--pause-ms 250] [--restamp-stale-version]
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import {
  extractWorkAuthorizationRequirements,
  STALE_WORK_AUTH_VERSIONS,
  WORK_AUTH_REQUIREMENTS_VERSION,
  type WorkAuthRequirements,
} from '../src/lib/jobs/workAuthorizationRequirements';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envLocalPath = path.resolve(__dirname, '../.env.local');
if (fs.existsSync(envLocalPath)) dotenv.config({ path: envLocalPath, override: true });

export interface BackfillOptions {
  write: boolean;
  maxRows: number;
  batch: number;
  concurrency: number;
  pauseMs: number;
  maxErrorRate: number;
  slowBatchMs: number;
  maxSlowBatches: number;
  /** Also revisit rows stamped by a superseded classifier version, not only NULL rows. */
  restampStaleVersion: boolean;
}

export function parseArgs(argv: string[]): BackfillOptions {
  const num = (flag: string, def: number, min: number, max: number) => {
    const i = argv.indexOf(flag);
    if (i === -1) return def;
    const v = Number.parseInt(argv[i + 1] ?? '', 10);
    if (!Number.isFinite(v) || v < min || v > max) throw new Error(`${flag} must be an integer ${min}..${max}`);
    return v;
  };
  return {
    write: argv.includes('--write'),
    maxRows: num('--max-rows', 1_000_000, 1, 2_000_000),
    batch: num('--batch', 200, 10, 500),
    concurrency: num('--concurrency', 4, 1, 8),
    pauseMs: num('--pause-ms', 250, 0, 10_000),
    maxErrorRate: 0.05,
    slowBatchMs: num('--slow-batch-ms', 60_000, 1_000, 600_000),
    maxSlowBatches: 5,
    restampStaleVersion: argv.includes('--restamp-stale-version'),
  };
}

/**
 * The PostgREST filter that decides which rows this run may touch. NULL rows always qualify; with restamping on, so
 * do rows stamped by a stale version. The same expression guards the write, so a row another writer just stamped with
 * the current version fails both terms and is never overwritten.
 */
export const staleVersionOrNullFilter = (): string =>
  ['work_authorization_requirements.is.null', ...STALE_WORK_AUTH_VERSIONS.map((v) => `work_authorization_requirements->>version.eq.${v}`)].join(',');

export interface Tally {
  scanned: number;
  updated: number;
  failed: number;
  /** Rows left NULL because they carry no description text at all (never stamped). */
  noDescription: number;
  /** Rows a concurrent writer classified first: the guarded update matched no row. */
  raced: number;
  byField: Record<'sponsorship' | 'clearance' | 'workAuthorization', Record<string, number>>;
}

export const emptyTally = (): Tally => ({
  scanned: 0,
  updated: 0,
  failed: 0,
  noDescription: 0,
  raced: 0,
  byField: { sponsorship: {}, clearance: {}, workAuthorization: {} },
});

export function tallyResult(t: Tally, r: WorkAuthRequirements): void {
  for (const f of ['sponsorship', 'clearance', 'workAuthorization'] as const) {
    const key = r[f].status ?? (r[f].ambiguous ? 'ambiguous' : 'not_stated');
    t.byField[f][key] = (t.byField[f][key] ?? 0) + 1;
  }
}

/**
 * Pure: classify one row. A row with no description text returns null and must be left NULL - an all-"not stated"
 * object written now would be indistinguishable from a real classification on every later run.
 */
export function classifyRow(description: string | null | undefined): WorkAuthRequirements | null {
  if (typeof description !== 'string' || description.trim() === '') return null;
  return extractWorkAuthorizationRequirements({ description });
}

export interface WorkItem {
  id: string;
  result: WorkAuthRequirements | null;
  hadText: boolean;
}

/** Pure: the rows this run may write. Rows with no text are held back so they stay NULL. */
export function rowsToWrite(items: WorkItem[]): WorkItem[] {
  return items.filter((w) => w.result !== null);
}

export function shouldAbort(t: Tally, slowBatches: number, o: BackfillOptions): string | null {
  const attempted = t.updated + t.failed;
  if (attempted >= 200 && t.failed / attempted > o.maxErrorRate) return `error rate ${(t.failed / attempted * 100).toFixed(1)}% over ${(o.maxErrorRate * 100).toFixed(0)}%`;
  if (slowBatches >= o.maxSlowBatches) return `${slowBatches} batches slower than ${o.slowBatchMs}ms (database under load)`;
  return null;
}

function client(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('Supabase credentials missing in environment.');
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function run(supabase: SupabaseClient, o: BackfillOptions): Promise<{ tally: Tally; abortedReason: string | null }> {
  const t = emptyTally();
  let cursor: string | null = null;
  let slow = 0;
  let abortedReason: string | null = null;
  let hasDescTable = true;
  { const { error } = await supabase.from('job_descriptions').select('job_id').limit(1); if (error) hasDescTable = false; }
  { const { error } = await supabase.from('jobs').select('work_authorization_requirements').limit(1); if (error) throw new Error(`column work_authorization_requirements is missing: ${error.message}`); }

  while (t.scanned < o.maxRows) {
    const started = Date.now();
    let q = supabase.from('jobs').select(hasDescTable ? 'id' : 'id, description').eq('is_active', true).order('id', { ascending: true }).limit(Math.min(o.batch, o.maxRows - t.scanned));
    q = o.restampStaleVersion ? q.or(staleVersionOrNullFilter()) : q.is('work_authorization_requirements', null);
    if (cursor) q = q.gt('id', cursor);
    const { data: jobs, error } = await q;
    if (error) throw new Error(`read failed: ${error.message}`);
    if (!jobs || jobs.length === 0) break;
    const ids = (jobs as any[]).map((j) => j.id as string);
    cursor = ids[ids.length - 1];

    const text = new Map<string, string>();
    if (hasDescTable) {
      const { data: descs, error: dErr } = await supabase.from('job_descriptions').select('job_id, description_text').in('job_id', ids);
      if (dErr) throw new Error(`description read failed: ${dErr.message}`);
      for (const d of (descs ?? []) as any[]) if (typeof d.description_text === 'string') text.set(d.job_id, d.description_text);
    } else {
      for (const j of jobs as any[]) if (typeof j.description === 'string') text.set(j.id, j.description);
    }

    const work: WorkItem[] = ids.map((id) => ({ id, result: classifyRow(text.get(id)), hadText: text.has(id) }));
    for (const w of work) {
      t.scanned++;
      if (w.result === null) { t.noDescription++; continue; }
      tallyResult(t, w.result);
    }
    if (o.write) {
      const writable = rowsToWrite(work);
      for (let i = 0; i < writable.length; i += o.concurrency) {
        await Promise.all(
          writable.slice(i, i + o.concurrency).map(async (w) => {
            // Only touches rows still NULL: a concurrent ingest write (same extractor) is never overwritten.
            // .select('id') is what makes the counter honest: no returned row means the guarded update matched
            // nothing (another writer got there first), which is not an update.
            let u = supabase
              .from('jobs')
              .update({ work_authorization_requirements: w.result })
              .eq('id', w.id);
            u = o.restampStaleVersion ? u.or(staleVersionOrNullFilter()) : u.is('work_authorization_requirements', null);
            const { data: changed, error: uErr } = await u.select('id');
            if (uErr) t.failed++;
            else if (changed && changed.length > 0) t.updated++;
            else t.raced++;
          }),
        );
      }
    }
    const elapsed = Date.now() - started;
    if (elapsed > o.slowBatchMs) slow++;
    console.log(`[batch] scanned=${t.scanned} updated=${t.updated} failed=${t.failed} noDesc=${t.noDescription} raced=${t.raced} lastId=${cursor} ms=${elapsed}`);
    abortedReason = o.write ? shouldAbort(t, slow, o) : null;
    if (abortedReason) break;
    if (o.pauseMs) await sleep(o.pauseMs);
  }
  return { tally: t, abortedReason };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  console.log(`Work-authorization backfill: ${o.write ? 'WRITE' : 'DRY RUN (nothing is written)'} maxRows=${o.maxRows} batch=${o.batch} concurrency=${o.concurrency} classifier=${WORK_AUTH_REQUIREMENTS_VERSION} restampStaleVersion=${o.restampStaleVersion}`);
  const { tally, abortedReason } = await run(client(), o);
  console.log(JSON.stringify({ mode: o.write ? 'write' : 'dry-run', ...tally, abortedReason }, null, 2));
  if (abortedReason) { console.error(`Aborted: ${abortedReason}`); process.exit(3); }
  if (o.write && tally.failed > 0) process.exit(1);
}

const isMain = Boolean(process.argv[1]) && (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) || process.argv[1].endsWith('backfill-work-authorization.ts'));
if (isMain) main().catch((e) => { console.error('Backfill failed:', e?.message || e); process.exit(1); });
