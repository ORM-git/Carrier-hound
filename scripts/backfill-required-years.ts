/**
 * Backfill `jobs.min_experience_years` / `jobs.max_experience_years` - the pair the feed reads - in waves.
 *
 * Why: the years-band filter, the card's experience chip and the demo all read that pair, and until 25 Dec 2026 only
 * the Python pipeline wrote it, for about 105 seed sources out of the 22,907-source config. The TypeScript ingest wrote
 * `experience_years_min` / `experience_years_max`, a different pair nothing in the API reads. The ingest write is fixed
 * in the same change; the rows already in the corpus need this pass.
 *
 * Three modes, all read-only unless `--write` is passed:
 *
 *   --mode=jsonb    Wave A. Projects `seniority_experience -> 'years' -> 'min'/'max'` into the read pair. No text is
 *                   read and nothing is derived: the extractor already wrote this value at ingest, and this moves it to
 *                   the column the API looks at. Provenance stamped `seniority_experience`.
 *   --mode=text     Wave B. Rows the jsonb cannot answer, run through `parseYearsOfExperience` - the extractor the band
 *                   filter's semantics and the Python pipeline are contract-tested against. Provenance `description`.
 *   --mode=compare  Neither writes: it reads one wave, computes both answers for every row, and counts where they
 *                   disagree. Run this on the same 50 rows before either wave, because a column whose values come from
 *                   two extractors has two meanings until someone measures the gap.
 *
 * What it never does, in every mode:
 *  - it never writes a row that already carries a bound, so a second run is a no-op on the first run's work;
 *  - it never overwrites a row whose `experience_years_source` is anything other than the mode's own provenance, so an
 *    ATS-supplied bound is safe from both waves;
 *  - it never writes a value the source does not support: a null pair, a contradictory pair (`conflicts` naming years),
 *    or a body that states nothing produces no write at all. No default band, no level-to-years inference.
 *
 * Run one wave:
 *   npx tsx scripts/backfill-required-years.ts --mode=jsonb --wave=500
 *   npx tsx scripts/backfill-required-years.ts --mode=jsonb --wave=500 --write --after-id=<next_cursor from the last wave>
 *
 * The cursor is the last id the wave scanned, printed at the end of every wave. Waves are independent: stopping costs
 * the remainder of the current wave and nothing else.
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  answerFor,
  disagreement,
  foreignProvenance,
  type BackfillMode,
  type BackfillRow,
} from '../src/lib/jobs/requiredYearsBackfill';

const DEFAULT_WAVE = 500;
const MAX_WAVE = 5_000;
type Mode = BackfillMode;

function valueOf(flag: string): string | undefined {
  const hit = process.argv.find((a) => a.startsWith(`--${flag}=`));
  return hit ? hit.slice(flag.length + 3) : undefined;
}

const isWrite = process.argv.includes('--write');
const rawMode = (valueOf('mode') ?? 'jsonb').trim().toLowerCase();
if (rawMode !== 'jsonb' && rawMode !== 'text' && rawMode !== 'compare') {
  console.error(`--mode must be jsonb, text or compare (got "${rawMode}")`);
  process.exit(1);
}
const MODE: Mode = rawMode;
const waveArg = Number(valueOf('wave') ?? DEFAULT_WAVE);
const WAVE = Number.isFinite(waveArg) && waveArg > 0 ? Math.min(Math.floor(waveArg), MAX_WAVE) : DEFAULT_WAVE;
const AFTER_ID = (valueOf('after-id') ?? '').trim();

function client(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

type CandidateRow = BackfillRow & { id: string };

/**
 * One wave.
 *
 * Ordered by id and filtered with `id > cursor` rather than an offset: the ingest is writing to this table while the
 * backfill reads it, so a page that shifted underneath would skip rows or scan them twice.
 *
 * In jsonb mode the query asks for rows whose contract exists and whose read pair is empty; the null/conflict filter
 * runs in code because PostgREST cannot express "the jsonb's years are not both null" without a cast that fails on a
 * row of a different shape.
 */
async function readWave(supabase: SupabaseClient): Promise<CandidateRow[]> {
  let query = supabase
    .from('jobs')
    .select('id,description,seniority_experience,experience_years_source')
    .eq('is_active', true)
    .is('min_experience_years', null)
    .is('max_experience_years', null)
    .order('id', { ascending: true })
    .limit(WAVE);
  if (MODE !== 'text') query = query.not('seniority_experience', 'is', null);
  if (MODE === 'text') query = query.not('description', 'is', null);
  if (AFTER_ID) query = query.gt('id', AFTER_ID);
  const { data, error } = await query;
  if (error) throw new Error(`read failed: ${error.message}`);
  return (data ?? []) as CandidateRow[];
}

async function main() {
  const supabase = client();
  const startedAt = Date.now();
  const rows = await readWave(supabase);

  const stats = {
    scanned: rows.length,
    skipped_existing_source: 0,
    stated: 0,
    written: 0,
    no_statement: 0,
    failed: 0,
    disagree: 0,
    only_jsonb: 0,
    only_text: 0,
  };

  // Counted, not silently dropped: a row whose provenance belongs to someone else is a row this pass must not touch.
  const eligible: CandidateRow[] = [];
  for (const row of rows) {
    if (foreignProvenance(row, MODE)) {
      stats.skipped_existing_source += 1;
      continue;
    }
    eligible.push(row);
  }

  const groups = new Map<string, { min: number | null; max: number | null; source: string; ids: string[] }>();
  for (const row of eligible) {
    if (MODE === 'compare') {
      const verdict = disagreement(row);
      if (verdict === 'disagree') stats.disagree += 1;
      else if (verdict === 'only_jsonb') stats.only_jsonb += 1;
      else if (verdict === 'only_text') stats.only_text += 1;
      continue;
    }
    const answer = answerFor(row, MODE);
    if (!answer) continue;
    const key = `${answer.source}|${answer.bounds.min ?? 'null'}|${answer.bounds.max ?? 'null'}`;
    const group = groups.get(key) ?? { min: answer.bounds.min, max: answer.bounds.max, source: answer.source, ids: [] };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  stats.stated = [...groups.values()].reduce((n, g) => n + g.ids.length, 0);
  stats.no_statement = MODE === 'compare' ? 0 : eligible.length - stats.stated;

  if (MODE !== 'compare' && isWrite) {
    for (const [key, group] of groups) {
      const { error } = await supabase
        .from('jobs')
        .update({
          min_experience_years: group.min,
          max_experience_years: group.max,
          experience_years_source: group.source,
        })
        .in('id', group.ids);
      if (error) {
        stats.failed += group.ids.length;
        console.error(`wave: ${key} failed for ${group.ids.length} row(s): ${error.message}`);
        continue;
      }
      stats.written += group.ids.length;
    }
  }

  const cursor = rows.length > 0 ? rows[rows.length - 1].id : null;
  const report = {
    ...stats,
    mode: MODE,
    write: MODE === 'compare' ? false : isWrite,
    wave_size: WAVE,
    after_id: AFTER_ID || null,
    next_cursor: cursor,
    would_write: MODE === 'compare' || isWrite ? undefined : stats.stated,
    seconds: Math.round((Date.now() - startedAt) / 100) / 10,
  };
  console.log('WAVE ' + JSON.stringify(report));
  if (MODE === 'compare') console.log('compare mode: nothing was written. disagree is the number to read before any wave.');
  else if (!isWrite) console.log('dry run: nothing was written. Re-run with --write to apply this wave.');
  if (rows.length < WAVE) console.log('this was the last wave: fewer rows returned than the wave size.');
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
