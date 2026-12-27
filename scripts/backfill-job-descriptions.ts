import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { descriptionCharsField } from '../src/lib/jobs/descriptionRead';
import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import { extractSkillsFromJob } from '../src/lib/matcher/scoring';
import { planDuplicateExpiry, type DedupeRow } from '../src/lib/jobs/highVolumeEnrichment';
import { cleanAndTruncateDescription, DESCRIPTION_STORE_CHARS, dedupeSlug } from './utils/sanitizer';
import { politeFetchJson } from './utils/polite-fetch';
import { isStubDescription } from './adapters/descriptionFetch';
import { SourceConfig } from './types';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envLocalPath = path.resolve(__dirname, '../.env.local');
if (fs.existsSync(envLocalPath)) {
  dotenv.config({ path: envLocalPath, override: true });
}

const args = process.argv.slice(2);
const isDryRun = args.includes('--dry') || args.includes('-d');
const limitIdx = args.findIndex((a) => a === '--limit' || a === '-l');
const MAX_LIMIT = limitIdx !== -1 && args[limitIdx + 1] ? parseInt(args[limitIdx + 1], 10) : null;
const sourceIdx = args.findIndex((a) => a === '--sources');
const SOURCES_PATH = sourceIdx !== -1 && args[sourceIdx + 1] ? args[sourceIdx + 1] : null;
const BATCH_SIZE = 100;
// Duplicate expiry is dry-run unless explicitly enabled, capped per run, and refuses >1% of active jobs.
const EXPIRE_DUPLICATES = args.includes('--expire-duplicates') && !isDryRun;
const ALLOW_OVER_1PCT = args.includes('--allow-over-1pct');
const HARD_MAX_EXPIRE = 1000;
const maxExpireIdx = args.indexOf('--max-expire');
const MAX_EXPIRE = Math.min(
  HARD_MAX_EXPIRE,
  maxExpireIdx !== -1 ? Math.max(0, parseInt(args[maxExpireIdx + 1], 10) || 0) : 100
);

function getSupabaseClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error('❌ Supabase credentials missing in environment.');
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

/**
 * The server-side predicate for "this row still needs a description".
 *
 * Kept as one exported constant so the drain and its test filter identically. The length floor
 * itself is applied in JS by `isStubDescription` from adapters/descriptionFetch, because PostgREST
 * cannot express `char_length(description) < 400`; that one definition is the shared 400-character
 * floor rather than this file's old 150-character copy.
 */
export const STUB_DESCRIPTION_FILTER =
  'description.is.null,description.ilike.%Apply directly via employer careers portal%';

/**
 * Stage 1: Duplicate expiry on existing active rows.
 * Groups by the Unicode-safe dedupeKey (rows with an empty/too-short key are never deduped).
 * Dry-run unless --expire-duplicates; capped at --max-expire; refuses >1% of active jobs
 * unless --allow-over-1pct. Always prints what it would expire.
 */
async function deduplicateExistingJobs(supabase: SupabaseClient): Promise<number> {
  console.log('\n--- STAGE 1: Duplicate Expiry ---');

  const rows: DedupeRow[] = [];
  let offset = 0;
  const pageSize = 1000;
  while (true) {
    const { data: batch, error } = await supabase
      .from('jobs')
      .select('id, company, title, country, location, last_seen_at, description, source, source_job_id, apply_url')
      .eq('is_active', true)
      .range(offset, offset + pageSize - 1);

    if (error) {
      // A partial read could misjudge the 1% guard; never expire on incomplete data.
      console.error(`Failed reading jobs batch at offset ${offset}: ${error.message}. Skipping duplicate expiry.`);
      return 0;
    }
    if (!batch || batch.length === 0) break;
    for (const j of batch) {
      rows.push({ ...j, descLen: j.description ? j.description.length : 0 });
    }
    offset += batch.length;
    if (batch.length < pageSize) break;
  }

  const plan = planDuplicateExpiry(rows, { maxExpire: MAX_EXPIRE, allowOverOnePercent: ALLOW_OVER_1PCT });
  const byId = new Map(rows.map((r) => [r.id, r]));
  console.log(
    `Active rows: ${rows.length} | duplicates found: ${plan.candidates.length} | ` +
      `never deduped (empty/short key): ${plan.ineligible} | distinct requisitions kept: ${plan.distinctRequisitions} | 1% limit: ${plan.onePercent} | cap: ${MAX_EXPIRE}`
  );

  if (plan.blocked) {
    console.warn(
      `🛑 Refusing: ${plan.candidates.length} duplicates exceed 1% of active jobs (${plan.onePercent}). ` +
        `Review the data, then re-run with --allow-over-1pct to override.`
    );
  }

  const listed = plan.blocked ? plan.candidates.slice(0, MAX_EXPIRE) : plan.toExpire;
  for (const c of listed) {
    const r = byId.get(c.id);
    console.log(`   would expire ${c.id} (keeps ${c.keptId}) | ${r?.company ?? ''} | ${r?.title ?? ''} | ${r?.location ?? ''}`);
  }
  if (plan.candidates.length > listed.length) {
    console.log(`   ... ${plan.candidates.length - listed.length} more duplicates not in this run (cap ${MAX_EXPIRE}).`);
  }

  if (plan.toExpire.length === 0) return 0;
  if (!EXPIRE_DUPLICATES) {
    console.log(`[DRY RUN] Would expire ${plan.toExpire.length} rows. Pass --expire-duplicates to apply.`);
    return 0;
  }

  let expired = 0;
  const ids = plan.toExpire.map((c) => c.id);
  for (let i = 0; i < ids.length; i += BATCH_SIZE) {
    const chunk = ids.slice(i, i + BATCH_SIZE);
    const { error } = await supabase
      .from('jobs')
      .update({ is_active: false, status: 'expired', expires_at: new Date().toISOString() })
      .in('id', chunk)
      .eq('is_active', true);
    if (error) {
      console.error(`Error expiring duplicates chunk: ${error.message}`);
    } else {
      expired += chunk.length;
    }
  }
  console.log(`✅ Expired ${expired} duplicate jobs.`);
  return expired;
}

