import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter } from './types';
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
import { parseSalary } from '../../src/lib/salary/parser';

export interface BreezyJob {
  id: string;
  name: string;
  friendly_id?: string;
  url?: string;
  type?: {
    id?: string;
    name?: string;
  };
  location?: {
    name?: string;
    is_remote?: boolean;
    city?: string;
    /** Live payloads send an object here ({ id: 'ON', name: 'Ontario' }), not a string. */
    state?: string | { id?: string; name?: string };
    country?: {
      name?: string;
      code?: string;
    };
  };
  department?: string;
  /** Formatted pay as the board publishes it, e.g. "$90,000 - $135,000 / year". */
  salary?: string;
  published_at?: string;
  updated_at?: string;
  /** The live /json feed sends published_date; the camel/snake *_at fields cover fixtures and older payloads. */
  published_date?: string;
  description?: string;
}


/**
 * Row 22: Breezy publishes pay as one formatted string on the list response, and the adapter used to
 * drop it and assert salary_period 'yearly' regardless. Parse the published field when it holds an
 * amount; when it does not (or is absent) leave the salary columns empty and the period unknown, so a
 * source that says nothing is recorded as saying nothing rather than as a yearly figure.
 */
export function breezySalaryColumns(
  rawSalary: string | undefined,
  title: string,
  location: string,
): Pick<NormalizedJob, 'salary_text' | 'salary_min' | 'salary_max' | 'currency' | 'salary_period' | 'salary_period_stated'> {
  const parsed = rawSalary ? parseSalary(rawSalary, { title, location, isExplicitSalaryField: true }) : null;
  const hasSalary = parsed != null && (parsed.salary_min != null || parsed.salary_max != null);
  if (!hasSalary) {
    return {
      salary_text: null,
      salary_min: null,
      salary_max: null,
      currency: 'USD',
      salary_period: undefined,
      salary_period_stated: undefined,
    };
  }
  return {
    salary_text: parsed!.salary_text,
    salary_min: parsed!.salary_min,
    salary_max: parsed!.salary_max,
    currency: parsed!.currency || 'USD',
    salary_period: parsed!.salary_period ?? undefined,
    salary_period_stated: parsed!.salary_period_stated,
  };
}

/** A place name from either shape a board sends: a string, or an object carrying name/id. */
function placeName(value: string | { name?: string; id?: string } | null | undefined): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value.trim() || undefined;
  const named = typeof value.name === 'string' ? value.name.trim() : '';
  if (named) return named;
  const coded = typeof value.id === 'string' ? value.id.trim() : '';
  return coded || undefined;
}

export class BreezyAdapter implements SourceAdapter {
  readonly type = 'breezy';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    // `verbose=true` is what puts the posting body in this same response. Plain /json carries no
    // description key at all (checked on six live boards, 13 Dec 2026), which is why every Breezy
    // row in production had no body. Measured cost: 3.4x-12.7x the bytes, ~7.9KB per posting
    // (bitdeer 126 jobs: 174KB -> 991KB), with the same single request and no wall-clock change.
    const url = `https://${slug}.breezy.hr/json?verbose=true`;
    const data = await politeFetchJson<BreezyJob[]>(url);

    if (!Array.isArray(data)) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Breezy\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return data
      .filter((j) => j && j.name && j.id)
      .map((j): NormalizedJob => {
        const title = cleanText(j.name);
        // city and country were already strings, state was not: the live payload sends it as
        // { id, name }, and joining the object produced "Toronto, [object Object], Canada" on every
        // breezy row (23,147 active rows on 14 Dec 2026). placeName() flattens both shapes.
        const locParts = [
          placeName(j.location?.city),
          placeName(j.location?.state),
          placeName(j.location?.country?.name || j.location?.country?.code),
        ].filter((part): part is string => Boolean(part));
        const location =
          locParts.length > 0
            ? cleanText(locParts.join(', '))
            : cleanText(j.location?.name || 'Unspecified');
        const remote = Boolean(j.location?.is_remote) || detectRemote(title, location);
        const jobType = sourceEmploymentType(title, j.type?.name ?? j.type?.id);
        const description = cleanAndTruncateDescription(j.description, DESCRIPTION_STORE_CHARS);
        const descriptionFull = cleanDescriptionForExtraction(j.description);
        // published_date is what the live feed actually sends (found 11 Dec 2026: 2,760 jobs on one board, 0 dated).
        // updated_at is the board's last-modified time and is deliberately not used here: borrowing it made an
        // edited old job look newly posted. When neither published field is present the date stays unknown.
        // Same rule as greenhouse.
        const postedAt = normalizeDate(j.published_at || j.published_date);
        const category = source.category || detectCategory(title, [j.department || '']);
        const seniority = detectSeniority(title);
        const countryCode = j.location?.country?.code
          ? j.location.country.code.toUpperCase()
          : detectCountryCode(location);
        const remoteEligibility = detectRemoteEligibility(location, remote);
        const applyUrl = j.url || `https://${slug}.breezy.hr/p/${j.id}`;

        return {
          source: 'breezy',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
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
          ...breezySalaryColumns(j.salary, title, location),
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
