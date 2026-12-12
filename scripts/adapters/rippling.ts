import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import {
  cleanText,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
} from '../utils/sanitizer';

// Rippling Job Board API v2 (documented at developer.rippling.com/documentation/job-board-api-v2):
//   GET https://ats.rippling.com/api/v2/board/{slug}/jobs?page=0&pageSize=100
//   -> { items:[{ id, name, url, department:{name,displayName}, locations:[{name,country,countryCode,state,stateCode,city,workplaceType}], language }],
//        page, pageSize, totalItems, totalPages }
// Shape confirmed live on 2026-12-01 against the "rippling" board. The list has NO description, date, pay or
// employment type. IMPORTANT: one job appears as one item PER LOCATION with the same id, so rows are merged by id
// (totalItems counts rows, not distinct jobs).
// The older v1 endpoint (api.rippling.com/platform/api/ats/v1/board/{slug}/jobs, bare array keyed by `uuid`) also answers
// but has less data (no workplaceType); this adapter uses v2 only.
const PAGE_SIZE = 100;
// The provider's own totalPages is the real bound; this is the backstop so a broken totalPages cannot spin
// the loop. 500 pages is 50,000 rows, and hitting it is reported as an error page.
const MAX_PAGES = 500;

export interface RipplingLocation {
  name?: string;
  country?: string;
  countryCode?: string;
  state?: string;
  stateCode?: string;
  city?: string;
  workplaceType?: string; // observed: ON_SITE; REMOTE / HYBRID expected (unconfirmed)
}
export interface RipplingItem {
  id: string;
  name: string;
  url?: string;
  department?: { name?: string; displayName?: string };
  locations?: RipplingLocation[];
  language?: string;
}
interface RipplingPage {
  items?: RipplingItem[];
  page?: number;
  pageSize?: number;
  totalItems?: number;
  totalPages?: number;
}

export class RipplingAdapter implements SourceAdapter {
  readonly type = 'rippling';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) throw new Error('rippling: bad slug');
    const rows: RipplingItem[] = [];
    let totalPages = 1;
    let reportedTotal: number | null = null;

    for (let page = 0; page < totalPages; page++) {
      if (page >= MAX_PAGES) {
        ctx?.report?.pages.push({ index: page, status: 'error', httpStatus: null, jobsReturned: 0 });
        break;
      }
      const url = `https://ats.rippling.com/api/v2/board/${encodeURIComponent(slug)}/jobs?page=${page}&pageSize=${PAGE_SIZE}`;
      const data = await politeFetchJson<RipplingPage>(url);
      const items = Array.isArray(data?.items) ? data.items : [];
      ctx?.report?.pages.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: items.length });
      rows.push(...items);
      if (typeof data?.totalPages === 'number') totalPages = data.totalPages;
      if (typeof data?.totalItems === 'number') reportedTotal = data.totalItems;
      if (items.length === 0) break;
    }
    if (ctx?.report) ctx.report.reportedTotal = reportedTotal; // rows (one per location), not distinct jobs

    // Merge per-location rows into one job per id.
    const byId = new Map<string, { item: RipplingItem; locs: RipplingLocation[] }>();
    for (const r of rows) {
      if (!r || !r.id || !r.name) continue;
      const cur = byId.get(r.id);
      if (cur) cur.locs.push(...(r.locations || []));
      else byId.set(r.id, { item: r, locs: [...(r.locations || [])] });
    }

    const companyName = source.name.replace(/\s*\(Rippling\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const out: NormalizedJob[] = [];
    for (const { item, locs } of byId.values()) {
      const names = Array.from(new Set(locs.map((l) => l.name).filter((x): x is string => !!x)));
      const title = cleanText(item.name);
      const location = cleanText(names.join('; ') || 'Unspecified');
      const types = new Set(locs.map((l) => (l.workplaceType || '').toUpperCase()));
      const allRemote = locs.length > 0 && locs.every((l) => (l.workplaceType || '').toUpperCase() === 'REMOTE');
      const remote = allRemote || detectRemote(title, location);
      const hybrid = types.has('HYBRID');
      const countryCodes = Array.from(new Set(locs.map((l) => l.countryCode).filter((x): x is string => !!x)));
      const applyUrl = item.url || `https://ats.rippling.com/${slug}/jobs/${item.id}`;
      out.push({
        source: 'rippling',
        source_type: 'ats',
        source_job_id: `${slug}-${item.id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: countryCodes.length === 1 ? countryCodes[0].toUpperCase() : detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : hybrid ? 'hybrid' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, undefined), // no employment type in the list
        seniority: detectSeniority(title),
        description: null,
        apply_url: applyUrl,
        source_url: applyUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(title, [item.department?.displayName || item.department?.name || '']),
        posted_at: null,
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
