/**
 * Salary text reparse (dry run first).
 *
 * Population: active jobs whose salary_text carries a currency amount and whose salary_min is null.
 * These are rows where a salary string was stored but no numbers were ever parsed out of it.
 *
 * This script never writes unless --apply is passed, and --apply requires --confirm-apply <count>
 * to match the count the dry run reported, so a write cannot happen by accident or on a different
 * population than the one that was reviewed.
 *
 * Enumeration needs the partial index from the proposed migration
 *   create index concurrently jobs_salary_text_reparse_idx
 *     on public.jobs (id) where salary_min is null and salary_text is not null;
 * Without it, the filter seq-scans and hits the database statement timeout. --sample N enumerates by
 * uuid slice instead, so a shape breakdown can be produced before the index exists.
 *
 * Usage:
 *   npx tsx scripts/reparse-salaries.ts --sample 27          # sampled dry run, no writes
 *   npx tsx scripts/reparse-salaries.ts                      # full dry run (needs the index)
 *   npx tsx scripts/reparse-salaries.ts --apply --confirm-apply 1234
 */
import * as fs from 'fs';
import * as dotenv from 'dotenv';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { createClient } from '@supabase/supabase-js';
import { parseSalary } from '../src/lib/salary/parser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config();
const envLocalPath = path.resolve(__dirname, '../.env.local');
if (fs.existsSync(envLocalPath)) dotenv.config({ path: envLocalPath, override: true });

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || '';
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
if (!supabaseUrl || !serviceKey) throw new Error('missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
const sb = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false } });

const CURRENCY_AMOUNT = /[$€£₹]\s?\d|\b\d[\d,.]*\s?(?:k|m)\b|\b(?:USD|EUR|GBP|INR|CAD|AUD|SGD)\s?\d/i;

type Row = { id: string; source: string | null; salary_text: string | null; is_active: boolean | null };

export type Shape =
  | 'decorated_range'   // trailing "Offers Equity" / "Offers Commission" / bullet notes
  | 'ote_labelled'      // OTE / on-target earnings wording
  | 'single_figure'     // one amount, no range
  | 'plain_range'       // a plain currency range
  | 'other';

export function classifyShape(text: string): Shape {
  const t = text || '';
  if (/\bote\b|on[-\s]target\s+earnings/i.test(t)) return 'ote_labelled';
  if (/offers\s+(?:equity|commission)|•|·/i.test(t)) return 'decorated_range';
  const amounts = t.match(/[$€£₹]?\s?\d[\d,.]*\s?[kKmM]?/g) || [];
  if (amounts.length === 1) return 'single_figure';
  if (amounts.length >= 2) return 'plain_range';
  return 'other';
}

async function enumerateSampled(slices: number): Promise<Row[]> {
  const rows: Row[] = [];
  for (let i = 0; i < slices; i++) {
    const lo = Math.floor(Math.random() * (2 ** 123));
    const loUuid = uuidFromInt(lo << 5);
    const hiUuid = uuidFromInt(Math.min((lo << 5) + 2 ** 123, 2 ** 128 - 1));
    const { data, error } = await sb
      .from('jobs')
      .select('id, source, salary_min, salary_text, is_active')
      .gte('id', loUuid)
      .lt('id', hiUuid)
      .limit(500);
    if (error) {
      console.log(`  slice ${i}: ${error.message}`);
      continue;
    }
    rows.push(...((data || []) as any));
  }
  return rows;
}

