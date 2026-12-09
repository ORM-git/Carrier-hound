/**
 * One-off backfill of jobs.work_authorization_requirements (row 29) with the SAME extractor ingest uses
 * (src/lib/jobs/workAuthorizationRequirements.ts, work-authorization-requirements-v1).
 *
 * - Default is a dry run: it reads and classifies and prints coverage counts, and writes nothing.
 * - --write updates ONLY the work_authorization_requirements column, only on rows where it is still NULL.
 *   Every classified row gets a non-null object (a "not stated" result is still an object), so a re-run
 *   resumes where it stopped and never reclassifies finished rows.
 * - Keyset pagination on id (no OFFSET). Description text comes from job_descriptions.description_text,
 *   falling back to jobs.description when the row has none there.
 * - Bounded: --max-rows, --concurrency (default 4), --pause-ms between batches, and it stops on a high error rate
 *   or a slow database (abort threshold) instead of pushing harder.
 * Usage: npx tsx scripts/backfill-work-authorization.ts [--write] [--max-rows N] [--batch 200] [--concurrency 4] [--pause-ms 250]
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { extractWorkAuthorizationRequirements, type WorkAuthRequirements } from '../src/lib/jobs/workAuthorizationRequirements';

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
  };
}

export interface Tally {
  scanned: number;
  updated: number;
  failed: number;
  noDescription: number;
  byField: Record<'sponsorship' | 'citizenship' | 'clearance' | 'workAuthorization', Record<string, number>>;
}

export const emptyTally = (): Tally => ({
  scanned: 0,
  updated: 0,
  failed: 0,
  noDescription: 0,
  byField: { sponsorship: {}, citizenship: {}, clearance: {}, workAuthorization: {} },
});

export function tallyResult(t: Tally, r: WorkAuthRequirements): void {
  for (const f of ['sponsorship', 'citizenship', 'clearance', 'workAuthorization'] as const) {
    const key = r[f].status ?? (r[f].ambiguous ? 'ambiguous' : 'not_stated');
    t.byField[f][key] = (t.byField[f][key] ?? 0) + 1;
  }
}

/** Pure: classify one row. Rows with no description text still get an object (all "not stated"). */
export function classifyRow(description: string | null | undefined): WorkAuthRequirements {
  return extractWorkAuthorizationRequirements({ description: description ?? '' });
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
    let q = supabase.from('jobs').select(hasDescTable ? 'id' : 'id, description').is('work_authorization_requirements', null).eq('is_active', true).order('id', { ascending: true }).limit(Math.min(o.batch, o.maxRows - t.scanned));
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

    const work = ids.map((id) => ({ id, result: classifyRow(text.get(id)), hadText: text.has(id) }));
    for (const w of work) {
      t.scanned++;
      if (!w.hadText) t.noDescription++;
      tallyResult(t, w.result);
    }
    if (o.write) {
      for (let i = 0; i < work.length; i += o.concurrency) {
        await Promise.all(
          work.slice(i, i + o.concurrency).map(async (w) => {
            // Only touches rows still NULL: a concurrent ingest write (same extractor) is never overwritten.
            const { error: uErr } = await supabase.from('jobs').update({ work_authorization_requirements: w.result }).eq('id', w.id).is('work_authorization_requirements', null);
            if (uErr) t.failed++;
            else t.updated++;
          }),
        );
      }
    }
    const elapsed = Date.now() - started;
    if (elapsed > o.slowBatchMs) slow++;
    console.log(`[batch] scanned=${t.scanned} updated=${t.updated} failed=${t.failed} noDesc=${t.noDescription} lastId=${cursor} ms=${elapsed}`);
    abortedReason = o.write ? shouldAbort(t, slow, o) : null;
    if (abortedReason) break;
    if (o.pauseMs) await sleep(o.pauseMs);
  }
  return { tally: t, abortedReason };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  console.log(`Work-authorization backfill: ${o.write ? 'WRITE' : 'DRY RUN (nothing is written)'} maxRows=${o.maxRows} batch=${o.batch} concurrency=${o.concurrency}`);
  const { tally, abortedReason } = await run(client(), o);
  console.log(JSON.stringify({ mode: o.write ? 'write' : 'dry-run', ...tally, abortedReason }, null, 2));
  if (abortedReason) { console.error(`Aborted: ${abortedReason}`); process.exit(3); }
  if (o.write && tally.failed > 0) process.exit(1);
}

const isMain = Boolean(process.argv[1]) && (path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) || process.argv[1].endsWith('backfill-work-authorization.ts'));
if (isMain) main().catch((e) => { console.error('Backfill failed:', e?.message || e); process.exit(1); });
