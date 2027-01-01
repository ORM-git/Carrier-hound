import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { detailBudget, detailPriority, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, orderDetailCandidates, reusableStoredBody } from './descriptionFetch';
import { DESCRIPTION_STORE_CHARS, cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';

// Paylocity career pages (https://recruiting.paylocity.com/recruiting/jobs/All/{guid}) embed the board as
// `window.pageData = {..., "Jobs": [...]}` in the server-rendered HTML. target = the tenant GUID. One GET per run. robots.txt is read from
// recruiting.paylocity.com itself (404, no rules). The list carries no description: left empty. Internal postings are skipped.
// A page without the data block throws (changed page = failed board, never "0 jobs").
export const PAYLOCITY_GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PaylocityJob {
  JobId?: number;
  JobTitle?: string;
  LocationName?: string;
  PublishedDate?: string;
  IsInternal?: boolean;
  IsRemote?: boolean;
  HiringDepartment?: string;
  JobLocation?: { City?: string; State?: string; Country?: string } | null;
}

export function parsePaylocityJobs(html: string): PaylocityJob[] | null {
  const marker = 'window.pageData = ';
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const start = at + marker.length;
  if (html[start] !== '{') return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        try {
          const data = JSON.parse(html.slice(start, i + 1));
          if (!Array.isArray(data.Jobs)) return null;
          return data.Jobs.filter((j: PaylocityJob) => j && j.JobId && j.JobTitle && !j.IsInternal);
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/**
 * The posting body is server-rendered into the detail page: a `Description` section header followed by
 * one div holding the HTML. Verified 13 Dec 2026 on JobId 4223041 (Freeman Boatworks): the list's own
 * `Description` field is an empty string, so the detail page is the only place the body exists.
 * Returns the raw HTML slice; the caller cleans and truncates it. Null when the page has no section.
 */
export function parsePaylocityDetail(html: string): string | null {
  const marker = 'job-listing-header">Description</div>';
  const at = html.indexOf(marker);
  if (at < 0) return null;
  const from = at + marker.length;
  // The section ends at the next section header or at the bottom apply block.
  const ends = ['<div class="job-listing-header"', 'preview-bottom-apply-btn', 'job-listing-footer']
    .map((t) => html.indexOf(t, from))
    .filter((i) => i > 0);
  const end = ends.length > 0 ? Math.min(...ends) : Math.min(html.length, from + 120_000);
  const body = html.slice(from, end).trim();
  return body || null;
}

export class PaylocityAdapter implements SourceAdapter {
  readonly type = 'paylocity';
  /** Detail fetches are one request per posting, so reuse whatever the pipeline already stored. */
  readonly preloadsKnownJobs = true;
  /** Bounded per board; recruiting.paylocity.com is paced at 2s, so the deadline usually binds first. */
  maxDetailFetchesPerBoard = 50;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const startedAt = (ctx?.now ?? Date.now)();
    const guid = source.target.trim().toLowerCase();
    if (!PAYLOCITY_GUID_RE.test(guid)) throw new Error('paylocity: target must be the tenant GUID');
    const html = await politeFetchText(`https://recruiting.paylocity.com/recruiting/jobs/All/${guid}`);
    const jobs = parsePaylocityJobs(html || '');
    if (jobs === null) throw new Error('paylocity: page data block not found');
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: jobs.length });

    // One GET per posting for the body. Only postings the pipeline has never seen are fetched here;
    // a stored row without a body is backlog for the backfill, never retried inside the hourly shard.
    const budget = detailBudget(ctx, startedAt);
    const stats = emptyDetailStats();
    const descriptionById = new Map<number, string>();
    const descriptionFullById = new Map<number, string>();
    // New first, then rows we hold without a usable body, then refreshes (23 Dec 2026).
    const ordered = orderDetailCandidates(jobs, (j) => detailPriority(ctx?.knownJobs?.get(`${guid}-${Number(j.JobId)}`)));
    for (const j of ordered) {
      const jobId = Number(j.JobId);
      if (!jobId) continue;
      const known = ctx?.knownJobs?.get(`${guid}-${jobId}`);
      // A usable stored body is the only thing reuse can serve. A stub falls through to the budget check:
      // it used to be counted as backlog and skipped, which is why nothing ever reached those rows.
      if (reusableStoredBody(known)) {
        stats.reused++;
        continue;
      }
      if (known) stats.backlog++;
      if (stats.fetched >= this.maxDetailFetchesPerBoard || budget.now() >= budget.deadline) {
        stats.deferred++;
        continue;
      }
      stats.fetched++;
      try {
        const page = await politeFetchText(`https://recruiting.paylocity.com/recruiting/jobs/Details/${jobId}`);
        const desc = cleanAndTruncateDescription(parsePaylocityDetail(page || ''), DESCRIPTION_STORE_CHARS);
        const descFull = cleanDescriptionForExtraction(parsePaylocityDetail(page || ''));
        if (desc) descriptionById.set(jobId, desc);
        noteDescriptionResult(ctx, `${guid}-${jobId}`, { text: desc });
        if (descFull) descriptionFullById.set(jobId, descFull);
      } catch {
        // A failed detail leaves the row without a body; the backfill picks it up. Never fails the board.
        noteDescriptionResult(ctx, `${guid}-${jobId}`, 'failed');
      }
    }
    // The ids whose body cost a request of its own, so the pipeline can count the ones that never landed.
    // descriptionById is keyed by Paylocity's numeric JobId; the row is written under `${guid}-${JobId}`, so the
    // report says the id the pipeline will look for rather than the adapter's internal key.
    if (ctx?.report) ctx.report.detailFetchedIds = Array.from(descriptionById.keys()).map((jobId) => `${guid}-${jobId}`);
    logDetailPass(source.name, stats);

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    return jobs.map((j) => {
      const title = cleanText(j.JobTitle || '');
      const l = j.JobLocation || {};
      const location = cleanText(j.LocationName || [l.City, l.State, l.Country].filter(Boolean).join(', ') || 'Unspecified');
      const remote = !!j.IsRemote || detectRemote(title, location);
      const url = `https://recruiting.paylocity.com/recruiting/jobs/Details/${j.JobId}`;
      return {
        source: 'paylocity',
        source_type: 'ats',
        source_job_id: `${guid}-${j.JobId}`,
        title,
        company: companyName,
        company_slug: guid,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, undefined),
        seniority: detectSeniority(title),
        description: descriptionById.get(Number(j.JobId)) || '',
        descriptionFull: descriptionFullById.get(Number(j.JobId)) ?? null,
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, [j.HiringDepartment || '']),
        posted_at: normalizeDate(j.PublishedDate) as any,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
