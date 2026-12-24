import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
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
} from '../utils/sanitizer';

// Pinpoint public postings feed: GET https://{slug}.pinpointhq.com/postings.json -> { data: [ ...postings ] }
// Shape confirmed live on 2026-12-01 against cfra (5 postings) and infor (238 postings). No pagination and no
// provider total were observed, so the report carries the returned count only (reportedTotal stays null).
// The feed has NO posted date. Pay is stated only when compensation_visible is true; observed 0 of 238 on infor.
export interface PinpointPosting {
  id: string;
  title: string;
  url?: string;
  path?: string;
  description?: string | null;
  employment_type?: string | null;
  employment_type_text?: string | null;
  workplace_type?: string | null; // observed: onsite | hybrid | remote
  compensation_visible?: boolean;
  compensation_minimum?: number | null;
  compensation_maximum?: number | null;
  compensation_currency?: string | null;
  compensation_frequency?: string | null; // observed: year
  compensation?: string | null;
  job?: { department?: { name?: string | null } | null } | null;
  location?: { name?: string | null; city?: string | null; province?: string | null } | null;
}

const PERIODS: Record<string, 'yearly' | 'monthly' | 'hourly'> = { year: 'yearly', month: 'monthly', hour: 'hourly' };

export class PinpointAdapter implements SourceAdapter {
  readonly type = 'pinpoint';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const t = source.target.trim().toLowerCase();
    const host = t.includes('.') ? t : `${t}.pinpointhq.com`;
    if (!/^[a-z0-9-]+\.pinpointhq\.com$/.test(host)) throw new Error('pinpoint: bad host');
    const slug = host.split('.')[0];
    const data = await politeFetchJson<{ data?: PinpointPosting[] }>(`https://${host}/postings.json`);
    // An HTML or shape-changed response must not look like "0 jobs".
    if (!data || !Array.isArray(data.data)) throw new Error('pinpoint: unexpected response shape (no data array)');
    const rows = data.data;
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rows.length });

    const companyName = source.name.replace(/\s*\(Pinpoint\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    return rows
      .filter((j) => j && j.title && j.id)
      .map((j): NormalizedJob => {
        const title = cleanText(j.title);
        const loc = j.location || {};
        const location = cleanText(
          [loc.city, loc.province].filter((p, i, a) => p && a.indexOf(p) === i).join(', ') || loc.name || 'Unspecified'
        );
        const wt = (j.workplace_type || '').toLowerCase();
        const remote = wt === 'remote' || (wt === '' && detectRemote(title, location));
        const remoteScope: 'remote' | 'hybrid' | 'onsite' = wt === 'remote' ? 'remote' : wt === 'hybrid' ? 'hybrid' : wt === 'onsite' ? 'onsite' : remote ? 'remote' : 'onsite';
        const applyUrl = j.url || (j.path ? `https://${host}${j.path}` : `https://${host}/`);
        const stated = j.compensation_visible === true;
        const period = stated && j.compensation_frequency ? PERIODS[j.compensation_frequency.toLowerCase()] : undefined;
        return {
          source: 'pinpoint',
          source_type: 'ats',
          source_job_id: `${slug}-${j.id}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          country_code: detectCountryCode(location),
          remote,
          remote_scope: remoteScope,
          remote_eligibility: detectRemoteEligibility(location, remote),
          job_type: sourceEmploymentType(title, j.employment_type_text ?? j.employment_type),
          seniority: detectSeniority(title),
          description: cleanAndTruncateDescription(j.description, DESCRIPTION_STORE_CHARS),
          descriptionFull: cleanDescriptionForExtraction(j.description),
          apply_url: applyUrl,
          source_url: applyUrl,
          salary_text: stated ? j.compensation || null : null,
          salary_min: stated ? j.compensation_minimum ?? null : null,
          salary_max: stated ? j.compensation_maximum ?? null : null,
          ...(stated && j.compensation_currency ? { currency: j.compensation_currency.toUpperCase() } : {}),
          ...(period ? { salary_period: period, salary_period_stated: true } : {}),
          category: source.category || detectCategory(title, [j.job?.department?.name || '']),
          posted_at: null,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
      });
  }
}