function uuidFromInt(n: number): string {
  const hex = n.toString(16).padStart(32, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

async function enumerateFull(): Promise<Row[]> {
  const rows: Row[] = [];
  const pageSize = 1000;
  let lastId: string | null = null;
  for (;;) {
    let q = sb
      .from('jobs')
      .select('id, source, salary_min, salary_text, is_active')
      .is('salary_min', null)
      .not('salary_text', 'is', null)
      .eq('is_active', true)
      .order('id', { ascending: true })
      .limit(pageSize);
    if (lastId) q = q.gt('id', lastId);
    const { data, error } = await q;
    if (error) {
      throw new Error(
        `enumerating the population failed: ${error.message}. If this is a statement timeout, the partial index ` +
          `jobs_salary_text_reparse_idx is not in place yet; run with --sample N to work from a slice instead.`
      );
    }
    if (!data || data.length === 0) break;
    rows.push(...(data as any));
    lastId = (data as any)[data.length - 1].id;
    if (data.length < pageSize) break;
    if (rows.length % 10000 === 0) console.log(`  enumerated ${rows.length}`);
  }
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  const sampleIdx = args.indexOf('--sample');
  const sampleSlices = sampleIdx !== -1 ? parseInt(args[sampleIdx + 1] || '20', 10) : null;
  const apply = args.includes('--apply');
  const confirmIdx = args.indexOf('--confirm-apply');
  const confirmCount = confirmIdx !== -1 ? parseInt(args[confirmIdx + 1] || '-1', 10) : null;

  console.log('='.repeat(80));
  console.log(`   SALARY TEXT REPARSE [${apply ? 'APPLY' : 'DRY RUN'}]`);
  console.log('='.repeat(80));
  if (sampleSlices) {
    console.log('');
    console.log('*** SAMPLED RUN - THIS IS A SLICE OF THE CORPUS, NOT THE POPULATION. ***');
    console.log('*** These counts must never be used to approve a write. The full dry run   ***');
    console.log('*** (no --sample) needs the partial index jobs_salary_text_reparse_idx.    ***');
    console.log('');
  }

  const scanned = sampleSlices ? await enumerateSampled(sampleSlices) : await enumerateFull();
  const population = scanned.filter((r: any) => r.is_active === true && r.salary_min == null && r.salary_text && CURRENCY_AMOUNT.test(r.salary_text));
  console.log(`${sampleSlices ? 'SAMPLED' : 'enumerated'} rows scanned: ${scanned.length}`);
  console.log(
    sampleSlices
      ? `population IN THIS SLICE ONLY (not the corpus): ${population.length}`
      : `population (active, salary_min null, salary_text with a currency amount): ${population.length}`
  );

  const bySource: Record<string, number> = {};
  const byShape: Record<string, number> = {};
  const recoveredByShape: Record<string, number> = {};
  const samples: Record<string, string[]> = {};
  const recoverable: Array<{ id: string; source: string | null; before: string; parsed: any }> = [];

  for (const row of population) {
    const src = row.source || 'unknown';
    bySource[src] = (bySource[src] || 0) + 1;
    const shape = classifyShape(row.salary_text || '');
    byShape[shape] = (byShape[shape] || 0) + 1;
    const parsed = parseSalary(row.salary_text || '', { isExplicitSalaryField: true });
    if (parsed && parsed.salary_min != null) {
      recoveredByShape[shape] = (recoveredByShape[shape] || 0) + 1;
      recoverable.push({ id: row.id, source: row.source, before: row.salary_text || '', parsed });
    } else if ((samples[shape] ||= []).length < 5) {
      samples[shape].push(row.salary_text || '');
    }
  }

  console.log('\nby source:');
  for (const [k, v] of Object.entries(bySource).sort((a, b) => b[1] - a[1])) console.log(`  ${k.padEnd(16)} ${v}`);
  console.log('\nby shape (recovered / total):');
  for (const [k, v] of Object.entries(byShape).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(16)} ${String(recoveredByShape[k] || 0).padStart(6)} / ${String(v).padEnd(6)}`);
  }
  console.log('\nunparsed examples:');
  for (const [k, v] of Object.entries(samples)) for (const s of v) console.log(`  [${k}] ${JSON.stringify(s.slice(0, 120))}`);

  const stated = recoverable.filter((r) => r.parsed.salary_period_stated === true).length;
  console.log(`\n${sampleSlices ? 'would fill IN THIS SLICE' : 'would fill'}: ${recoverable.length} of ${population.length}`);
  console.log(`salary_period_inferred after the write: false for ${stated} (the text states the period), true for ${recoverable.length - stated} (it does not)`);
  console.log('Every filled row moves salary_period_inferred from null to false or true, because it has no value today (the row has no numbers).');
  if (sampleSlices) {
    console.log('');
    console.log('*** SAMPLED RUN: every number above is a slice. Not an approval basis. ***');
  }

  if (!apply) {
    console.log('\nDry run. Nothing written. To write: --apply --confirm-apply <the would-fill count above>.');
    return;
  }
  if (confirmCount !== recoverable.length) {
    console.log(`\nRefusing to write: --confirm-apply ${confirmCount} does not match this run's ${recoverable.length}.`);
    process.exit(1);
  }
  if (sampleSlices) {
    console.log('\nRefusing to write from a sampled run. Run without --sample first.');
    process.exit(1);
  }

  const snapshotPath = `/tmp/salary-reparse-snapshot-${new Date().toISOString().slice(0, 10)}.csv`;
  const csv = ['id,source,old_text,old_min,old_max,new_min,new_max,new_currency,new_period,new_text'];
  for (const r of recoverable) {
    const q = (v: any) => (v == null ? '' : `"${String(v).replace(/"/g, '""')}"`);
    csv.push([r.id, r.source, q(r.before), '', '', q(r.parsed.salary_min), q(r.parsed.salary_max), q(r.parsed.currency), q(r.parsed.salary_period), q(r.parsed.salary_text)].join(','));
  }
  fs.writeFileSync(snapshotPath, csv.join('\n'));
  console.log(`snapshot written: ${snapshotPath}`);

  let applied = 0;
  for (const r of recoverable) {
    const { data, error } = await sb
      .from('jobs')
      .update({
        salary_min: r.parsed.salary_min,
        salary_max: r.parsed.salary_max,
        salary_text: r.parsed.salary_text,
        currency: r.parsed.currency || 'USD',
        salary_period: r.parsed.salary_period,
        salary_source: 'reparse',
        salary_updated_at: new Date().toISOString(),
      })
      .eq('id', r.id)
      .is('salary_min', null)
      .select('id');
    if (error) { console.log(`  ${r.id}: ${error.message}`); continue; }
    if (data && data.length) applied++;
  }
  console.log(`applied: ${applied} of ${recoverable.length}`);
}

main().then(() => process.exit(0)).catch((e) => { console.error('FATAL', e.message || e); process.exit(1); });
