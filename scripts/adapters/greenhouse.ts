import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import {
  cleanText,
  cleanAndTruncateDescription,
  detectRemote,
  detectJobType,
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

export interface GreenhousePayInputRange {
  min_cents?: number | null;
  max_cents?: number | null;
  currency_type?: string | null;
  title?: string | null;
  blurb?: string | null;
}

export interface GreenhouseJob {
  id: number | string;
  title: string;
  absolute_url: string;
  location?: {
    name?: string;
  };
  updated_at?: string;
  content?: string;
  metadata?: Array<{ name: string; value: any }>;
  departments?: Array<{ name?: string }>;
  offices?: Array<{ name?: string }>;
  pay_input_ranges?: GreenhousePayInputRange[] | null;
}

export interface GreenhouseResponse {
  jobs?: GreenhouseJob[];
  meta?: { total?: number };
}

export class GreenhouseAdapter implements SourceAdapter {
  readonly type = 'greenhouse';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true&pay_transparency=true`;
    const data = await politeFetchJson<GreenhouseResponse>(url);

    if (!data || !Array.isArray(data.jobs)) {
      return [];
    }

    // Row 78: the boards API returns the whole board in one response with meta.total. Report it only when
    // it is a positive integer. A missing/zero/odd total reports nothing, so the run stays "incomplete".
    const total = data.meta?.total;
    if (ctx && typeof total === 'number' && Number.isInteger(total) && total > 0) {
      ctx.report = { pages: [{ index: 0, status: 'ok', httpStatus: null, jobsReturned: data.jobs.length }], reportedTotal: total };
    }

    const companyName = source.name.replace(/\s*\(Greenhouse\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return data.jobs
      .filter((j) => j && j.title && j.absolute_url)
      .map((j): NormalizedJob => {
        const title = cleanText(j.title);
        const location = cleanText(j.location?.name || 'Unspecified');
        const remote = detectRemote(title, location);
        const description = cleanAndTruncateDescription(j.content, MAX_DESCRIPTION_CHARS);

        // Structured pay transparency extraction
        let salaryText: string | null = null;
        let salaryMin: number | null = null;
        let salaryMax: number | null = null;
        let currency: string | undefined = undefined;
        let salaryPeriod: 'yearly' | 'monthly' | 'hourly' | undefined = undefined;
        let salaryPeriodStated = false;

        const validRange = Array.isArray(j.pay_input_ranges)
          ? j.pay_input_ranges.find(
              (r) =>
                ((r && r.min_cents != null && r.min_cents > 0) ||
                  (r && r.max_cents != null && r.max_cents > 0)) &&
                // A range the board labels OTE or commission is a package, not base salary: leave it out and let
                // the description fallback decide, exactly as the text parser refuses a total-OTE string.
                !/\b(?:ote|on[-\s]target|commission only)\b/i.test(`${r.title || ''} ${r.blurb || ''}`)
            )
          : null;

        if (validRange) {
          const rawMin =
            validRange.min_cents != null && validRange.min_cents > 0
              ? validRange.min_cents / 100
              : null;
          const rawMax =
            validRange.max_cents != null && validRange.max_cents > 0
              ? validRange.max_cents / 100
              : null;

          salaryMin = rawMin != null ? Math.round(rawMin) : null;
          salaryMax = rawMax != null ? Math.round(rawMax) : null;

          if (salaryMin != null && salaryMax != null && salaryMin > salaryMax) {
            const temp = salaryMin;
            salaryMin = salaryMax;
            salaryMax = temp;
          }

          if (validRange.currency_type && validRange.currency_type.trim()) {
            currency = validRange.currency_type.trim().toUpperCase();
          }

          // Greenhouse does not provide a native interval field.
          // Rule: No period guess from title/blurb text alone.
          // Infer only when currency is USD and text explicitly says hour.
          // Otherwise leave period unset (undefined).
          const context = `${validRange.title || ''} ${validRange.blurb || ''}`;
          if (currency === 'USD' && /\b(hour|hourly|\/hr)\b/i.test(context) && plausibleHourlyUsd(salaryMin, salaryMax)) {
            salaryPeriod = 'hourly';
            salaryPeriodStated = true; // the pay range's own title/blurb says hour: source salary text
          } else {
            salaryPeriod = undefined;
          }

          if (salaryMin != null || salaryMax != null) {
            salaryText = formatSalaryUnlessUnknown(salaryMin, salaryMax, currency || 'USD', salaryPeriod);
          }
        }

        // Fallback to description regex parsing ONLY if no structured range exists
        if (!salaryText && salaryMin == null && salaryMax == null) {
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

        const postedAt = normalizeDate(j.updated_at);
        // The board's own metadata, departments and offices arrive in the same response we already fetch with
        // content=true. They name employment type and team directly, which the title heuristics can only guess.
        const metaValue = (pattern: RegExp): string => {
          const hit = (Array.isArray(j.metadata) ? j.metadata : []).find(
            (m) => m && typeof m.name === 'string' && pattern.test(m.name) && m.value != null
          );
          return hit && hit.value != null ? cleanText(String(hit.value)) : '';
        };
        const metaEmployment = metaValue(/^(?:employment|job)\s*type$/i);
        const metaWorkplace = metaValue(/^(?:location|workplace|remote)\s*type$/i);
        const metaDepartment = metaValue(/^departments?$/i) || (Array.isArray(j.departments) ? cleanText(j.departments.map((d) => d?.name || '').filter(Boolean).join(' ')) : '');
        const officeLocations = Array.isArray(j.offices)
          ? j.offices.map((o) => cleanText(o?.name || '')).filter((o) => o && o !== location)
          : [];
        const jobType = sourceEmploymentType(title, metaEmployment) || detectJobType(title);
        const category = source.category || detectCategory(title, [metaDepartment].filter(Boolean));
        const seniority = detectSeniority(title);
        const countryCode = detectCountryCode(location);
        const remoteEligibility = detectRemoteEligibility(location, remote);

        return {
          source: 'greenhouse',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          locations: [location, ...officeLocations].filter(Boolean),
          country_code: countryCode,
          remote,
          remote_scope: workplaceScope(metaWorkplace, remote),
          remote_eligibility: remoteEligibility,
          job_type: jobType,
          seniority,
          description,
          apply_url: j.absolute_url,
          source_url: `https://boards.greenhouse.io/${slug}`,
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

// The board's own "Location Type" wins over the title/location heuristic when it names one.
function workplaceScope(stated: string, remote: boolean): 'remote' | 'hybrid' | 'onsite' | 'any' {
  const v = stated.toLowerCase();
  if (/\bhybrid\b/.test(v)) return 'hybrid';
  if (/\bremote\b/.test(v)) return 'remote';
  if (/\b(?:on[-\s]?site|office)\b/.test(v)) return 'onsite';
  return remote ? 'remote' : 'onsite';
}

// An hour word in free text is not enough: the amount itself must be plausible hourly pay (10..600), else a yearly range is mislabelled /hr.
function plausibleHourlyUsd(min: number | null | undefined, max: number | null | undefined): boolean {
  const v = [min, max].filter((n): n is number => typeof n === 'number');
  return v.length > 0 && Math.min(...v) >= 10 && Math.max(...v) <= 600;
}
