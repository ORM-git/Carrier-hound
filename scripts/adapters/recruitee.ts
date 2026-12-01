import { mapEmploymentType } from '../../src/lib/jobs/employmentTypeMap';
import { SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, normalizeDate } from '../utils/sanitizer';

/**
 * Recruitee Careers Site API, documented schema: https://docs.recruitee.com/reference/offers
 * GET https://{company}.recruitee.com/api/offers/ (no auth, no pagination). Only documented offer fields are read;
 * the former top-level location/city/country/country_code reads are gone (the documented schema has locations[]).
 */
export interface RecruiteeLocation {
  name?: string;
  city?: string;
  state?: string;
  country?: string;
  country_code?: string;
}

export interface RecruiteeOffer {
  id: number;
  title: string;
  careers_url?: string;
  description?: string;
  published_at?: string;
  remote?: boolean;
  on_site?: boolean;
  hybrid?: boolean;
  locations?: RecruiteeLocation[];
  salary?: { min?: number | string | null; max?: number | string | null; period?: string | null; currency?: string | null } | null;
  employment_type_code?: string;
}

interface RecruiteeResponse {
  offers?: RecruiteeOffer[];
}

/** The documented offer fields this adapter reads, and nothing else. */
export const RECRUITEE_FIELDS_READ = ['id', 'title', 'careers_url', 'description', 'published_at', 'remote', 'on_site', 'hybrid',
  'locations', 'salary', 'employment_type_code'] as const;

const PERIODS: Record<string, 'yearly' | 'monthly' | 'hourly'> = { year: 'yearly', month: 'monthly', hour: 'hourly' };

function positive(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** employment_type_code is mapped from its own tokens; a stated code with no match keeps the shared mapper's 'other'. */
export function recruiteeJobType(code: string): string {
  const c = code.toLowerCase();
  if (c.includes('intern')) return 'internship';
  if (c.includes('part')) return 'part-time';
  if (c.includes('contract') || c.includes('freelance') || c.includes('temporary')) return 'contract';
  if (c.includes('full')) return 'full-time';
  return mapEmploymentType(code).job_type;
}

/**
 * Honest rows: a field the feed does not state is absent (no 'Unspecified' location, no USD/yearly salary defaults,
 * no title-inferred seniority, job type, remote, country or category, no constructed apply URL). experience_code is
 * not mapped to seniority: its value list is not in the documentation read for this change. NormalizedJob still types
 * location/remote/job_type as required; writing absent values is an owner follow-up (jobs.location is NOT NULL).
 */
export class RecruiteeAdapter implements SourceAdapter {
  readonly type = 'recruitee';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://${slug}.recruitee.com/api/offers/`;
    const data = await politeFetchJson<RecruiteeResponse>(url);

    if (!data || !Array.isArray(data.offers)) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Recruitee\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return data.offers
      .filter((j) => j && j.id && j.title && j.careers_url) // no stated careers_url: no row (a built URL would be a guess)
      .map((j): NormalizedJob => {
        const row: Record<string, unknown> = {
          source: 'recruitee',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title: cleanText(j.title),
          company: companyName,
          company_slug: slug,
          apply_url: j.careers_url,
          source_url: j.careers_url,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
        const locs = (Array.isArray(j.locations) ? j.locations : []).filter((l) => l && (l.name || l.city || l.country));
        if (locs.length) {
          row.location = cleanText(locs.map((l) => l.name || [l.city, l.country].filter(Boolean).join(', ')).join('; '));
          const codes = [...new Set(locs.map((l) => String(l.country_code || '').toUpperCase()).filter(Boolean))];
          if (codes.length === 1) row.country_code = codes[0];
        }
        if (typeof j.remote === 'boolean') row.remote = j.remote;
        const scope = j.hybrid === true ? 'hybrid' : j.remote === true ? 'remote' : j.on_site === true ? 'onsite' : null;
        if (scope) row.remote_scope = scope;
        if (j.employment_type_code && j.employment_type_code.trim()) row.job_type = recruiteeJobType(j.employment_type_code);
        const s = j.salary;
        if (s && (positive(s.min) !== null || positive(s.max) !== null)) {
          if (positive(s.min) !== null) row.salary_min = positive(s.min);
          if (positive(s.max) !== null) row.salary_max = positive(s.max);
          if (s.currency) row.currency = s.currency;
          const period = PERIODS[String(s.period || '').toLowerCase()];
          if (period) {
            row.salary_period = period;
            row.salary_period_stated = true;
          }
        }
        const description = cleanAndTruncateDescription(j.description, 4000);
        if (description) row.description = description;
        const postedAt = normalizeDate(j.published_at);
        if (postedAt) row.posted_at = postedAt;
        if (source.category) row.category = source.category;
        return row as unknown as NormalizedJob;
      });
  }
}
