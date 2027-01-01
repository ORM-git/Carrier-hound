import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { detailBudget, detailPriority, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, orderDetailCandidates, reusableStoredBody } from './descriptionFetch';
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
  normalizeDate,
} from '../utils/sanitizer';

// Oracle Cloud HCM (Recruiting Cloud) candidate-experience REST, confirmed live 2026-12-01 on jpmc.fa.oraclecloud.com:
//   GET https://{host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true&expand=requisitionList.secondaryLocations
//       &finder=findReqs;siteNumber={site},limit=100,offset={n}
//   -> { items:[{ TotalJobsCount, requisitionList:[{Id,Title,PostedDate(YYYY-MM-DD),PrimaryLocation,PrimaryLocationCountry(ISO2),
//        WorkplaceTypeCode,WorkplaceType,JobFamily,JobFunction,ContractType,JobSchedule,ShortDescriptionStr,secondaryLocations[]}] }], hasMore }
// SourceConfig.target = "{host}:{siteNumber}", e.g. "jpmc.fa.oraclecloud.com:CX_1001" (siteNumber is tenant-specific; read it from the
// candidate-experience URL /hcmUI/CandidateExperience/en/sites/{siteNumber}/).
// GOTCHAS found live: (1) without the `expand=requisitionList...` parameter requisitionList comes back EMPTY with HTTP 200 (looks like "0 jobs");
// (2) top-level hasMore is always false, so paging must use items[0].TotalJobsCount; (3) limit up to 100 works; (4) robots.txt: most tenant hosts return 404 (no rules); a few return a 403 WAF page, and those hosts are skipped, not worked around.
// Apply URL: https://{host}/hcmUI/CandidateExperience/en/sites/{site}/job/{Id} (returns 200).
const LIMIT = 100;
const MAX_PAGES = 100; // 10,000 jobs ceiling

export interface OracleReq {
  Id: string | number;
  Title: string;
  PostedDate?: string;
  PrimaryLocation?: string;
  PrimaryLocationCountry?: string;
  WorkplaceTypeCode?: string | null;
  WorkplaceType?: string | null;
  JobFamily?: string | null;
  JobFunction?: string | null;
  ContractType?: string | null;
  ShortDescriptionStr?: string | null;
  secondaryLocations?: { Name?: string }[];
  /** Returned only when `expand` asks for it. Carries the city when PrimaryLocation is country-only. */
  workLocation?: { TownOrCity?: string | null; Region1?: string | null; Country?: string | null }[];
}

export interface OracleRequisitionDetail {
  Id?: string | number;
  ExternalDescriptionStr?: string | null;
  ExternalQualificationsStr?: string | null;
  ExternalResponsibilitiesStr?: string | null;
}

/**
 * Locations for one requisition. PrimaryLocation is the source of truth when it names a city
 * ("Bengaluru, Karnataka, India"). Some tenants publish only the country there and put the city in
 * workLocation[].TownOrCity instead - verified live 2026-12-13 on Nokia's tenant
 * (fa-evmr-saasfaprod1, site CX_1): PrimaryLocation "India", workLocation[0].TownOrCity "Bangalore".
 * That city is only returned when `expand` asks for requisitionList.workLocation, so the fetch does.
 * A country-only primary keeps the country in the string ("Bangalore, India") rather than dropping it.
 */
export function oracleLocations(
  r: Pick<OracleReq, 'PrimaryLocation' | 'secondaryLocations' | 'workLocation'>
): string[] {
  const primary = cleanText(r.PrimaryLocation || '');
  const towns = Array.from(new Set((r.workLocation || []).map((w) => cleanText(w.TownOrCity || '')).filter(Boolean)));
  const secondary = (r.secondaryLocations || []).map((s) => s.Name).filter((x): x is string => !!x);
  const countryOnly = !!primary && !primary.includes(',');
  const locs = countryOnly && towns.length
    ? [...towns.map((t) => `${t}, ${primary}`), ...secondary]
    : [primary, ...secondary];
  return locs.filter((x): x is string => !!x);
}

