import { observedEmploymentType } from '../utils/sourceEmploymentType';
import { FetchContext, SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { invalidJsonAsNull, politeFetchJson, UnreadableBodyError } from '../utils/polite-fetch';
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

/**
 * A board that lists every place it will hire in as a secondary location can push one row's `location` past the btree
 * limit of jobs_active_match_covering_idx (2,704 bytes), and the insert then fails on the index rather than on the row.
 * Measured 1 Jan 2027: The Flex listed 281 secondary locations on each of six postings, the joined location was 2,813
 * bytes, and all six inserts were refused with "index row size 2928 exceeds btree version 4 maximum 2704" - six real
 * postings missing from the site, and the shard exiting non-zero over a place list. A place list is noise long before
 * it is a bug, so the joined value is capped here: the primary location and as many secondaries as fit inside 512
 * bytes, which is generous for a place name. The count of dropped secondaries is reported once per fetch.
 */
export const LOCATION_MAX_BYTES = 512;

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).length;
}

/** Cut a string to a byte budget without splitting a character (a truncated name is still a name; a broken one is not). */
function truncateToBytes(value: string, maxBytes: number): string {
  if (utf8Bytes(value) <= maxBytes) return value;
  let out = '';
  for (const char of value) {
    if (utf8Bytes(out + char) > maxBytes) break;
    out += char;
  }
  return out.trimEnd();
}

/**
 * The row's location, capped: primary first, then secondaries in the order the board listed them until the budget runs
 * out. Returns how many secondaries were dropped so the caller can report one line per board rather than one per row.
 */
export function capAshbyLocation(
  primary: string,
  secondaries: string[]
): { location: string; keptSecondaries: number; droppedSecondaries: number } {
  const all = [primary, ...secondaries].filter(Boolean);
  if (all.length === 0) return { location: 'Unspecified', keptSecondaries: 0, droppedSecondaries: 0 };
  const joined = all.join('; ');
  if (utf8Bytes(joined) <= LOCATION_MAX_BYTES) {
    return { location: joined, keptSecondaries: secondaries.length, droppedSecondaries: 0 };
  }
  // The primary is kept whatever it costs, then secondaries are added while they fit. A primary longer than the whole
  // budget is the one case where the cap still has to cut: it is cut on a character boundary.
  const kept: string[] = primary ? [primary] : [];
  let dropped = 0;
  for (const secondary of secondaries) {
    const candidate = [...kept, secondary].join('; ');
    if (utf8Bytes(candidate) <= LOCATION_MAX_BYTES) kept.push(secondary);
    else dropped++;
  }
  const capped = kept.length > 0 ? kept.join('; ') : 'Unspecified';
  return {
    location: truncateToBytes(capped, LOCATION_MAX_BYTES),
    keptSecondaries: kept.length - (primary ? 1 : 0),
    droppedSecondaries: dropped,
  };
}

export interface AshbyCompensationComponent {
  id?: string;
  summary?: string;
  compensationType?: string; // "Salary", "EquityPercentage", "Bonus"
  interval?: string; // "1 YEAR", "1 HOUR", "1 MONTH", "NONE"
  currencyCode?: string | null;
  minValue?: number | null;
  maxValue?: number | null;
}

export interface AshbyCompensationTier {
  id?: string;
  tierSummary?: string;
  title?: string | null;
  additionalInformation?: string | null;
  components?: AshbyCompensationComponent[];
}

export interface AshbyCompensation {
  compensationTierSummary?: string;
  scrapeableCompensationSalarySummary?: string;
  summary?: string;
  compensationTiers?: AshbyCompensationTier[];
  summaryComponents?: AshbyCompensationComponent[];
}

export interface AshbySecondaryLocation {
  location?: string;
  address?: {
    postalAddress?: {
      addressCountry?: string;
      addressLocality?: string;
      addressRegion?: string;
    };
  };
}

export interface AshbyJob {
  id: string;
  title: string;
  location?: string;
  secondaryLocations?: Array<AshbySecondaryLocation | string>;
  department?: string;
  employmentType?: string;
  isRemote?: boolean;
  isListed?: boolean;
  workplaceType?: string; // 'Remote', 'Hybrid', 'OnSite'
  publishedAt?: string;
  jobUrl?: string;
  applyUrl?: string;
  descriptionHtml?: string;
  descriptionPlain?: string;
  compensation?: AshbyCompensation;
}

