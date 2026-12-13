import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { cleanText, stripHtml, cleanAndTruncateDescription, detectRemote, detectJobType, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';

// Manatal career pages (https://www.careers-page.com/{slug}) are backed by Manatal's documented open API:
//   GET https://api.manatal.com/open/v3/career-page/{slug}/jobs/?page_size=100&page=N  ->  { count, next, results: [...] }
// target = "{slug}". No auth. api.manatal.com serves no robots.txt (404, so no rules) and is read from its own host.
// At most MANATAL_MAX_PAGES pages (100 jobs each) per board; the API's own `count` is reported so a capped board is not called complete.
// Boards do exceed 500 jobs (measured 2026-12-10: 22 of 401 boards held 21,538 jobs behind the old 5-page cap; the largest, Lifelancer,
// reports 5,112). The cap is 60 pages, which covers every board measured, and any board still cut short reports `truncated` from the
// API's own count rather than being called complete.
// The pagination URL is built here, the `next` link is never followed (it points to another host).
export const MANATAL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const MANATAL_MAX_PAGES = 60;

export interface ManatalJob {
  hash?: string;
  position_name?: string;
  description?: string;
  country?: string;
  state?: string;
  city?: string;
  address?: string;
  location_display?: string;
  is_remote?: boolean | string;
  contract_details?: string;
}
interface ManatalPage { count?: number; results?: ManatalJob[] }

export class ManatalAdapter implements SourceAdapter {
  readonly type = 'manatal';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    if (!MANATAL_SLUG_RE.test(slug)) throw new Error('manatal: target must be the career page slug');
    const all: ManatalJob[] = [];
    const pages: { index: number; status: 'ok'; httpStatus: number | null; jobsReturned: number }[] = [];
    let total: number | null = null;
    for (let page = 1; page <= MANATAL_MAX_PAGES; page++) {
      const data = await politeFetchJson<ManatalPage>(`https://api.manatal.com/open/v3/career-page/${slug}/jobs/?page_size=100&page=${page}`);
      if (!data || !Array.isArray(data.results)) throw new Error('manatal: unexpected response shape');
      if (typeof data.count === 'number' && Number.isInteger(data.count) && data.count >= 0) total = data.count;
      pages.push({ index: page - 1, status: 'ok', httpStatus: null, jobsReturned: data.results.length });
      all.push(...data.results.filter((j) => j && j.hash && j.position_name));
      if (data.results.length < 100 || (total !== null && all.length >= total)) break;
    }
    if (ctx) {
      ctx.report = { pages, reportedTotal: total !== null && total > 0 ? total : null };
      // The provider said there are more jobs than the page cap allowed us to read. Say it out loud; never infer completeness.
      if (total !== null && all.length < total) {
        ctx.report.truncated = { fetched: all.length, reportedTotal: total };
      } else if (total === null && pages.length >= MANATAL_MAX_PAGES) {
        // No usable count and every page came back full: the board may go on past the cap. An unknown total is not
        // a complete board, so this fails toward incomplete and the board's unseen jobs are never expired.
        ctx.report.truncated = { fetched: all.length, reportedTotal: null };
      }
    }
    if (all.length === 0) return [];

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    return all.map((j) => {
      const title = cleanText(j.position_name || '');
      const location = cleanText(j.location_display || [j.city, j.state, j.country].filter(Boolean).join(', ') || j.address || 'Unspecified');
      const remote = j.is_remote === true || String(j.is_remote).toLowerCase() === 'true' || detectRemote(title, location);
      const url = `https://www.careers-page.com/${slug}/job/${j.hash}`;
      return {
        source: 'manatal',
        source_type: 'ats',
        source_job_id: `${slug}-${j.hash}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: detectJobType(title, j.contract_details || ''),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(stripHtml(j.description || ''), 4000),
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, []),
        posted_at: null as any,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
