/**
 * scripts/backfill-oracle-descriptions.ts
 *
 * Oracle's requisition list carries only ShortDescriptionStr - a ~129-character teaser, not a body.
 * The full posting is one request per requisition:
 *   GET https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/{Id}?onlyData=true
 *   -> ExternalDescriptionStr (+ ExternalQualificationsStr, ExternalResponsibilitiesStr)
 * Verified live 13 Dec 2026 on jpmc.fa.oraclecloud.com (3,401-char body plus qualifications and
 * responsibilities on the requisition sampled).
 *
 * This is deliberately NOT part of the hourly ingest: one board (JPMC, 6,152 requisitions) would go from
 * a few seconds to ~1.7 hours of detail requests, and oraclecloud.com is one registrable domain for
 * every tenant, so the 1 req/s politeness floor is global across all of them - the work is inherently
 * serial and cannot interleave with a run that already truncates at 100 minutes.
 *
 * Rules this follows:
 *   - TWO PASSES, AND PASS TWO IS OPT-IN. `--pass=empty` (the default) selects only rows with no body at
 *     all. `--pass=stubs` additionally selects rows whose stored text is shorter than the shared
 *     DESCRIPTION_STUB_FLOOR (400 chars) - Oracle's ~129-char ShortDescriptionStr teasers, 43,780 active
 *     rows. Pass two was a named decision, not an inference:
 *
 *       The upgrade is a compare-and-set, not an overwrite. The UPDATE matches on the exact stored text
 *       that was read and classified as a stub, so if anything filled that row in between (another lane,
 *       the hourly ingest), the statement matches nothing and nothing is replaced. A length filter would
 *       need a server-side function PostgREST cannot express; the stored text is a stricter guard anyway.
 *       The new body is only written when it is longer than the text it replaces, so a teaser is never
 *       swapped for something shorter, and the 400-char floor is the same definition of "not a usable
 *       description" the adapters already use (scripts/adapters/descriptionFetch.ts) rather than a new
 *       number invented here.
 *
 *     In both passes an insert uses ON CONFLICT DO NOTHING and the empty-row UPDATE is guarded on the
 *     stored text being null or empty, so an existing body is never replaced.
 *   - BOUNDED BY REQUESTS, not just by time. --max-requests stops the run mid-board and exits cleanly;
 *     the next run resumes where this one stopped, because a filled row no longer matches the query.
 *   - LOUD ON BLOCK. The first 429/403/503 stops the whole run with a non-zero exit.
 *   - DRY RUN FIRST. --dry prints, per source, how many rows would be fetched and the estimated wall
 *     time at the politeness floor, and requests nothing.
 *
 * Usage:
 *   npx tsx scripts/backfill-oracle-descriptions.ts --dry
 *   npx tsx scripts/backfill-oracle-descriptions.ts --max-requests=3600 --max-minutes=90
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL) and SUPABASE_SERVICE_ROLE_KEY.
 */
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { politeFetchJson } from './utils/polite-fetch';
import { cleanAndTruncateDescription, DESCRIPTION_STORE_CHARS } from './utils/sanitizer';
import { DESCRIPTION_STUB_FLOOR } from './adapters/descriptionFetch';
import { SourceConfig } from './types';
import { descriptionCharsField } from '../src/lib/jobs/descriptionRead';
import { rowSkillsForIngest } from '../src/lib/ingest/rowSkills';
import { scoringInputsForLateBody } from '../src/lib/jobs/scoringInputs';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry');
const valueOf = (name: string): string | null => {
  const withEq = args.find((a) => a.startsWith(`--${name}=`));
  if (withEq) return withEq.slice(name.length + 3);
  const idx = args.indexOf(`--${name}`);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
};

/** One request per second per registrable domain is the floor the pipeline enforces. */
const REQUEST_INTERVAL_MS = 1000;
const MAX_REQUESTS = Number(valueOf('max-requests') || 3600);
const MAX_MINUTES = Number(valueOf('max-minutes') || 90);
const WRITE_BATCH = 100;
/** 'empty' = rows with no body at all; 'stubs' = also upgrade rows below DESCRIPTION_STUB_FLOOR. */
const PASS: 'empty' | 'stubs' = valueOf('pass') === 'stubs' ? 'stubs' : 'empty';

