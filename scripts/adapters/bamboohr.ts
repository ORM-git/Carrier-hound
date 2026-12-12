import { SourceAdapter, FetchContext } from './types';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson, politeFetchText } from '../utils/polite-fetch';
import {
  normalizeDate,
  cleanText,
  stripHtml,
  cleanAndTruncateDescription,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
} from '../utils/sanitizer';

interface BambooHRJob {
  id?: string | number;
  jobOpeningId?: string | number;
  jobOpeningName?: string;
  title?: string;
  // Real /careers/list rows (verified from public write-ups, see scripts test section 13): `location` is the display pair
  // {city,state}; `atsLocation` is the structured record {country,state,province,city}. Usually one of the two is populated.
  location?: {
    city?: string | null;
    state?: string | null;
    country?: string | null;
  } | null;
  atsLocation?: {
    city?: string | null;
    state?: string | null;
    province?: string | null;
    country?: string | null;
  } | null;
  departmentLabel?: string | null;
  employmentStatusLabel?: string | null;
  locationType?: string;
  isRemote?: boolean;
  department?: string;
  createdDate?: string;
  description?: string;
}

interface BambooHRResponse {
  meta?: { totalCount?: number };
  result?: BambooHRJob[];
  jobs?: BambooHRJob[];
}

export class BambooHRAdapter implements SourceAdapter {
  readonly type = 'bamboohr';
  /**
   * The list carries no body: /careers/list returns jobOpeningName, location, department and dates, and
   * no description field at all (checked on upike, 198 rows, 12 Dec 2026). The body exists only on the
   * posting page, one request each, so it is fetched here - bounded, and only for postings whose body we
   * do not already store. A posting with a stored body is never refetched, so a re-run continues.
   */
  readonly preloadsKnownJobs = true;
  /** 50 at the polite 1 req/s is ~50s, inside the 60s default budget; the same constant smartrecruiters uses. */
  maxDetailFetchesPerBoard: number = 50;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://${slug}.bamboohr.com/careers/list`;
    const data = await politeFetchJson<BambooHRResponse | BambooHRJob[]>(url);

    if (!data) return [];

    const rawList: BambooHRJob[] = Array.isArray(data)
      ? data
      : Array.isArray(data.result)
      ? data.result
      : Array.isArray(data.jobs)
      ? data.jobs
      : [];

    if (ctx?.report) {
      const total = !Array.isArray(data) && typeof data.meta?.totalCount === 'number' ? data.meta.totalCount : null;
      ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rawList.length });
      ctx.report.reportedTotal = total; // provider-reported (meta.totalCount); null when absent
    }

    const companyName = source.name.replace(/\s*\(BambooHR\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    const kept = rawList.filter((j) => j && (j.jobOpeningName || j.title) && (j.id || j.jobOpeningId));

    // Bounded detail pass: stored bodies first, then the cap, then the deadline (60% of the budget, the
    // same split smartrecruiters uses). Whatever is left is reported as detailBacklog, not as a failure.
    const clock = ctx?.now ?? Date.now;
    const startedAt = clock();
    const budgetMs = Math.max(5_000, ctx?.timeoutMs ?? 60_000);
    const detailDeadline = startedAt + budgetMs * 0.6;
    const bodies = new Map<string, string>();
    let detailFetches = 0;
    let backlog = 0;
    for (const j of kept) {
      const jobId = String(j.id || j.jobOpeningId);
      const stored = ctx?.knownJobs?.get(`${slug}-${jobId}`);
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
        const html = await politeFetchText(`https://${slug}.bamboohr.com/careers/${jobId}`);
        const body = cleanAndTruncateDescription(stripHtml(html), 1500);
        if (body) bodies.set(jobId, body);
        else backlog++;
      } catch {
        backlog++; // a failed detail leaves the posting in the backlog; it is never counted as fetched
      }
    }
    if (ctx?.report) ctx.report.detailBacklog = backlog;

    return kept
      .map((j): NormalizedJob => {
        const jobId = String(j.id || j.jobOpeningId);
        const title = cleanText(j.jobOpeningName || j.title || '');
        const locParts = [j.location?.city, j.location?.state, j.location?.country].filter(Boolean);
        if (locParts.length === 0) {
          locParts.push(...[j.atsLocation?.city, j.atsLocation?.state || j.atsLocation?.province, j.atsLocation?.country].filter(Boolean));
        }
        const location = cleanText(locParts.join(', ') || 'Unspecified');
        const remote = Boolean(j.isRemote) || j.locationType === 'remote' || detectRemote(title, location);
        const countryCode = detectCountryCode(location);
        const applyUrl = `https://${slug}.bamboohr.com/careers/${jobId}`;

        return {
          source: 'bamboohr',
          source_type: 'ats',
          source_job_id: `${slug}-${jobId}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          country_code: countryCode,
          remote,
          remote_scope: remote ? 'remote' : 'onsite',
          remote_eligibility: detectRemoteEligibility(location, remote),
          job_type: sourceEmploymentType(title, j.employmentStatusLabel),
          seniority: detectSeniority(title),
          description: bodies.get(jobId) || cleanAndTruncateDescription(j.description, 1500),
          apply_url: applyUrl,
          source_url: `https://${slug}.bamboohr.com/careers`,
          category: source.category || detectCategory(title, [j.departmentLabel || '']),
          posted_at: normalizeDate(j.createdDate),
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          is_active: true,
        };
      });
  }
}