/**
 * Stage 2: Backfill from job_descriptions table
 * Thousands of jobs already have full description text in job_descriptions table,
 * but were not copied to jobs.description due to historical offloading.
 */
export async function backfillFromJobDescriptionsTable(
  supabase: SupabaseClient,
  opts: { maxLimit?: number | null; dryRun?: boolean } = {}
): Promise<number> {
  console.log('\n--- STAGE 2: Backfill from job_descriptions table ---');
  const limit = opts.maxLimit === undefined ? MAX_LIMIT : opts.maxLimit;
  const dryRun = opts.dryRun === undefined ? isDryRun : opts.dryRun;
  let backfilledCount = 0;

  // Keyset on id, not offset. The filter this drain reads is the same predicate the drain removes
  // rows from, so a growing offset over a shrinking result set silently skipped about half of every
  // backlog it touched: batch 1 filled rows 0-99, those rows left the filter, and offset 100 then
  // returned what had been rows 200-299. Keyset advances by the last id it saw, which no write can
  // move, and ORDER BY id makes the page order stable even where ids are not contiguous.
  let lastId: string | null = null;

  while (true) {
    if (limit && backfilledCount >= limit) break;

    let query = supabase
      .from('jobs')
      .select('id, title, company, category, description')
      .or(STUB_DESCRIPTION_FILTER)
      .order('id', { ascending: true })
      .limit(BATCH_SIZE);
    if (lastId !== null) query = query.gt('id', lastId);

    const { data: stubJobs, error } = await query;

    if (error) {
      console.error('Error fetching stub jobs:', error.message);
      break;
    }
    if (!stubJobs || stubJobs.length === 0) break;
    lastId = stubJobs[stubJobs.length - 1].id as string;

    const jobIds = stubJobs.map((j) => j.id);
    const { data: descRows } = await supabase
      .from('job_descriptions')
      .select('job_id, description_text')
      .in('job_id', jobIds);

    const descMap = new Map((descRows || []).map((d) => [d.job_id, d.description_text]));
    let batchUpdates = 0;

    for (const job of stubJobs) {
      const fullText = descMap.get(job.id);
      if (fullText && !isStubDescription(fullText)) {
        const cleanedDesc = cleanAndTruncateDescription(fullText, DESCRIPTION_STORE_CHARS) || fullText.slice(0, DESCRIPTION_STORE_CHARS);
        const skills = extractSkillsFromJob({
          title: job.title,
          description: cleanedDesc,
          category: job.category,
        });

        if (!dryRun) {
          const { error: updErr } = await supabase
            .from('jobs')
            .update({
              description: cleanedDesc,
              skills: skills,
            })
            .eq('id', job.id);

          if (!updErr) {
            backfilledCount++;
            batchUpdates++;
          }
        } else {
          backfilledCount++;
          batchUpdates++;
        }
      }
    }

    console.log(`Processed batch after ${lastId}: ${batchUpdates} jobs backfilled from job_descriptions.`);
    if (stubJobs.length < BATCH_SIZE) break;
  }

  console.log(`✅ Stage 2 complete: ${backfilledCount} jobs backfilled from job_descriptions table.`);
  return backfilledCount;
}

/**
 * Stage 3: Backfill from Live ATS APIs for Verified Seed Companies
 */