function hasNoBodyAtAll(text: string | null | undefined): boolean {
  return !text || text.trim().length === 0;
}

function client(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY');
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

interface OracleRow {
  id: string;
  source_job_id: string;
  /** The employer, so the employer-mention gate can fire when the body is read for skills (26 Dec 2026). */
  company: string | null;
  title: string;
  /** The row's category and its stored score inputs, carried so the late-body fill can ask its guard (row 506). */
  category: string | null;
  scoring_inputs: unknown;
  hasDescriptionRow: boolean;
  /** The stored text exactly as read, so a stub upgrade can match on it instead of overwriting. */
  stored: string | null;
}

interface OracleRequisitionDetail {
  Id?: string | number;
  ExternalDescriptionStr?: string | null;
  ExternalQualificationsStr?: string | null;
  ExternalResponsibilitiesStr?: string | null;
}

/** Oracle sources from the same config the ingest reads. */
function loadOracleSources(): Array<{ source: SourceConfig; host: string; site: string }> {
  const file = path.resolve(__dirname, 'config/companies-scheduled.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf-8')) as SourceConfig[];
  const out: Array<{ source: SourceConfig; host: string; site: string }> = [];
  for (const s of all) {
    if ((s.type as string) !== 'oracle' || s.enabled === false) continue;
    const [host, site] = String(s.target).split(':');
    if (!host || !site) continue;
    out.push({ source: s, host: host.trim().toLowerCase(), site: site.trim() });
  }
  return out;
}

/** True when the stored text is a teaser: present, but under the floor every adapter treats as unusable. */
function isStubText(text: string | null | undefined): boolean {
  const t = (text || '').trim();
  return t.length > 0 && t.length < DESCRIPTION_STUB_FLOOR;
}

/** Active rows for one board that this pass may write, ordered by requisition id for a stable walk. */
async function loadEmptyRows(supabase: SupabaseClient, sourceId: string): Promise<OracleRow[]> {
  const rows: OracleRow[] = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await supabase
      .from('jobs')
      .select('id, source_job_id, title, company, category, scoring_inputs')
      .eq('source_id', sourceId)
      .eq('is_active', true)
      .order('source_job_id', { ascending: true })
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`jobs read failed for ${sourceId}: ${error.message}`);
    const batch = (data || []) as Array<{
      id: string;
      source_job_id: string | null;
      title: string;
      company: string | null;
      category: string | null;
      scoring_inputs: unknown;
    }>;
    for (const r of batch)
      if (r.source_job_id)
        rows.push({
          id: r.id,
          source_job_id: r.source_job_id,
          title: r.title,
          hasDescriptionRow: false,
          stored: null,
          company: r.company,
          // Carried, not rebuilt: the late-body fill's guard reads this, and an undefined here makes the guard a
          // no-op that still looks like it ran (row 506).
          category: r.category,
          scoring_inputs: r.scoring_inputs,
        });
    if (batch.length < pageSize) break;
    from += pageSize;
  }
  const ids = rows.map((r) => r.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase
      .from('job_descriptions')
      .select('job_id, description_text')
      .in('job_id', ids.slice(i, i + 200));
    if (error) throw new Error(`job_descriptions read failed: ${error.message}`);
    const byId = new Map<string, string | null>();
    for (const d of (data || []) as Array<{ job_id: string; description_text: string | null }>) byId.set(d.job_id, d.description_text);
    for (const r of rows) {
      if (byId.has(r.id)) {
        r.hasDescriptionRow = true;
        const text = byId.get(r.id) ?? null;
        r.stored = text;
        const writable = hasNoBodyAtAll(text) || (PASS === 'stubs' && isStubText(text));
        if (!writable) r.source_job_id = '';
      }
    }
  }
  return rows.filter((r) => r.source_job_id !== '');
}

