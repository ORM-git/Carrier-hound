import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson, politeFetchText } from '../utils/polite-fetch';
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
    state?: string;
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

export class BreezyAdapter implements SourceAdapter {
  readonly type = 'breezy';
  /**
   * The list carries no body: /json returns company, department, id, location, name, published_date,
   * salary, type and url, and no description field (checked on american-logistics-authority, 2,760 rows,
   * 12 Dec 2026). The body is on /p/{friendly_id}, one request each, fetched here - bounded, and only for
   * postings whose body we do not already store.
   */
  readonly preloadsKnownJobs = true;
  /** 50 at the polite 1 req/s is ~50s, inside the 60s default budget; the same constant smartrecruiters uses. */
  maxDetailFetchesPerBoard: number = 50;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://${slug}.breezy.hr/json`;
    const data = await politeFetchJson<BreezyJob[]>(url);

    if (!Array.isArray(data)) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Breezy\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    const kept = data.filter((j) => j && j.name && j.id);

    // Bounded detail pass: stored bodies first, then the cap, then the deadline (60% of the budget).
    const clock = ctx?.now ?? Date.now;
    const startedAt = clock();
    const budgetMs = Math.max(5_000, ctx?.timeoutMs ?? 60_000);
    const detailDeadline = startedAt + budgetMs * 0.6;
    const bodies = new Map<string, string>();
    let detailFetches = 0;
    let backlog = 0;
    for (const j of kept) {
      const id = String(j.id);
      const stored = ctx?.knownJobs?.get(`${slug}-${id}`);
      if (stored && stored.description && stored.description.trim().length > 0) {
        bodies.set(id, stored.description);
        continue;
      }
      if (detailFetches >= this.maxDetailFetchesPerBoard || clock() >= detailDeadline) {
        backlog++;
        continue;
      }
      detailFetches++;
      try {
        const page = await politeFetchText(`https://${slug}.breezy.hr/p/${j.friendly_id || id}`);
        const body = cleanAndTruncateDescription(stripHtml(page), 4000);
        if (body) bodies.set(id, body);
        else backlog++;
      } catch {
        backlog++;
      }
    }
    if (ctx?.report) ctx.report.detailBacklog = backlog;

    return kept
      .map((j): NormalizedJob => {
        const title = cleanText(j.name);
        const locParts = [
          j.location?.city,
          j.location?.state,
          j.location?.country?.name || j.location?.country?.code,
        ].filter(Boolean);
        const location =
          locParts.length > 0
            ? cleanText(locParts.join(', '))
            : cleanText(j.location?.name || 'Unspecified');
        const remote = Boolean(j.location?.is_remote) || detectRemote(title, location);
        const jobType = sourceEmploymentType(title, j.type?.name ?? j.type?.id);
        const description = bodies.get(String(j.id)) || cleanAndTruncateDescription(j.description, 4000);
        // published_date is what the live feed actually sends (found 11 Dec 2026: 2,760 jobs on one board, 0 dated).
        const postedAt = normalizeDate(j.published_at || j.published_date || j.updated_at);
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
