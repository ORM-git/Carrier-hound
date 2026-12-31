import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { FetchContext, SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import {
  DESCRIPTION_STORE_CHARS,
  cleanText,
  stripHtml,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
  normalizeDate,
  parseSalary,
  formatSalary,
  formatSalaryUnlessUnknown,
} from '../utils/sanitizer';

export interface LeverSalaryRange {
  min?: number | null;
  max?: number | null;
  currency?: string | null;
  interval?: string | null; // e.g. "per-year-salary", "per-hour-wage", "per-month-salary"
}

export interface LeverJob {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  createdAt?: number;
  categories?: {
    location?: string;
    commitment?: string;
    team?: string;
    department?: string;
    allLocations?: string[];
  };
  descriptionPlain?: string;
  description?: string;
  workplaceType?: string; // 'remote', 'hybrid', 'on-site'
  salaryRange?: LeverSalaryRange | null;
  salaryDescription?: string;
  salaryDescriptionPlain?: string;
}

export class LeverAdapter implements SourceAdapter {
  readonly type = 'lever';

  /**
   * Absolute page ceiling for one board: a safety net, not a paging budget. The lever list endpoint reports no
   * total, so this is the only bound; reaching it with a full page in hand is reported as an error page.
   * A test injects a small value to drive the truncation path.
   */
  pageCeiling = 500;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    // Lever company slugs are case-sensitive (e.g. CesiumAstro 200, cesiumastro 404): keep the configured case.
    const slug = source.target.trim();
    // 1,000, not 100 (28 Dec 2026). Lever honours `limit` on this endpoint, and the page size is what decides whether a
    // big board fits the per-source budget at all: `lever:tsmg` lists 4,688 postings, which is 47 sequentially paced
    // pages at 100 and 5 at 1,000. Measured against the live endpoint: limit=100 returns 100 items (542 KB), 500
    // returns 500 (3.3 MB), 1,000 returns 1,000 (7.5 MB), and the bare endpoint returns all 4,688 in one 36 MB
    // response. At 47 pages the board could not finish inside the 60s per-source timeout and every fire recorded a
    // page-0 error with nothing else in it; at 5 it takes about 12s. The page size is also why `skip` matters: it is
    // honoured too (skip=4600 returns the last 88).
    const limit = 1000;
    let skip = 0;
    const allJobs: LeverJob[] = [];
    // The lever list endpoint reports no total, so pages cannot be derived the way smartrecruiters' can: the
    // ceiling is the only bound, and it is a safety net rather than a budget. It is reported as an error page
    // when it is what stopped the walk, so a truncated board never looks complete.
    const ceiling = this.pageCeiling;
    let pageCount = 0;
    let lastPageWasFull = false;
    const pageLog: { index: number; status: 'ok'; httpStatus: null; jobsReturned: number }[] = [];

    // Check global host first; fallback to EU host (api.eu.lever.co) if global returns non-array/404
    let activeHost = 'https://api.lever.co';
    let firstUrl = `${activeHost}/v0/postings/${slug}?mode=json&limit=${limit}&skip=${skip}`;
    let pageData: LeverJob[] | null = null;
    try {
      pageData = await politeFetchJson<LeverJob[]>(firstUrl);
    } catch {
      // Global host failed/404, attempt EU host fallback
      activeHost = 'https://api.eu.lever.co';
      firstUrl = `${activeHost}/v0/postings/${slug}?mode=json&limit=${limit}&skip=${skip}`;
      try {
        pageData = await politeFetchJson<LeverJob[]>(firstUrl);
      } catch {
        pageData = null;
      }
    }

    if (!Array.isArray(pageData) && activeHost !== 'https://api.eu.lever.co') {
      activeHost = 'https://api.eu.lever.co';
      firstUrl = `${activeHost}/v0/postings/${slug}?mode=json&limit=${limit}&skip=${skip}`;
      try {
        pageData = await politeFetchJson<LeverJob[]>(firstUrl);
      } catch {
        pageData = null;
      }
    }

    // Paginate through postings: do not assume boards are capped at 100
    while (Array.isArray(pageData) && pageData.length > 0 && pageCount < ceiling) {
      pageCount++;
      lastPageWasFull = pageData.length >= limit;
      pageLog.push({ index: pageCount - 1, status: 'ok', httpStatus: null, jobsReturned: pageData.length });
      allJobs.push(...pageData);

      if (pageData.length < limit) {
        // THE ONLY END-OF-BOARD EVIDENCE THIS SOURCE OFFERS (28 Dec 2026). Lever's v0 postings endpoint returns a bare
        // JSON array: no total, no cursor, no `Link` header, and nothing on the items themselves says whether more
        // exist - the response headers carry only Content-Length. So a short page is the entire proof that a board
        // ended, and a source that silently under-returns a middle page is indistinguishable from a board that really
        // did end. There is no independent check to add here; the ceiling below is the only other bound, and it reports
        // an error page when it is what stopped the walk.
        //
        // This is also why a lever read can never certify complete: the adapter reports `reportedTotal: null`, nothing
        // declares lever a single-response source, and `evaluateBoardCompleteness` therefore returns `total_unknown`.
        // The consequence is deliberate and worth knowing before anyone "fixes" it: every lever board sits on the long
        // (168h) staleness window for good, because we cannot prove any of its reads were whole. Measured 28 Dec 2026:
        // limit=1000 returns 1,000 and limit=2000 returns 2,000 on this endpoint, so the page size is not clamped - the
        // limit Lever documents as "1 to 100" is the v1 API, not this one.
        break; // Board exhausted
      }

      skip += pageData.length;
      const nextUrl = `${activeHost}/v0/postings/${slug}?mode=json&limit=${limit}&skip=${skip}`;
      pageData = await politeFetchJson<LeverJob[]>(nextUrl);
    }

    if (lastPageWasFull && pageCount >= ceiling) {
      // Production hands the adapter a context with no report, so it is created here: the ceiling stopped the
      // walk with a full page in hand, and that truncation must reach the run record instead of vanishing.
      if (ctx) {
        ctx.report = {
          pages: [...pageLog, { index: pageCount, status: 'error', httpStatus: null, jobsReturned: 0, error: `page cap reached at ${ceiling} with a full page in hand: the board answered, the walk stopped` }],
          reportedTotal: null,
        };
      }
    }

    if (allJobs.length === 0) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Lever\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return allJobs
      .filter((j) => j && j.text && (j.applyUrl || j.hostedUrl))
      .map((j): NormalizedJob => {
        const title = cleanText(j.text);

        // Preserve primary and secondary locations (allLocations)
        const primaryLoc = cleanText(j.categories?.location || '');
        const secondaryLocs = Array.isArray(j.categories?.allLocations)
          ? j.categories.allLocations.map((l) => cleanText(l)).filter((l) => l && l !== primaryLoc)
          : [];
        const combinedLocs = [primaryLoc, ...secondaryLocs].filter(Boolean);
        const location = combinedLocs.length > 0 ? combinedLocs.join('; ') : 'Unspecified';

        // Distinguish workplaceType (remote, hybrid, on-site)
        const wp = (j.workplaceType || '').trim().toLowerCase();
        let remote = false;
        let remoteScope: 'remote' | 'hybrid' | 'onsite' = 'onsite';

        if (wp === 'hybrid') {
          remote = false;
          remoteScope = 'hybrid';
        } else if (wp === 'remote') {
          remote = true;
          remoteScope = 'remote';
        } else if (wp === 'on-site' || wp === 'onsite') {
          remote = false;
          remoteScope = 'onsite';
        } else {
          remote = detectRemote(title, location);
          remoteScope = remote ? 'remote' : 'onsite';
        }

        const jobType = sourceEmploymentType(title, j.categories?.commitment);
        const rawDesc = j.descriptionPlain || stripHtml(j.description);
        const description = cleanAndTruncateDescription(rawDesc, DESCRIPTION_STORE_CHARS);
        const descriptionFull = cleanDescriptionForExtraction(rawDesc);

        // Structured salaryRange extraction
        let salaryText: string | null = null;
        let salaryMin: number | null = null;
        let salaryMax: number | null = null;
        let currency: string | undefined = undefined;
        let salaryPeriod: 'yearly' | 'monthly' | 'hourly' | undefined = undefined;
        let salaryPeriodStated = false;
        // A native interval that is present but not hourly/monthly/yearly (per-day-wage, per-week-salary, one-time-bonus...).
        let unmappedNativeInterval = false;

        // Reject empty or zero compensation objects
        if (
          j.salaryRange &&
          ((j.salaryRange.min != null && j.salaryRange.min > 0) ||
            (j.salaryRange.max != null && j.salaryRange.max > 0))
        ) {
          salaryMin =
            j.salaryRange.min != null && j.salaryRange.min > 0
              ? Math.round(j.salaryRange.min)
              : null;
          salaryMax =
            j.salaryRange.max != null && j.salaryRange.max > 0
              ? Math.round(j.salaryRange.max)
              : null;

          if (salaryMin != null && salaryMax != null && salaryMin > salaryMax) {
            const temp = salaryMin;
            salaryMin = salaryMax;
            salaryMax = temp;
          }

          if (j.salaryRange.currency && j.salaryRange.currency.trim()) {
            currency = j.salaryRange.currency.trim().toUpperCase();
          }

          const rawInterval = (j.salaryRange.interval || '').toLowerCase();
          salaryPeriodStated = true; // native interval field; the else branch below is a guess
          if (rawInterval.includes('hour')) { // not 'wage': per-day-wage is daily, never hourly
            salaryPeriod = 'hourly';
          } else if (rawInterval.includes('month')) {
            salaryPeriod = 'monthly';
          } else if (rawInterval.includes('year') || rawInterval.includes('annual')) {
            salaryPeriod = 'yearly';
          } else if (rawInterval.trim() !== '') {
            // The source states a period we do not store (daily, weekly, one-time...). Never show its numbers under
            // another period (formatSalary would print "/yr"), and never guess one from the title: salary unknown.
            unmappedNativeInterval = true;
            salaryPeriodStated = false;
            salaryPeriod = undefined;
            salaryMin = null;
            salaryMax = null;
            currency = undefined;
          } else {
            salaryPeriodStated = false;
            // Interval is missing: infer only if currency is USD and text says hour
            const textContext = `${j.text || ''}`;
            if (currency === 'USD' && /\b(hour|hourly|\/hr)\b/i.test(textContext) && plausibleHourlyUsd(salaryMin, salaryMax)) {
              salaryPeriod = 'hourly';
            } else {
              salaryPeriod = undefined;
            }
          }

          if (salaryMin != null || salaryMax != null) {
            salaryText = formatSalaryUnlessUnknown(salaryMin, salaryMax, currency || 'USD', salaryPeriod);
          }
        }

        // Fallback to description regex parsing ONLY if no structured salaryRange exists
        if (!unmappedNativeInterval && !salaryText && salaryMin == null && salaryMax == null) {
          const fallback = parseSalary(description, { title, location });
          if (fallback.salary_min != null || fallback.salary_max != null) {
            salaryText = fallback.salary_text;
            salaryMin = fallback.salary_min;
            salaryMax = fallback.salary_max;
            currency = fallback.currency;
            salaryPeriod = fallback.salary_period;
            salaryPeriodStated = fallback.salary_period_stated;
          }
        }

        const postedAt = normalizeDate(j.createdAt);
        const category =
          source.category ||
          detectCategory(title, [j.categories?.team || '', j.categories?.department || '']);
        const category_source = source.category ? 'source' : 'rules';
        const seniority = detectSeniority(title);
        const countryCode = detectCountryCode(location);
        const remoteEligibility = detectRemoteEligibility(location, remote);

        return {
          source: 'lever',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          locations: combinedLocs,
          country_code: countryCode,
          remote,
          remote_scope: remoteScope,
          remote_eligibility: remoteEligibility,
          job_type: jobType,
          seniority,
          description,
        descriptionFull: descriptionFull,
          apply_url: j.applyUrl || j.hostedUrl,
          source_url: j.hostedUrl || `${activeHost.replace('api.', 'jobs.')}/${slug}`,
          salary_text: salaryText,
          salary_min: salaryMin,
          salary_max: salaryMax,
          currency: (salaryMin != null || salaryMax != null) ? currency : undefined,
          salary_period: (salaryMin != null || salaryMax != null) ? salaryPeriod : undefined,
          salary_period_stated: (salaryMin != null || salaryMax != null) && salaryPeriodStated,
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

// An hour word in free text is not enough: the amount itself must be plausible hourly pay (10..600), else a yearly range is mislabelled /hr.
function plausibleHourlyUsd(min: number | null | undefined, max: number | null | undefined): boolean {
  const v = [min, max].filter((n): n is number => typeof n === 'number');
  return v.length > 0 && Math.min(...v) >= 10 && Math.max(...v) <= 600;
}
