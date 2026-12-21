import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { tenantAllows } from '../utils/tenant-robots';
import { cleanText, stripHtml, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';

// Softgarden career sites (https://{tenant}.softgarden.io/) are server-rendered Wicket pages. The root redirects to
// /{lang}/vacancies, which lists every vacancy on one page (the pager is client-side, so one GET per board):
//   <div class="matchElement" id="job_id_{id}"> date (dd.mm.yy), title link (../job/{id}/{slug}), category, audience, location items.
// target = "{tenant}" (the subdomain). robots.txt disallows /api/, /rest/, /apply/, /apply-choice*, /*/widgets/ and the HR/admin
// trees, none of which are read. Each tenant's own robots.txt is read once per process (2s lock) and a board is skipped when
// / or /{lang}/vacancies is disallowed. The job URL is built here from the tenant, id and slug; apply buttons are never followed.
export const SOFTGARDEN_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const SOFTGARDEN_INTERVAL_MS = 2000;
export const SOFTGARDEN_MAX_JOBS = 2000;

export interface SoftgardenRow { id: string; slug: string; title: string; date: string | null; location: string; category: string }

function isoFromDeDate(s: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  const iso = `${y}-${m[2]}-${m[1]}T00:00:00.000Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

// "(m/w/d)", "(w/m/d)", "(m/f/x)", "(m/w/d/x)", "(gn)" gender markers are noise in the display title.
export function cleanSoftgardenTitle(t: string): string {
  return cleanText(t.replace(/\s*[(\[]\s*(?:[mwdfx]\*?\s*[\/|]\s*){1,3}[mwdfx]\*?\s*[)\]]/gi, '').replace(/\s*[(\[]\s*gn\s*[)\]]/gi, '')).replace(/\s*[-–,]\s*$/, '').trim();
}

const UNSOLICITED = /initiativ|spontan|unsolicited|open application/i;

export function parseSoftgardenRows(html: string): SoftgardenRow[] {
  const rows: SoftgardenRow[] = [];
  const parts = html.split(/<div class="matchElement" id="job_id_/).slice(1);
  for (const part of parts) {
    const id = /^(\d+)"/.exec(part)?.[1];
    if (!id) continue;
    const a = /<a href="[^"]*\/job\/\d+\/([^"?]*)[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    if (!a) continue;
    const title = cleanSoftgardenTitle(stripHtml(a[2]));
    if (!title) continue;
    const date = /class="matchValue date">([^<]*)</.exec(part)?.[1] || '';
    const category = cleanText(stripHtml(/class="matchValue jobcategory">([^<]*)</.exec(part)?.[1] || ''));
    const locs: string[] = [];
    for (const m of part.matchAll(/class="location-view-item">([^<]*)</g)) {
      const l = cleanText(stripHtml(m[1]));
      if (l && !locs.includes(l)) locs.push(l);
    }
    rows.push({ id, slug: a[1], title, date: isoFromDeDate(date), location: locs.slice(0, 3).join(', '), category });
  }
  return rows;
}

export class SoftgardenAdapter implements SourceAdapter {
  readonly type = 'softgarden';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    if (!SOFTGARDEN_SLUG_RE.test(slug)) throw new Error('softgarden: target must be the tenant subdomain');
    const host = `${slug}.softgarden.io`;
    if (!(await tenantAllows(host, ['/', '/de/vacancies', '/en/vacancies'], SOFTGARDEN_INTERVAL_MS))) {
      throw new Error('softgarden: tenant robots.txt disallows the vacancy list, board skipped');
    }
    const html = await politeFetchText(`https://${host}/`, { rateLimitMs: SOFTGARDEN_INTERVAL_MS });
    const seen = new Map<string, SoftgardenRow>();
    for (const r of parseSoftgardenRows(html)) {
      if (UNSOLICITED.test(r.title) || seen.has(r.id)) continue;
      if (seen.size >= SOFTGARDEN_MAX_JOBS) break;
      seen.set(r.id, r);
    }
    if (ctx) ctx.report = { pages: [{ index: 0, status: 'ok', httpStatus: null, jobsReturned: seen.size }], reportedTotal: null };
    if (seen.size === 0) return [];

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    return [...seen.values()].map((j) => {
      const location = j.location || 'Unspecified';
      const remote = detectRemote(j.title, location);
      const url = `https://${host}/job/${j.id}${j.slug ? `/${j.slug}` : ''}`;
      return {
        source: 'softgarden',
        source_type: 'ats',
        source_job_id: `${slug}-${j.id}`,
        title: j.title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(j.title, undefined),
        seniority: detectSeniority(j.title),
        description: '',
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(j.title, []),
        posted_at: j.date as any,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
