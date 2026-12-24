import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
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

// GET https://api.gem.com/job_board/v0/{slug}/job_posts/
// No auth, no pagination, whole board in one array. Trailing slash matters. 429 when read too fast.
// Source: https://help.gem.com/databases/gem-help-center/the-job-board-api
// Field names from https://deriverge.com/tools/job-board-api/gem/ - confirm against one real board before wiring.
export interface GemJobPost {
  id: string;
  title: string;
  absolute_url?: string;
  location?: { name?: string };
  location_type?: string; // in_office | hybrid | remote
  employment_type?: string | string[];
  departments?: { id?: string; name?: string }[];
  offices?: { name?: string }[];
  first_published_at?: string;
  updated_at?: string;
  created_at?: string;
  content?: string;
  content_plain?: string;
}

export class GemAdapter implements SourceAdapter {
  readonly type = 'gem';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const data = await politeFetchJson<GemJobPost[]>(`https://api.gem.com/job_board/v0/${encodeURIComponent(slug)}/job_posts/`);
    if (!Array.isArray(data)) return [];
    // Gem returns the whole board in one response and reports no total, so reportedTotal stays null.
    if (ctx?.report) {
      ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: data.length });
    }

    // The feed carries no company name; use the seed's name.
    const companyName = source.name.replace(/\s*\(Gem\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return data
      .filter((j) => j && j.id && j.title && j.absolute_url)
      .map((j): NormalizedJob => {
        const title = cleanText(j.title);
        const location = cleanText(j.location?.name || j.offices?.[0]?.name || 'Unspecified');
        const remote = j.location_type === 'remote' || detectRemote(title, location);
        const rawType = Array.isArray(j.employment_type) ? j.employment_type[0] : j.employment_type;
        const applyUrl = j.absolute_url as string;
        return {
          source: 'gem',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          country_code: detectCountryCode(location),
          remote,
          remote_scope: remote ? 'remote' : 'onsite',
          remote_eligibility: detectRemoteEligibility(location, remote),
          job_type: sourceEmploymentType(title, rawType),
          seniority: detectSeniority(title),
          description: cleanAndTruncateDescription(j.content || j.content_plain, DESCRIPTION_STORE_CHARS),
          descriptionFull: cleanDescriptionForExtraction(j.content || j.content_plain),
          apply_url: applyUrl,
          source_url: applyUrl,
          salary_text: null,
          salary_min: null,
          salary_max: null,
          currency: null as any, // no pay in this feed; do not fabricate (see #997 adapter-honesty direction)
          salary_period: null as any,
          category: source.category || detectCategory(title, (j.departments || []).map((d) => d.name || '')),
          posted_at: normalizeDate(j.first_published_at || j.created_at),
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
      });
  }
}