export class OracleCloudAdapter implements SourceAdapter {
  readonly type = 'oracle';
  /** Detail fetches are one request per posting, so reuse whatever the pipeline already stored. */
  readonly preloadsKnownJobs = true;
  /** Bounded per board so a large board still finishes inside its budget and writes what it has. */
  maxDetailFetchesPerBoard = 50;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const startedAt = (ctx?.now ?? Date.now)();
    const [hostRaw, siteRaw] = source.target.split(':');
    const host = (hostRaw || '').trim().toLowerCase();
    const site = (siteRaw || '').trim();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.oraclecloud\.com$/.test(host) || !/^[A-Za-z0-9_]+$/.test(site)) {
      throw new Error('oracle: target must be "{host}.oraclecloud.com:{siteNumber}"');
    }
    const all: OracleReq[] = [];
    let total: number | null = null;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url =
        `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitions?onlyData=true` +
        `&expand=requisitionList.secondaryLocations,requisitionList.workLocation&finder=findReqs;siteNumber=${site},limit=${LIMIT},offset=${page * LIMIT}`;
      const data = await politeFetchJson<{ items?: { TotalJobsCount?: number; requisitionList?: OracleReq[] }[] }>(url);
      const it = data?.items?.[0];
      if (!it || !Array.isArray(it.requisitionList)) {
        const why = `oracle ${host}: unexpected response on page ${page}`;
        ctx?.report?.pages.push({ index: page, status: 'error', httpStatus: null, jobsReturned: 0, error: why });
        throw new Error(why);
      }
      ctx?.report?.pages.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: it.requisitionList.length });
      if (typeof it.TotalJobsCount === 'number') total = it.TotalJobsCount;
      all.push(...it.requisitionList);
      if (it.requisitionList.length === 0 || (total !== null && all.length >= total)) break;
    }
    if (ctx?.report) ctx.report.reportedTotal = total;
    // A zero-job answer with a reported total above zero would be an expand/site error: never read it as an empty board.
    if (all.length === 0 && (total ?? 0) > 0) throw new Error(`oracle ${host}: total ${total} but no requisitions returned`);

    const companyName = source.name.replace(/\s*\(Oracle\)$/i, '').trim();
    const slug = `${host.split('.')[0]}-${site.toLowerCase()}`;
    const nowIso = new Date().toISOString();

    // The requisition list carries only ShortDescriptionStr, a ~129-char snippet. The full posting is
    // one request per requisition at recruitingCEJobRequisitionDetails/{Id} (verified 13 Dec 2026:
    // ExternalDescriptionStr 3,401 chars plus Qualifications and Responsibilities). Only requisitions
    // the pipeline has never seen are fetched here; stored rows without a real body are backlog for
    // the backfill, so the hourly shard never turns 39k stubs into 39k requests.
    const budget = detailBudget(ctx, startedAt);
    const stats = emptyDetailStats();
    const fullDescriptionById = new Map<string, string>();
    const extractionBodyById = new Map<string, string>();
    // New first, then rows we hold without a usable body, then refreshes: the budget is finite and the classes are
    // not equally valuable (23 Dec 2026).
    const ordered = orderDetailCandidates(all, (r) => detailPriority(r && r.Id != null ? ctx?.knownJobs?.get(`${slug}-${String(r.Id)}`) : null));
    for (const r of ordered) {
      if (!r || r.Id == null || !r.Title) continue;
      const id = String(r.Id);
      const known = ctx?.knownJobs?.get(`${slug}-${id}`);
      // A usable stored body is the only thing reuse can serve. A stub falls through to the budget check:
      // it used to be counted as backlog and skipped, which is why nothing ever reached those rows.
      if (reusableStoredBody(known)) {
        stats.reused++;
        continue;
      }
      if (known) stats.backlog++;
      if (stats.fetched >= this.maxDetailFetchesPerBoard || budget.now() >= budget.deadline) {
        stats.deferred++;
        continue;
      }
      stats.fetched++;
      try {
        const detail = await politeFetchJson<OracleRequisitionDetail>(
          `https://${host}/hcmRestApi/resources/latest/recruitingCEJobRequisitionDetails/${encodeURIComponent(id)}?onlyData=true`
        );
        const body = [detail?.ExternalDescriptionStr, detail?.ExternalQualificationsStr, detail?.ExternalResponsibilitiesStr]
          .filter((x): x is string => !!x && !!x.trim())
          .join('\n\n');
        const desc = cleanAndTruncateDescription(body, DESCRIPTION_STORE_CHARS);
        if (desc) fullDescriptionById.set(id, desc);
        noteDescriptionResult(ctx, `${slug}-${id}`, { text: desc });
        const descFull = cleanDescriptionForExtraction(body);
        if (descFull) extractionBodyById.set(id, descFull);
      } catch {
        // A failed detail leaves the row with its list snippet; the backfill picks it up later.
        noteDescriptionResult(ctx, `${slug}-${id}`, 'failed');
      }
    }
    logDetailPass(source.name, stats);
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const r of all) {
      if (!r || r.Id == null || !r.Title) continue;
      const id = String(r.Id);
      if (seen.has(id)) continue;
      seen.add(id);
      const title = cleanText(r.Title);
      const locs = oracleLocations(r);
      const location = cleanText(Array.from(new Set(locs)).join('; ') || 'Unspecified');
      const wt = (r.WorkplaceTypeCode || r.WorkplaceType || '').toUpperCase();
      const remote = wt === 'REMOTE' || detectRemote(title, location);
      const applyUrl = `https://${host}/hcmUI/CandidateExperience/en/sites/${site}/job/${id}`;
      out.push({
        source: 'oracle',
        source_type: 'ats',
        source_job_id: `${slug}-${id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: r.PrimaryLocationCountry ? r.PrimaryLocationCountry.toUpperCase() : detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : wt === 'HYBRID' ? 'hybrid' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, r.ContractType || undefined),
        seniority: detectSeniority(title),
        description:
          fullDescriptionById.get(id) || cleanAndTruncateDescription(r.ShortDescriptionStr || undefined, 1500),
        descriptionFull: extractionBodyById.get(id) ?? null, // full body when fetched; the list snippet is only a fallback and is treated as missing on the next run
        apply_url: applyUrl,
        source_url: applyUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(title, [r.JobFamily || '', r.JobFunction || '']),
        posted_at: normalizeDate(r.PostedDate),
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