export interface AshbyResponse {
  jobs?: AshbyJob[];
}

export class AshbyAdapter implements SourceAdapter {
  readonly type = 'ashby';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`;
    const data = await politeFetchJson<AshbyResponse>(url).catch((err) => invalidJsonAsNull(err));

    if (!data || !Array.isArray(data.jobs)) {
      throw new UnreadableBodyError('ashby: expected a JSON board with a jobs array');
    }

    // What the response listed, and what this adapter then dropped (23 Dec). Ashby marks a posting unlisted with
    // `isListed: false`, and those are legitimately absent from the board - but a LISTED posting that is dropped for a
    // missing title or apply URL is a fetch gap, and until this was reported the pipeline could not see it: ingest passed
    // the same number as fetched and as mapped, so "every job mapped" was true by construction on every Ashby run.
    const listedRows = data.jobs.filter((j) => j && j.isListed !== false);
    const unlisted = data.jobs.length - listedRows.length;
    if (ctx?.report) {
      ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: listedRows.length });
      ctx.report.reportedTotal = listedRows.length;
      if (unlisted > 0) {
        ctx.report.unlistedRows = (ctx.report.unlistedRows ?? 0) + unlisted;
      }
    }

    const companyName = source.name.replace(/\s*\(Ashby\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    let cappedRows = 0;
    let droppedSecondaries = 0;

    const jobs = data.jobs
      // Ashby correctness: exclude unlisted jobs (isListed === false)
      .filter((j) => j && j.title && j.isListed !== false && (j.jobUrl || j.applyUrl))
      .map((j): NormalizedJob => {
        const title = cleanText(j.title);

        // Preserve primary and secondary locations
        const primaryLoc = cleanText(j.location || '');
        const secondaryLocs: string[] = [];
        if (Array.isArray(j.secondaryLocations)) {
          for (const sec of j.secondaryLocations) {
            const secLocStr = typeof sec === 'string' ? sec : sec?.location;
            if (secLocStr) {
              const cleaned = cleanText(secLocStr);
              if (cleaned && !secondaryLocs.includes(cleaned) && cleaned !== primaryLoc) {
                secondaryLocs.push(cleaned);
              }
            }
          }
        }
        const allLocs = [primaryLoc, ...secondaryLocs].filter(Boolean);
        const capped = capAshbyLocation(primaryLoc, secondaryLocs);
        const location = capped.location;
        if (capped.droppedSecondaries > 0) {
          cappedRows++;
          droppedSecondaries += capped.droppedSecondaries;
        }

        // Distinguish workplaceType (Remote vs Hybrid vs OnSite)
        // Ashby sets isRemote: true for both Remote and Hybrid; distinguish them authoritatively
        const wp = (j.workplaceType || '').trim().toLowerCase();
        let remote = false;
        let remoteScope: 'remote' | 'hybrid' | 'onsite' = 'onsite';

        if (wp === 'hybrid') {
          remote = false;
          remoteScope = 'hybrid';
        } else if (wp === 'remote') {
          remote = true;
          remoteScope = 'remote';
        } else if (wp === 'onsite' || wp === 'on-site') {
          remote = false;
          remoteScope = 'onsite';
        } else {
          remote = detectRemote(title, location, j.isRemote);
          remoteScope = remote ? 'remote' : 'onsite';
        }

        const jobType = observedEmploymentType(title, j.employmentType);
        const rawDesc = j.descriptionPlain || stripHtml(j.descriptionHtml);
        const description = cleanAndTruncateDescription(rawDesc, DESCRIPTION_STORE_CHARS);
        const descriptionFull = cleanDescriptionForExtraction(rawDesc);

        // Structured compensation extraction
        let salaryText: string | null = null;
        let salaryMin: number | null = null;
        let salaryMax: number | null = null;
        let currency: string | undefined = undefined;
        let salaryPeriod: 'yearly' | 'monthly' | 'hourly' | undefined = undefined;
        let salaryPeriodStated = false;

        if (j.compensation && typeof j.compensation === 'object') {
          // 1. Check structured compensation tiers/components
          const allComponents: AshbyCompensationComponent[] = [];
          if (Array.isArray(j.compensation.compensationTiers)) {
            for (const tier of j.compensation.compensationTiers) {
              if (Array.isArray(tier.components)) {
                allComponents.push(...tier.components);
              }
            }
          }
          if (Array.isArray(j.compensation.summaryComponents)) {
            allComponents.push(...j.compensation.summaryComponents);
          }

          // Count only valid numeric disclosed ranges (do not count empty compensation objects)
          const salaryComponent = allComponents.find(
            (c) =>
              c &&
              typeof c.compensationType === 'string' &&
              c.compensationType.trim().toLowerCase() === 'salary' &&
              ((c.minValue != null && c.minValue > 0) || (c.maxValue != null && c.maxValue > 0))
          );

          if (salaryComponent) {
            salaryMin =
              salaryComponent.minValue != null && salaryComponent.minValue > 0
                ? Math.round(salaryComponent.minValue)
                : null;
            salaryMax =
              salaryComponent.maxValue != null && salaryComponent.maxValue > 0
                ? Math.round(salaryComponent.maxValue)
                : null;

            if (salaryMin != null && salaryMax != null && salaryMin > salaryMax) {
              const temp = salaryMin;
              salaryMin = salaryMax;
              salaryMax = temp;
            }

            if (salaryComponent.currencyCode && salaryComponent.currencyCode.trim()) {
              currency = salaryComponent.currencyCode.trim().toUpperCase();
            }

            const rawInterval = (salaryComponent.interval || '').toUpperCase();
            salaryPeriodStated = true; // native interval field; the else branch below is a guess
            if (rawInterval.includes('HOUR')) {
              salaryPeriod = 'hourly';
            } else if (rawInterval.includes('MONTH')) {
              salaryPeriod = 'monthly';
            } else if (rawInterval.includes('YEAR')) {
              salaryPeriod = 'yearly';
            } else {
              salaryPeriodStated = false;
              // Interval is missing or unmapped: infer only if currency is USD and text says hour
              const textContext = `${j.compensation.compensationTierSummary || ''} ${j.compensation.summary || ''} ${j.title || ''}`;
              if (currency === 'USD' && /\b(hour|hourly|\/hr)\b/i.test(textContext)) {
                salaryPeriod = 'hourly';
              } else {
                salaryPeriod = undefined;
              }
            }

            if (salaryMin != null || salaryMax != null) {
              salaryText = formatSalaryUnlessUnknown(salaryMin, salaryMax, currency || 'USD', salaryPeriod);
            }
          }

          // 2. If no numeric components found, check compensation summary strings
          if (!salaryText && salaryMin == null && salaryMax == null) {
            const compSummary =
              j.compensation.scrapeableCompensationSalarySummary ||
              j.compensation.compensationTierSummary ||
              j.compensation.summary ||
              '';
            if (compSummary) {
              const parsed = parseSalary(compSummary, {
                title,
                location,
                isExplicitSalaryField: true,
              });
              if (parsed.salary_min != null || parsed.salary_max != null) {
                salaryText = parsed.salary_text;
                salaryMin = parsed.salary_min;
                salaryMax = parsed.salary_max;
                currency = parsed.currency;
                salaryPeriod = parsed.salary_period;
                salaryPeriodStated = parsed.salary_period_stated;
              }
            }
          }
        }

        // 3. Fallback to description regex parsing ONLY if no structured compensation exists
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

        const postedAt = normalizeDate(j.publishedAt);
        const category = source.category || detectCategory(title, [j.department || '']);
        const category_source = source.category ? 'source' : 'rules';
        const seniority = detectSeniority(title);
        const countryCode = detectCountryCode(location);
        const remoteEligibility = detectRemoteEligibility(location, remote);

        const applyUrl = j.applyUrl || j.jobUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}`;

        return {
          source: 'ashby',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          locations: allLocs,
          country_code: countryCode,
          remote,
          remote_scope: remoteScope,
          remote_eligibility: remoteEligibility,
          job_type: jobType,
          seniority,
          description,
        descriptionFull: descriptionFull,
          apply_url: applyUrl,
          source_url: j.jobUrl || `https://jobs.ashbyhq.com/${slug}`,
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

    // One line per board, not per row: a board that lists its whole footprint as secondaries is the thing worth seeing,
    // and a row that hits the cap is the symptom of it.
    if (cappedRows > 0) {
      console.log(
        `   ⚠️ [Location Cap] ${companyName}: ${cappedRows} of ${jobs.length} row(s) capped at ${LOCATION_MAX_BYTES} bytes of location; ${droppedSecondaries} secondary location(s) dropped.`
      );
    }

    return jobs;
  }
}
