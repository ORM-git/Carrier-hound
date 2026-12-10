import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import {
  cleanText,
  stripHtml,
  cleanAndTruncateDescription,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
  normalizeDate,
  parseSalary,
  formatSalary,
  formatSalaryUnlessUnknown,
  MAX_DESCRIPTION_CHARS,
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
  additional?: string;
  additionalPlain?: string;
  lists?: Array<{ text?: string; content?: string }>;
  workplaceType?: string; // 'remote', 'hybrid', 'on-site'
  salaryRange?: LeverSalaryRange | null;
  salaryDescription?: string;
  salaryDescriptionPlain?: string;
}

export class LeverAdapter implements SourceAdapter {
  readonly type = 'lever';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    // Lever company slugs are case-sensitive (e.g. CesiumAstro 200, cesiumastro 404): keep the configured case.
    const slug = source.target.trim();
    const limit = 100;
    let skip = 0;
    const allJobs: LeverJob[] = [];
    const MAX_PAGES = 50; // Safety cap: max 5,000 jobs per board
    let pageCount = 0;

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
    while (Array.isArray(pageData) && pageData.length > 0 && pageCount < MAX_PAGES) {
      pageCount++;
      allJobs.push(...pageData);

      if (pageData.length < limit) {
        break; // Board exhausted
      }

      skip += pageData.length;
      const nextUrl = `${activeHost}/v0/postings/${slug}?mode=json&limit=${limit}&skip=${skip}`;
      pageData = await politeFetchJson<LeverJob[]>(nextUrl);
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
        // Lever's list response also carries the posting's own sections (Requirements, Benefits, ...) as headed
        // bullet blocks plus an "additional" closing block. All of it is in the same response; keeping it means
        // the section splitter has headings and bullets to lift instead of one flat paragraph.
        const listBlocks = (Array.isArray(j.lists) ? j.lists : [])
          .map((block) => {
            const heading = cleanText(block?.text || '');
            const body = cleanAndTruncateDescription(block?.content, MAX_DESCRIPTION_CHARS);
            return heading && body ? `${heading}\n${body}` : body || '';
          })
          .filter(Boolean)
          .join('\n\n');
        const additional = cleanAndTruncateDescription(j.additionalPlain || j.additional, MAX_DESCRIPTION_CHARS);
        const rawDesc = [j.descriptionPlain || stripHtml(j.description), listBlocks, additional]
          .filter((part) => part && String(part).trim())
          .join('\n\n');
        const description = cleanAndTruncateDescription(rawDesc, MAX_DESCRIPTION_CHARS);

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

        // Fallback to description regex parsing ONLY if no structured salaryRange exists. The posting's own
        // salary sentence (salaryDescriptionPlain) is an explicit salary field, so it is tried before the body.
        if (!unmappedNativeInterval && !salaryText && salaryMin == null && salaryMax == null && (j.salaryDescriptionPlain || j.salaryDescription)) {
          const stated = parseSalary(j.salaryDescriptionPlain || j.salaryDescription, { title, location, isExplicitSalaryField: true });
          if (stated.salary_min != null || stated.salary_max != null) {
            salaryText = stated.salary_text;
            salaryMin = stated.salary_min;
            salaryMax = stated.salary_max;
            currency = stated.currency;
            salaryPeriod = stated.salary_period;
            salaryPeriodStated = stated.salary_period_stated;
          }
        }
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
          apply_url: j.applyUrl || j.hostedUrl,
          source_url: j.hostedUrl || `${activeHost.replace('api.', 'jobs.')}/${slug}`,
          salary_text: salaryText,
          salary_min: salaryMin,
          salary_max: salaryMax,
          currency: (salaryMin != null || salaryMax != null) ? currency : undefined,
          salary_period: (salaryMin != null || salaryMax != null) ? salaryPeriod : undefined,
          salary_period_stated: (salaryMin != null || salaryMax != null) && salaryPeriodStated,
          category,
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
