#!/usr/bin/env npx tsx
/**
 * Classify the rows THIS RUN inserted, so a row written by the Python lane is never served without a category.
 *
 * 28 Dec 2026. `384c1e7a4f` removed the Python scraper's second classifier - right in intent, it wrote 7.5% of active
 * rows with no provenance - but nothing took its place on that path, so every row the Python fetchers insert lands
 * with `category` null. The only thing healing them was the oldest-first repair pass inside the TypeScript ingest, and
 * that reads from the bottom of the table: a row written this morning waits behind every older null.
 *
 * This is the run-scoped half. It runs as a job in the Python ingest workflow, after the cohorts have written, and
 * classifies what that run inserted - scoped by `created_at`, with `category_source: 'rules'` on every row it writes.
 * The repair pass stays as a safety net for rows written before the writer was fixed; it is not the mechanism here.
 *
 * Usage: npx tsx scripts/classify-run-rows.ts --since 2026-12-28T12:00:00Z [--limit N] [--dry-run]
 *   --since    required: rows created at or after this instant. Defaults to $RUN_STARTED_AT when set, because the
 *              workflow passes the run's own start that way.
 *
 * Exit codes: 0 when every row it read was classified or had nothing to classify; 1 when a write failed, because a
 * run that leaves rows unclassified while reporting success is the defect this file exists to end. Hitting the cap is
 * a warning, not a failure: it means the run wrote more than one pass covers, and the next pass sees the rest.
 */
import { createClient } from '@supabase/supabase-js';
import { fillCategoriesForRun } from './utils/categoryFill';

function arg(name: string): string | null {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

async function main(): Promise<void> {
  const since = (arg('since') || process.env.RUN_STARTED_AT || '').trim();
  const dryRun = process.argv.includes('--dry-run');
  const limitArg = arg('limit');
  const limit = limitArg ? Number(limitArg) : undefined;
  if (limit !== undefined && !Number.isFinite(limit)) {
    console.error(`[category-run-fill] --limit must be a number, got ${JSON.stringify(limitArg)}`);
    process.exit(1);
  }

  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '').trim();
  if (!url || !key) {
    console.error('::error title=Classify failed::[category-run-fill] no Supabase credentials in the environment; nothing can be classified.');
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const out = await fillCategoriesForRun(supabase, { since, limit, dryRun });

  console.log(
    `[category-run-fill] since ${out.since}${dryRun ? ' (dry run)' : ''}: read ${out.scanned}, ` +
      `filled ${out.filled}, left null ${out.leftNull}, unchanged ${out.unchanged}, failed ${out.failed}`
  );
  const tally = Object.entries(out.byCategory).sort((a, b) => b[1] - a[1]);
  if (tally.length > 0) console.log(`[category-run-fill] by category: ${tally.map(([k, v]) => `${k}=${v}`).join(' ')}`);
  if (out.truncated) {
    console.warn(
      `::warning::[category-run-fill] the read hit its cap, so some rows this run inserted are still unclassified; ` +
        `the next pass takes the rest.`
    );
  }
  if (out.failed > 0) {
    console.error(`::error::[category-run-fill] ${out.failed} row(s) could not be written; the run left them unclassified.`);
    process.exit(1);
  }
}

main().catch((err) => {
  // An annotation, because the job log needs a token to read and an annotation does not (row 358).
  const reason = (err instanceof Error ? err.message : String(err)).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
  console.error(`::error title=Classify failed::[category-run-fill] ${reason}`);
  process.exit(1);
});
