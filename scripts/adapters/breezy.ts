import { mapEmploymentType } from '../../src/lib/jobs/employmentTypeMap';
import { SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, normalizeDate } from '../utils/sanitizer';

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
  published_at?: string;
  updated_at?: string;
  description?: string;
}

/**
 * Honest rows: a field the feed does not state is absent (no 'Unspecified' location, no USD/yearly salary defaults,
 * no title-inferred seniority, job type, remote, country or category, no constructed apply URL). NormalizedJob still
 * types location/remote/job_type as required; writing absent values is an owner follow-up (jobs.location is NOT NULL).
 * The /json feed is not in Breezy's reachable docs, so its field reading is unverified until a real sample exists.
 */
export class BreezyAdapter implements SourceAdapter {
  readonly type = 'breezy';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://${slug}.breezy.hr/json`;
    const data = await politeFetchJson<BreezyJob[]>(url);

    if (!Array.isArray(data)) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Breezy\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return data
      .filter((j) => j && j.name && j.id && j.url) // no stated URL: no row (a built URL would be a guess)
      .map((j): NormalizedJob => {
        const row: Record<string, unknown> = {
          source: 'breezy',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title: cleanText(j.name),
          company: companyName,
          company_slug: slug,
          apply_url: j.url,
          source_url: j.url,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
        const locParts = [j.location?.city, j.location?.state, j.location?.country?.name || j.location?.country?.code].filter(Boolean);
        const location = locParts.length > 0 ? cleanText(locParts.join(', ')) : cleanText(j.location?.name);
        if (location) row.location = location; // honest: no 'Unspecified'
        if (j.location?.country?.code) row.country_code = j.location.country.code.toUpperCase();
        if (typeof j.location?.is_remote === 'boolean') {
          row.remote = j.location.is_remote;
          row.remote_scope = j.location.is_remote ? 'remote' : 'onsite';
        }
        const rawType = j.type?.name ?? j.type?.id;
        if (rawType != null && String(rawType).trim() !== '') row.job_type = mapEmploymentType(rawType).job_type; // stated only
        const description = cleanAndTruncateDescription(j.description, 4000);
        if (description) row.description = description;
        const postedAt = normalizeDate(j.published_at); // updated_at is not a posting date
        if (postedAt) row.posted_at = postedAt;
        if (source.category) row.category = source.category;
        return row as unknown as NormalizedJob;
      });
  }
}