async function backfillFromAtsApis(supabase: SupabaseClient): Promise<number> {
  console.log('\n--- STAGE 3: Backfill from Live ATS Source APIs ---');
  let atsBackfilledCount = 0;

  // Load seed companies
  // The sources this stage may fetch from. Defaults to the seed list: widening it to the scheduled
  // config is a deliberate step (--sources scripts/config/companies-scheduled.json), not something a
  // script that has never run on a schedule should do on its first scheduled run.
  const seedConfigPath = SOURCES_PATH
    ? path.resolve(process.cwd(), SOURCES_PATH)
    : path.resolve(__dirname, 'config/companies-seed.json');
  console.log(`   [ATS Backfill] Sources: ${seedConfigPath}`);
  if (!fs.existsSync(seedConfigPath)) {
    console.warn('companies-seed.json not found, skipping Stage 3.');
    return 0;
  }

  const seedSources: SourceConfig[] = JSON.parse(fs.readFileSync(seedConfigPath, 'utf-8')).filter(
    (s: SourceConfig) => s.enabled
  );

  for (const source of seedSources) {
    if (MAX_LIMIT && atsBackfilledCount >= MAX_LIMIT) break;

    try {
      let remoteJobsWithDesc: Array<{
        title: string;
        location: string;
        description: string;
        apply_url: string;
        source_job_id: string;
      }> = [];

      const slug = source.target.trim().toLowerCase();

      if (source.type === 'greenhouse') {
        const url = `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`;
        const data = await politeFetchJson<any>(url);
        if (Array.isArray(data?.jobs)) {
          remoteJobsWithDesc = data.jobs.map((j: any) => ({
            title: j.title,
            location: j.location?.name || '',
            description: cleanAndTruncateDescription(j.content, DESCRIPTION_STORE_CHARS) || '',
            apply_url: j.absolute_url,
            source_job_id: `${slug}-${j.id}`,
          }));
        }
      } else if (source.type === 'ashby') {
        const url = `https://api.ashbyhq.com/posting-api/job-board/${slug}`;
        const data = await politeFetchJson<any>(url);
        if (Array.isArray(data?.jobs)) {
          remoteJobsWithDesc = data.jobs.map((j: any) => ({
            title: j.title,
            location: j.location || '',
            description: cleanAndTruncateDescription(j.descriptionPlain || j.descriptionHtml, DESCRIPTION_STORE_CHARS) || '',
            apply_url: j.applyUrl || j.jobUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}`,
            source_job_id: `${slug}-${j.id}`,
          }));
        }
      } else if (source.type === 'lever') {
        const url = `https://api.lever.co/v0/postings/${slug}?mode=json`;
        const data = await politeFetchJson<any>(url);
        if (Array.isArray(data)) {
          remoteJobsWithDesc = data.map((j: any) => ({
            title: j.text,
            location: j.categories?.location || '',
            description: cleanAndTruncateDescription(j.descriptionPlain || j.description, DESCRIPTION_STORE_CHARS) || '',
            apply_url: j.applyUrl || j.hostedUrl,
            source_job_id: `${slug}-${j.id}`,
          }));
        }
      }

      if (remoteJobsWithDesc.length === 0) continue;

      const cleanCompName = source.name.replace(/\s*\((?:Greenhouse|Lever|Ashby|Workable)\)$/i, '').trim();

      // Query active jobs in DB for this company that have stub/null descriptions
      const { data: dbJobs } = await supabase
        .from('jobs')
        .select('id, title, location, category, apply_url, source_job_id, description')
        .ilike('company', cleanCompName)
        .or('description.is.null,description.ilike.%Apply directly via employer careers portal%');

      if (!dbJobs || dbJobs.length === 0) continue;

      // Match DB jobs against remote ATS jobs
      const urlMap = new Map(remoteJobsWithDesc.map((r) => [r.apply_url, r.description]));
      const idMap = new Map(remoteJobsWithDesc.map((r) => [r.source_job_id, r.description]));
      const roleMap = new Map(
        remoteJobsWithDesc.map((r) => [`${dedupeSlug(r.title)}::${dedupeSlug(r.location)}`, r.description])
      );

      let companyUpdated = 0;
      for (const dj of dbJobs) {
        const matchedDesc =
          urlMap.get(dj.apply_url) ||
          idMap.get(dj.source_job_id) ||
          roleMap.get(`${dedupeSlug(dj.title)}::${dedupeSlug(dj.location)}`);

        if (matchedDesc && !isStubDescription(matchedDesc)) {
          const skills = extractSkillsFromJob({
            title: dj.title,
            description: matchedDesc,
            category: dj.category,
          });

          if (!isDryRun) {
            await supabase
              .from('jobs')
              .update({
                description: matchedDesc,
                skills: skills,
              })
              .eq('id', dj.id);

            await supabase
              .from('job_descriptions')
              .upsert({
                job_id: dj.id,
                description_text: matchedDesc,
                ...descriptionCharsField(matchedDesc),
                updated_at: new Date().toISOString(),
              }, { onConflict: 'job_id' });
          }

          companyUpdated++;
          atsBackfilledCount++;
        }
      }

      if (companyUpdated > 0) {
        console.log(`   [${source.type.toUpperCase()}] ${source.name}: backfilled ${companyUpdated} job descriptions.`);
      }
    } catch (err: any) {
      // Polite handling: skip sources that block or error
      console.warn(`   ⚠️ [ATS Backfill] Skipping ${source.name}: ${err.message}`);
    }
  }

  console.log(`✅ Stage 3 complete: ${atsBackfilledCount} jobs backfilled from live ATS APIs.`);
  return atsBackfilledCount;
}

/**
 * Stage 4: Mark remaining blocked / dead source stubs clearly
 * Skip sources that block fetching; mark those rows clearly instead of leaving stubs.
 */
async function markRemainingStubsClearly(supabase: SupabaseClient): Promise<number> {
  console.log('\n--- STAGE 4: Clear Marking for Remaining Stubs ---');
  let markedCount = 0;

  const CLEAR_MARKER = '[Direct apply via employer portal] Full description available at official posting.';

  let lastId: string | null = null;
  while (true) {
    if (MAX_LIMIT && markedCount >= MAX_LIMIT) break;

    let query = supabase
      .from('jobs')
      .select('id, title, category, description')
      .or(STUB_DESCRIPTION_FILTER)
      .order('id', { ascending: true })
      .limit(BATCH_SIZE);
    if (lastId !== null) query = query.gt('id', lastId);

    const { data: stubs, error } = await query;

    if (error) {
      console.error('Error querying remaining stubs:', error.message);
      break;
    }
    if (!stubs || stubs.length === 0) break;
    lastId = stubs[stubs.length - 1].id as string;

    const toMarkIds: string[] = [];
    for (const j of stubs) {
      if (isStubDescription(j.description)) {
        toMarkIds.push(j.id);
      }
    }

    if (toMarkIds.length > 0) {
      if (!isDryRun) {
        for (const j of stubs) {
          const skills = extractSkillsFromJob({
            title: j.title,
            description: CLEAR_MARKER,
            category: j.category,
          });

          await supabase
            .from('jobs')
            .update({
              description: CLEAR_MARKER,
              skills: skills,
            })
            .eq('id', j.id);

          await supabase
            .from('job_descriptions')
            .upsert({
              job_id: j.id,
              description_text: CLEAR_MARKER,
              ...descriptionCharsField(CLEAR_MARKER),
              updated_at: new Date().toISOString(),
            }, { onConflict: 'job_id' });
        }
      }
      markedCount += toMarkIds.length;
    }

    if (stubs.length < BATCH_SIZE) break;
  }

  console.log(`✅ Stage 4 complete: ${markedCount} stub rows clearly marked.`);
  return markedCount;
}

async function main() {
  const startTime = Date.now();
  console.log('======================================================');
  console.log('🔄 CareerMonke Job Description Upgrade & Backfill Runner');
  console.log('======================================================');
  console.log(`Mode: ${isDryRun ? 'DRY RUN (No database writes)' : 'LIVE PRODUCTION'}`);
  if (MAX_LIMIT) console.log(`Limit: Processing up to ${MAX_LIMIT} rows per stage`);
  console.log(`Batch Size: ${BATCH_SIZE}\n`);

  const supabase = getSupabaseClient();

  const deduped = await deduplicateExistingJobs(supabase);
  const backfilledFromTable = await backfillFromJobDescriptionsTable(supabase);
  const backfilledFromAts = await backfillFromAtsApis(supabase);
  const markedStubs = await markRemainingStubsClearly(supabase);

  const durationSec = Math.round((Date.now() - startTime) / 1000);
  console.log('\n======================================================');
  console.log('📊 BACKFILL & DEDUPE SUMMARY REPORT');
  console.log('======================================================');
  console.log(`Duplicate Rows Deactivated:      ${deduped}`);
  console.log(`Backfilled from job_descriptions: ${backfilledFromTable}`);
  console.log(`Backfilled from Live ATS APIs:   ${backfilledFromAts}`);
  console.log(`Blocked Rows Clearly Marked:     ${markedStubs}`);
  console.log(`Duration:                         ${durationSec}s`);
  console.log('======================================================\n');
}

const isDirectRun = Boolean(process.argv[1]) && path.resolve(process.argv[1] as string) === path.resolve(__filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error('Fatal Backfill Failure:', err);
    process.exit(1);
  });
}
