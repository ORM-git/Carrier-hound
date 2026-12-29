import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { isStubDescription } from './descriptionFetch';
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

// DRAFT, flag OFF. Eightfold public careers search (tenant-hosted PCSX API), confirmed live 2026-12-01 on nvidia.eightfold.ai:
//   GET https://{host}/api/pcsx/search?domain={domain}&query=&start={n}&num=10
//   -> { status, data:{ positions:[{id,displayJobId,name,locations[],standardizedLocations[],postedTs(seconds),creationTs,department,
//        workLocationOption,locationFlexibility,atsJobId,positionUrl}], count, ... } }
// SourceConfig.target = "{host}:{domain}", e.g. "nvidia.eightfold.ai:nvidia.com". The domain is tenant-specific and NOT always the host
// prefix (aexp.eightfold.ai with domain aexp.com answered an HTML page, so a wrong pair must be treated as a failure, not "0 jobs").
// robots.txt on the tenant allows /api/pcsx and /careers. Page size is capped at 10 server-side (num=50 still returns 10), so a
// 2,642-job board is 265 requests: run per-tenant at the polite 1 req/s pacing, and cap with MAX_PAGES.
// List only: no description in the search payload (checked 13 Dec 2026: the response carries no
// description field at all). The body is one request per posting at
//   GET https://{host}/api/pcsx/position_details?position_id={id}&domain={domain}  -> data.jobDescription (HTML)
// (3,930 / 3,393 / 8,205 chars on three sampled NVIDIA postings). The old comment here said that call
// "doubles the requests"; it does not - the list returns 10 postings per request and the detail returns
// one, so details multiply a board's requests by about eleven (2,642 postings: 265 list calls become
// 2,907). Costed on the actual backlog - 2,878 rows missing a body - that is ~48 minutes at the 1 req/s
// politeness floor, so the reason this is not fetched yet is the tenfold per-run cost, not the size.
const PAGE = 10;
const MAX_PAGES = 600; // 6,000 jobs ceiling per tenant; hitting it is recorded as an error page

export interface EightfoldPosition {
  id: number | string;
  displayJobId?: string;
  name: string;
  locations?: string[];
  standardizedLocations?: string[];
  postedTs?: number;
  creationTs?: number;
  department?: string;
  workLocationOption?: string; // observed: onsite
  positionUrl?: string;
}

/** Detail fetches per board per run. One posting per request, so the window is small and rotates. */
const DETAIL_CAP = 25;

export class EightfoldAdapter implements SourceAdapter {
  readonly type = 'eightfold';
  /** A stored body is reused instead of refetched; only rows without one are worth a detail request. */
  readonly preloadsKnownJobs = true;

  /**
   * Where this run's detail window starts. Without a rotating window a board always spends its budget on
   * the same first postings, so the tail never gets a body and the backlog looks static.
   */
  private windowStart(total: number): number {
    if (total <= DETAIL_CAP) return 0;
    return Math.floor(Date.now() / 3_600_000) % total;
  }

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const [hostRaw, domainRaw] = source.target.split(':');
    const host = (hostRaw || '').trim().toLowerCase();
    const domain = (domainRaw || '').trim().toLowerCase();
    if (!/^[a-z0-9-]+\.eightfold\.ai$/.test(host) || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
      throw new Error('eightfold: target must be "{tenant}.eightfold.ai:{domain}"');
    }
    const all: EightfoldPosition[] = [];
    let total: number | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      // Advance by what the server actually returned (it caps page size), not by a fixed step.
      const url = `https://${host}/api/pcsx/search?domain=${encodeURIComponent(domain)}&query=&start=${all.length}&num=${PAGE}`;
      const data = await politeFetchJson<{ status?: number; data?: { positions?: EightfoldPosition[]; count?: number } }>(url);
      if (!data || data.status !== 200 || !data.data || !Array.isArray(data.data.positions)) {
        const why = `eightfold ${host}: unexpected response on page ${page}`;
        ctx?.report?.pages.push({ index: page, status: 'error', httpStatus: null, jobsReturned: 0, error: why });
        throw new Error(why);
      }
      const items = data.data.positions;
      ctx?.report?.pages.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: items.length });
      if (typeof data.data.count === 'number') total = data.data.count;
      all.push(...items);
      if (items.length === 0 || (total !== null && all.length >= total)) break;
      if (page === MAX_PAGES - 1) ctx?.report?.pages.push({ index: page + 1, status: 'error', httpStatus: null, jobsReturned: 0, error: `page cap reached at ${MAX_PAGES} with a full page in hand: the board answered, the walk stopped` });
    }
    if (ctx?.report) ctx.report.reportedTotal = total;

    const companyName = source.name.replace(/\s*\(Eightfold\)$/i, '').trim();
    const slug = host.split('.')[0];
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    const window = this.windowStart(all.length);
    for (const p of all) {
      if (!p || p.id == null || !p.name) continue;
      const id = String(p.id);
      if (seen.has(id)) continue;
      seen.add(id);
      const title = cleanText(p.name);
      const locs = (p.locations && p.locations.length ? p.locations : p.standardizedLocations) || [];
      const location = cleanText(Array.from(new Set(locs)).join('; ') || 'Unspecified');
      const wl = (p.workLocationOption || '').toLowerCase();
      const remote = wl === 'remote' || detectRemote(title, location);
      const posted = typeof p.postedTs === 'number' ? new Date(p.postedTs * 1000) : null;
      const applyUrl = p.positionUrl ? `https://${host}${p.positionUrl}` : `https://${host}/careers/job/${id}`;

      // Body: reuse what is stored, otherwise one detail request for the postings inside this run's window.
      const storedBody = ctx?.knownJobs?.get(`${slug}-${id}`)?.description ?? null;
      let description: string | null = null;
      // Extraction-length body, declared beside `description` so the pushed row can carry it.
      let descriptionFull: string | null = null;
      if (!isStubDescription(storedBody)) {
        description = storedBody;
      } else {
        const inWindow =
          all.length <= DETAIL_CAP ||
          ((out.length - window + all.length) % all.length) < DETAIL_CAP;
        if (inWindow) {
          // One posting without a body must never fail its board: a detail that errors, times out or
          // answers something unexpected is a miss, and the row is written with no description.
          try {
            const detail = await politeFetchJson<{ data?: { jobDescription?: string } }>(
              `https://${host}/api/pcsx/position_details?position_id=${encodeURIComponent(id)}&domain=${encodeURIComponent(domain)}`
            );
            const body = detail?.data?.jobDescription;
            if (typeof body === 'string' && body.trim()) description = cleanAndTruncateDescription(body, DESCRIPTION_STORE_CHARS);
            descriptionFull = cleanDescriptionForExtraction(body);
          } catch {
            description = null;
          }
        }
      }
      out.push({
        source: 'eightfold',
        source_type: 'ats',
        source_job_id: `${slug}-${id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : wl === 'hybrid' ? 'hybrid' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, undefined),
        seniority: detectSeniority(title),
        description,
        descriptionFull,
        apply_url: applyUrl,
        source_url: applyUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(title, [p.department || '']),
        posted_at: posted && !isNaN(posted.getTime()) ? posted.toISOString() : null,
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
