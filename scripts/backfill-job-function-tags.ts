/**
 * Make public.job_function_tags agree with jobs.job_function_category, once (row 384).
 *
 * The migration (20270101n) keeps the two in step from the moment it is applied. This is for the rows that already
 * disagreed by then. It walks jobs by id in batches, and the database does the comparing and the writing, so a batch is
 * one short statement and a second run finds nothing to do.
 *
 *   npx tsx scripts/backfill-job-function-tags.ts                     count what disagrees, write nothing
 *   npx tsx scripts/backfill-job-function-tags.ts --apply             repair it
 *   npx tsx scripts/backfill-job-function-tags.ts --apply --after=<job id>   go on from where a stopped run got to
 *   --batch=1000   jobs per statement      --pause-ms=200   rest between statements
 *
 * When it has finished, count once more. A job whose category changed in the same instant as its batch can be written from the
 * value before the change; a second run puts that right.
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.
 */
import * as dotenv from 'dotenv';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';

interface Options {
  apply: boolean;
  after: string | null;
  batch: number;
  pauseMs: number;
  log?: (line: string) => void;
}

export interface TagRepairTotals {
  jobsRead: number;
  /** Rows written by a repair, or rows that disagree when counting. */
  rows: number;
  missing: number;
  different: number;
  leftOver: number;
  lastId: string | null;
}

/** Walks every job once. Throws on the first failed batch and names the id to resume from: each batch before it is committed. */
export async function walkTags(rpc: (fn: string, args: object) => Promise<{ data: any; error: { message: string } | null }>, options: Options): Promise<TagRepairTotals> {
  const log = options.log ?? console.log;
  const totals: TagRepairTotals = { jobsRead: 0, rows: 0, missing: 0, different: 0, leftOver: 0, lastId: options.after };
  for (let batches = 1; ; batches++) {
    const { data, error } = await rpc(options.apply ? 'job_function_tags_backfill_batch' : 'job_function_tags_drift', {
      p_after: totals.lastId,
      p_limit: options.batch,
    });
    if (error) throw new Error(`batch after ${totals.lastId ?? 'the start'} failed: ${error.message}. Go on with --after=${totals.lastId ?? ''}`);
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.last_id) return totals;
    totals.jobsRead += row.jobs_read;
    totals.missing += row.missing ?? 0;
    totals.different += row.different ?? 0;
    totals.leftOver += row.left_over ?? 0;
    totals.rows += options.apply ? row.rows_written : row.missing + row.different + row.left_over;
    totals.lastId = row.last_id;
    if (batches % 50 === 0) log(`   ${totals.jobsRead} jobs read, ${totals.rows} ${options.apply ? 'repaired' : 'disagree'}, at ${totals.lastId}`);
    if (options.pauseMs > 0) await new Promise((r) => setTimeout(r, options.pauseMs));
  }
}

async function main() {
  dotenv.config();
  const args = process.argv.slice(2);
  const valueOf = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const apply = args.includes('--apply');
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const totals = await walkTags(async (fn, rpcArgs) => supabase.rpc(fn, rpcArgs), {
    apply,
    after: valueOf('after') || null,
    batch: Number(valueOf('batch') || 1000),
    pauseMs: Number(valueOf('pause-ms') ?? 200),
  });
  console.log(
    apply
      ? `Done. ${totals.jobsRead} jobs read, ${totals.rows} tags repaired.`
      : `Counted, nothing written. ${totals.jobsRead} jobs read, ${totals.rows} tags disagree with the column: ` +
          `${totals.missing} missing, ${totals.different} different, ${totals.leftOver} left over from a cleared category. Add --apply to repair them.`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
}