/** The requisition id is the tail of `<slug>-<Id>`; the detail endpoint wants the raw Id. */
function requisitionId(sourceJobId: string): string {
  const at = sourceJobId.lastIndexOf('-');
  return at === -1 ? sourceJobId : sourceJobId.slice(at + 1);
}

async function writeOne(supabase: SupabaseClient, row: OracleRow, description: string): Promise<boolean> {
  const now = new Date().toISOString();
  if (!row.hasDescriptionRow) {
    // ON CONFLICT DO NOTHING: an existing body can never be replaced.
    const { error } = await supabase
      .from('job_descriptions')
      .upsert([{ job_id: row.id, description_text: description, ...descriptionCharsField(description), updated_at: now }], { onConflict: 'job_id', ignoreDuplicates: true });
    if (error) {
      console.error(`   insert failed for ${row.id}: ${error.message}`);
      return false;
    }
  } else if (row.stored && isStubText(row.stored)) {
    // Pass two: a compare-and-set on the exact text that was classified as a stub. Anything that filled
    // this row in between makes the match fail, so a real body can never be replaced by a teaser upgrade.
    if (description.length <= row.stored.trim().length) return false;
    const { error } = await supabase
      .from('job_descriptions')
      .update({ description_text: description, ...descriptionCharsField(description), updated_at: now })
      .eq('job_id', row.id)
      .eq('description_text', row.stored);
    if (error) {
      console.error(`   stub upgrade failed for ${row.id}: ${error.message}`);
      return false;
    }
  } else {
    const { error } = await supabase
      .from('job_descriptions')
      .update({ description_text: description, ...descriptionCharsField(description), updated_at: now })
      .eq('job_id', row.id)
      .or('description_text.is.null,description_text.eq.');
    if (error) {
      console.error(`   fill failed for ${row.id}: ${error.message}`);
      return false;
    }
  }
  const skills = rowSkillsForIngest({ title: row.title, description, company: row.company });
  // The score's inputs are derived from the body too, and this pass is the case the freeze rule was written for: the
  // row was written from a ~129-character teaser, so it either holds no value or one derived from that teaser, and the
  // scorer reads the stored value over the text. Same rule as the ingest's late-body fill, asked before any extraction
  // so the ordinary path pays nothing (row 506).
  const late = scoringInputsForLateBody(row.scoring_inputs, {
    title: row.title,
    description,
    skills,
    category: row.category ?? undefined,
  });
  const patch: { skills: string[]; scoring_inputs?: typeof late.scoring_inputs } = { skills };
  if (late.scoring_inputs) patch.scoring_inputs = late.scoring_inputs;
  const { error: skillErr } = await supabase.from('jobs').update(patch).eq('id', row.id);
  if (skillErr) console.error(`   skills/scoring_inputs update failed for ${row.id}: ${skillErr.message}`);
  return true;
}

