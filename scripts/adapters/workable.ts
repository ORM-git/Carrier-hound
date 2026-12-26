import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import {
  DESCRIPTION_STORE_CHARS,
  cleanText,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
  normalizeDate,
} from '../utils/sanitizer';

interface WorkableJob {
  id?: string;
  title: string;
  shortcode: string;
  code?: string;
  city?: string;
  country?: string;
  countryCode?: string;
  state?: string;
  department?: string;
  publishedOn?: string;
  published?: string;
  /** The widget endpoint sends snake_case; the camelCase fields above cover fixtures and older payloads. */
  published_on?: string;
  created_at?: string;
  type?: string;
  telecommuting?: boolean;
  url?: string;
  applicationUrl?: string;
  description?: string;
}

interface WorkableResponse {
  jobs?: WorkableJob[];
}

export class WorkableAdapter implements SourceAdapter {
  readonly type = 'workable';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    // `details=true` is what puts the posting body in this same response. Without it the widget
    // endpoint returns the list row only (no description key at all), which is why every Workable
    // row in production had no body. Verified live 13 Dec 2026: 1000heads 16 jobs / 7,080 chars,
    // 12go 3,764, 1global 80 jobs / 8,373. No extra request, so no budget change.
    const url = `https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`;
    const data = await politeFetchJson<WorkableResponse>(url);

    if (!data || !Array.isArray(data.jobs)) {
      return [];
    }

    // Row 78, 26 Dec 2026: this endpoint returns the whole board in one unpaginated response, so the number of
    // postings it returned IS the board's total - the same rule careerspage uses for a single-page listing. Without
    // it the source reports no total at all, `complete` is false by construction, and a gap inside the board cannot
    // be read: measured on acclaro 26 Dec 2026, the widget returned 23 postings for 15 distinct jobs (three jobs
    // repeated across locations under one shortcode) and 18 rows were stored, with nothing in the evidence layer
    // able to say whether the five were a fetch gap or a write difference. Zero reports null, not zero: an empty
    // array is as likely a parse surprise as an empty board, and "unknown" is the honest report for it.
    if (ctx) {
      ctx.report = {
        pages: [{ index: 0, status: 'ok', httpStatus: null, jobsReturned: data.jobs.length }],
        reportedTotal: data.jobs.length > 0 ? data.jobs.length : null,
      };
    }

    const companyName = source.name.replace(/\s*\(Workable\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return data.jobs
      .filter((j) => j && j.title && (j.shortcode || j.code))
      .map((j): NormalizedJob => {
        const title = cleanText(j.title);
        const locParts = [j.city, j.state, j.country].filter(Boolean);
        const location = locParts.length > 0 ? cleanText(locParts.join(', ')) : 'Unspecified';
        const remote = Boolean(j.telecommuting) || detectRemote(title, location);
        const jobType = sourceEmploymentType(title, j.type);
        const description = cleanAndTruncateDescription(j.description, DESCRIPTION_STORE_CHARS);
        const descriptionFull = cleanDescriptionForExtraction(j.description);
        // created_at is the requisition's creation date and is what the freshness gate trusts: measured over 48
        // hours on 15 Dec 2026, published_on moved on 2 of 5,596 postings to the day of observation while
        // created_at stayed months old, so published_on is bumped by an edit or a republish and cannot order
        // the feed. The other fields stay as fallbacks for payloads that carry no created_at at all.
        const postedAt = normalizeDate(j.created_at || j.publishedOn || j.published || j.published_on);
        const category = source.category || detectCategory(title, [j.department || '']);
        const category_source = source.category ? 'source' : 'rules';
        const seniority = detectSeniority(title);
        const countryCode = j.countryCode ? j.countryCode.toUpperCase() : detectCountryCode(location);
        const remoteEligibility = detectRemoteEligibility(location, remote);
        const jobCode = j.shortcode || j.code;
        const applyUrl = j.applicationUrl || j.url || `https://apply.workable.com/${slug}/j/${jobCode}`;

        return {
          source: 'workable',
          source_type: 'ats',
          source_job_id: `${slug}-${jobCode}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          country_code: countryCode,
          remote,
          remote_scope: remote ? 'remote' : 'onsite',
          remote_eligibility: remoteEligibility,
          job_type: jobType,
          seniority,
          description,
        descriptionFull: descriptionFull,
          apply_url: applyUrl,
          source_url: applyUrl,
          salary_text: null,
          salary_min: null,
          salary_max: null,
          currency: 'USD',
          salary_period: 'yearly',
          category,
          category_source,
          posted_at: postedAt,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
      });
  }
}
