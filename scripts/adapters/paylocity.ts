import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, stripHtml, cleanAndTruncateDescription, detectRemote, detectJobType, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate } from '../utils/sanitizer';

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

export class PaylocityAdapter implements SourceAdapter {
  readonly type = 'paylocity';
  /**
   * The embedded list carries a Description field that is an empty string on every row (checked on
   * spatial-front, 85 rows, 12 Dec 2026); the body is on /recruiting/jobs/Details/{JobId}, one request
   * each. Fetched here, bounded, and only for postings whose body we do not already store.
   */
  readonly preloadsKnownJobs = true;
  /** 50 at the polite 1 req/s is ~50s, inside the 60s default budget; the same constant smartrecruiters uses. */
  maxDetailFetchesPerBoard: number = 50;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const guid = source.target.trim().toLowerCase();
    if (!PAYLOCITY_GUID_RE.test(guid)) throw new Error('paylocity: target must be the tenant GUID');
    const html = await politeFetchText(`https://recruiting.paylocity.com/recruiting/jobs/All/${guid}`);
    const jobs = parsePaylocityJobs(html || '');
    if (jobs === null) throw new Error('paylocity: page data block not found');
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: jobs.length });

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();

    // Bounded detail pass: stored bodies first, then the cap, then the deadline (60% of the budget).
    const clock = ctx?.now ?? Date.now;
    const startedAt = clock();
    const budgetMs = Math.max(5_000, ctx?.timeoutMs ?? 60_000);
    const detailDeadline = startedAt + budgetMs * 0.6;
    const bodies = new Map<string, string>();
    let detailFetches = 0;
    let backlog = 0;
    for (const j of jobs) {
      const jobId = String(j.JobId);
      const stored = ctx?.knownJobs?.get(`${guid}-${jobId}`);
      if (stored && stored.description && stored.description.trim().length > 0) {
        bodies.set(jobId, stored.description);
        continue;
      }
      if (detailFetches >= this.maxDetailFetchesPerBoard || clock() >= detailDeadline) {
        backlog++;
        continue;
      }
      detailFetches++;
      try {
        const page = await politeFetchText(`https://recruiting.paylocity.com/recruiting/jobs/Details/${jobId}`);
        const body = cleanAndTruncateDescription(stripHtml(page || ''), 4000);
        if (body) bodies.set(jobId, body);
        else backlog++;
      } catch {
        backlog++;
      }
    }
    if (ctx?.report) ctx.report.detailBacklog = backlog;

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
        job_type: detectJobType(title, ''),
        seniority: detectSeniority(title),
        description: bodies.get(String(j.JobId)) || '',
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
