import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { DESCRIPTION_STORE_CHARS, cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate } from '../utils/sanitizer';

// greytHR careers portal. Public and unauthenticated, but it answers only to POST: GET on the same path is 405.
// GET https://{tenant}.greythr.com/hire/api/career/published_jobs/  -> 405
// POST https://{tenant}.greythr.com/hire/api/career/published_jobs/ with `{}` -> {"data": [ ... ]}, whole board, no paging
// (greytip, checked live 2026-12-13: 32 rows in one 180KB response).
// Dates: published_on_career_page is when the posting went live on the portal, created_at when the requisition row
// was created. Both are real timestamps from the provider, so posted_at prefers the career-page date and falls back
// to created_at. `locations` are internal ids ("4"), not names, and the payload carries no id-to-name map: the
// company-details endpoint returns the name and logo only. Location therefore reads Unspecified unless a map is
// supplied later, and country detection falls back to the posting text.
// SourceConfig.target = "{tenant}" (a ".greythr.com" suffix is accepted).
// robots.txt: the portal path is public and unauthenticated; keep one request per board.
export interface GreythrJob {
  id: string;
  title: string;
  slug?: string;
  req_id?: string;
  created_at?: string;
  published_on_career_page?: string;
  description?: string;
  apply_url?: string;
  locations?: string[];
  job_type?: string;
  is_remote?: boolean;
  min_exp?: number;
  max_exp?: number;
  designation?: string | null;
}

export class GreythrAdapter implements SourceAdapter {
  readonly type = 'greythr';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const tenant = (source.target || '').trim().toLowerCase().replace(/\.greythr\.com$/, '');
    if (!/^[a-z0-9-]+$/.test(tenant)) {
      throw new Error('greythr: target must be "{tenant}"');
    }
    const payload = await politeFetchJson<{ data?: GreythrJob[] }>(
      `https://${tenant}.greythr.com/hire/api/career/published_jobs/`,
      { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json', Accept: 'application/json' } },
    );
    const data = Array.isArray(payload?.data) ? payload.data : null;
    if (!data) throw new Error('greythr: response has no data array');
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: data.length });

    const companyName = source.name.replace(/\s*\(greythr\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const j of data) {
      if (!j || !j.id || !j.title) continue;
      const id = String(j.id);
      if (seen.has(id)) throw new Error(`greythr: duplicate job id ${id}`);
      seen.add(id);
      const title = cleanText(j.title);
      const location = 'Unspecified'; // ids only; see the header note
      const remote = Boolean(j.is_remote) || detectRemote(title, location);
      const url = j.apply_url || `https://${tenant}.greythr.com/hire/jobs/${j.slug || id}`;
      out.push({
        source: 'greythr',
        source_type: 'ats',
        source_job_id: `${tenant}-${id}`,
        title,
        company: companyName,
        company_slug: tenant,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, j.job_type),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(j.description, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(j.description),
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: null as any,
        salary_period: null as any,
        category: source.category || detectCategory(title, [j.designation || '']),
        posted_at: normalizeDate(j.published_on_career_page || j.created_at),
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      });
    }
    return out;
  }
}