async function main() {
  const supabase = client();
  const boards = loadOracleSources();
  console.log(
    `${boards.length} oracle boards in config; mode=${isDryRun ? 'dry' : 'apply'}, pass=${PASS}` +
      `${PASS === 'stubs' ? ` (upgrading stored text under ${DESCRIPTION_STUB_FLOOR} chars)` : ' (rows with no body at all)'}` +
      `, max ${MAX_REQUESTS} requests / ${MAX_MINUTES} minutes`
  );

  const startedAt = Date.now();
  let requests = 0;
  let written = 0;
  /** Requisitions whose detail answered and carried no body: empty at the source, not a failed request. */
  let emptyAtSource = 0;
  let blocked: string | null = null;
  const pending: Array<{ row: OracleRow; description: string }> = [];
  const perBoard: Array<{ board: string; empty: number; fetched: number; written: number; blank: number }> = [];

  for (const { source, host } of boards) {
    if (blocked || requests >= MAX_REQUESTS || (Date.now() - startedAt) / 60000 >= MAX_MINUTES) break;
    const sourceId = `oracle:${String(source.target).trim().toLowerCase()}`;
    let rows: OracleRow[];
    try {
      rows = await loadEmptyRows(supabase, sourceId);
    } catch (err) {
      console.error(`   ${source.id}: ${(err as Error).message}`);
      continue;
    }
    if (rows.length === 0) continue;
    const stat = { board: source.name, empty: rows.length, fetched: 0, written: 0, blank: 0 };
    perBoard.push(stat);
    if (isDryRun) {
      // Nothing is requested in a dry run: say what this board would cost and move on.
      const empty = rows.filter((r) => !r.stored || hasNoBodyAtAll(r.stored)).length;
      const teasers = rows.length - empty;
      console.log(
        `   ${source.name}: ${rows.length} rows (${empty} with no body` +
          `${PASS === 'stubs' ? `, ${teasers} teaser rows to upgrade` : ''}) -> ` +
          `~${((rows.length * REQUEST_INTERVAL_MS) / 3600000).toFixed(1)}h of requests at the floor`
      );
      continue;
    }

    for (const row of rows) {
      if (requests >= MAX_REQUESTS || (Date.now() - startedAt) / 60000 >= MAX_MINUTES) break;
      if (blocked) break;
      const id = requisitionId(row.source_job_id);
      requests++;
      stat.fetched++;
      try {
        const detail = await politeFetchJson<OracleRequisitionDetail>(
          `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/${encodeURIComponent(id)}?onlyData=true`,
          { retries: 0 }
        );
        const body = [detail?.ExternalDescriptionStr, detail?.ExternalQualificationsStr, detail?.ExternalResponsibilitiesStr]
          .filter((x): x is string => !!x && !!x.trim())
          .join('\n\n');
        const desc = cleanAndTruncateDescription(body, DESCRIPTION_STORE_CHARS);
        if (desc) pending.push({ row, description: desc });
        else {
          // The request succeeded and the source has no body for this requisition. Counted, not retried.
          emptyAtSource++;
          stat.blank++;
        }
      } catch (err) {
        const msg = String((err as Error)?.message || err);
        if (/\b(429|403|503)\b/.test(msg)) blocked = msg;
        else console.error(`   ${id}: ${msg.slice(0, 120)}`);
      }
      if (pending.length >= WRITE_BATCH && supabase) {
        for (const p of pending.splice(0)) if (await writeOne(supabase, p.row, p.description)) { written++; stat.written++; }
      }
    }
    if (supabase) {
      for (const p of pending.splice(0)) if (await writeOne(supabase, p.row, p.description)) { written++; stat.written++; }
    }
    console.log(
      `   ${source.name}: ${stat.empty} rows with no body, ${stat.fetched} fetched, ${stat.written} written, ` +
        `${stat.blank} came back with no body at the source`
    );
  }

  if (isDryRun) {
    const total = perBoard.reduce((n, b) => n + b.empty, 0);
    console.log(`\nDRY RUN (pass=${PASS}): ${total} rows across ${perBoard.length} boards would be fetched, one request each.`);
    console.log(`Estimated wall time at the 1 req/s oraclecloud.com floor: ~${(total * REQUEST_INTERVAL_MS / 3600000).toFixed(1)} hours.`);
    console.log(`Nothing was requested and nothing was written.`);
    console.log(`"No body at the source" cannot be counted without fetching; the apply run reports it.`);
    return;
  }

  console.log(
    `\nRequests this run: ${requests} (cap ${MAX_REQUESTS}); bodies written: ${written}; ` +
      `${emptyAtSource} requisitions came back with no body at the source.`
  );
  if (blocked) {
    console.error(`STOPPED on ${blocked}. Nothing further was requested; re-run to continue where this left off.`);
    process.exit(3);
  }
  if (requests > 0 && written === 0) {
    console.error('NOT OK: requests were made and no body was written. Re-run with --dry to inspect before spending more.');
    process.exit(4);
  }
}

main().catch((err) => {
  console.error('oracle backfill failed:', err);
  process.exit(1);
});
