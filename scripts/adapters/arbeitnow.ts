import { SourceAdapter } from './types';
import { isSourceSelfCompany } from '../utils/sourceSelfName';
import { isPlaceholderEmployerName } from '../../src/lib/companies/unnamedEmployer';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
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
} from '../utils/sanitizer';

interface ArbeitnowJob {
  slug: string;
  company_name: string;
  title: string;
  description: string;
  remote: boolean;
  url: string;
  location?: string;
  created_at?: number;
  tags?: string[];
  job_types?: string[];
}

interface ArbeitnowResponse {
  data?: ArbeitnowJob[];
  links?: { next?: string | null };
}

// The feed is paginated at 300 postings per page and returns only the newest page by default. Reading one
// page per run is why 121 of 300 slugs on the live feed were missing from our active set and why postings
// that scrolled off page 1 were never re-seen (measured 2026-12-13). Capped so a runaway feed cannot walk
// forever; a repeated page, a failed page or an empty page all end the walk without discarding what we have.
export const ARBEITNOW_MAX_PAGES = 20;

export async function collectArbeitnowPages(
  fetchJson: (url: string) => Promise<ArbeitnowResponse>,
  firstUrl: string,
  maxPages: number = ARBEITNOW_MAX_PAGES
): Promise<ArbeitnowJob[]> {
  const seenPages = new Set<string>();
  const rows: ArbeitnowJob[] = [];
  let pageError: unknown = null;
  let url: string | null = firstUrl;
  for (let page = 0; page < maxPages && url; page++) {
    if (seenPages.has(url)) break;
    seenPages.add(url);
    let data: ArbeitnowResponse | null = null;
    try {
      data = await fetchJson(url);
    } catch (err) {
      pageError = err;
      break; // a failed page is not proof the board ended; keep what we already collected
    }
    if (!data || !Array.isArray(data.data)) break;
    if (data.data.length === 0) break; // a 200 with no rows is the end of the feed, not a failure
    rows.push(...data.data);
    url = data.links?.next ?? null;
  }
  // A first-page failure is not an empty board. Rethrowing it lets ingest record the source as failed
  // (recordSourceFailure, board health, retryWithBackoff, self-heal) instead of writing ok:true/fetched:0,
  // which reads as a healthy feed whose every posting has quietly expired. Only a feed that genuinely
  // answered with nothing returns an empty list.
  if (rows.length === 0 && pageError) throw pageError;
  return rows;
}

export class ArbeitnowAdapter implements SourceAdapter {
  readonly type = 'arbeitnow';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    const first = source.target || 'https://www.arbeitnow.com/api/job-board-api';
    const rows = await collectArbeitnowPages(
      (url) => politeFetchJson<ArbeitnowResponse>(url),
      first
    );

    if (rows.length === 0) {
      return [];
    }

    const nowIso = new Date().toISOString();

    // A row whose company field is the feed's own identity is not an employer-attributed job. It is dropped
    // rather than stored under the feed's name: inventing an employer is the defect being fixed, and the
    // pipeline refuses a job with no company at all (scripts/ingest.ts, "if (!job.company ...) return false"),
    // so there is nowhere honest to put it. 2,184 jobs across 5 feed brands were being counted as companies.
    // Pages can overlap while the feed rotates, so keep the first row per slug rather than by position.
    const seenSlugs = new Set<string>();
    const unique = rows.filter((j) => {
      if (!j || !j.title || !j.company_name || !(j.url || j.slug)) return false;
      if (seenSlugs.has(j.slug)) return false;
      seenSlugs.add(j.slug);
      return true;
    });
    return unique
      .filter((j) => !isSourceSelfCompany(cleanText(j.company_name), source))
      // A placeholder employer ("Emp 1", "Test", "DO NOT USE") identifies nothing, so the row has no employer
      // to belong to. A stealth employer is different: it is deliberately unnamed and its job stays
      // (isUnnamedEmployerName marks the company; isPlaceholderEmployerName is the garbage subset).
      .filter((j) => !isPlaceholderEmployerName(cleanText(j.company_name)))
      .map((j): NormalizedJob => {
        const title = cleanText(j.title);
        const company = cleanText(j.company_name);
        const location = cleanText(j.location || (j.remote ? 'Remote' : 'Unspecified'));
        const remote = detectRemote(title, location, j.remote);
        const jobType = detectJobType(title, (j.job_types || []).join(' '));
        const description = cleanAndTruncateDescription(j.description, 4000);
        const salary = parseSalary(description, { title, location });
        const postedAt = normalizeDate(j.created_at == null ? null : j.created_at * 1000);
        const category = source.category || detectCategory(title, j.tags || []);
        const seniority = detectSeniority(title);
        const countryCode = detectCountryCode(location);
        const remoteEligibility = detectRemoteEligibility(location, remote);
        const applyUrl = j.url || `https://www.arbeitnow.com/jobs/${j.slug}`;

        return {
          source: 'arbeitnow',
          source_type: 'feed',
          source_job_id: j.slug,
          title,
          company,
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
          salary_text: salary.salary_text,
          salary_min: salary.salary_min,
          salary_max: salary.salary_max,
          currency: salary.currency,
          salary_period: salary.salary_period,
          salary_period_stated: salary.salary_period_stated,
          category,
          posted_at: postedAt,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: false,
          verified_at: null,
          is_active: true,
        };
      });
  }
}
