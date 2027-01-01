import { SourceAdapter, FetchContext } from './types';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { detailBudget, detailPriority, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, orderDetailCandidates, reusableStoredBody } from './descriptionFetch';
import {
  DESCRIPTION_STORE_CHARS,
  normalizeDate,
  cleanText,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
} from '../utils/sanitizer';
import { placePart } from '../utils/placePart';

interface BambooHRJob {
  id?: string | number;
  jobOpeningId?: string | number;
  jobOpeningName?: string;
  title?: string;
  // Real /careers/list rows (verified from public write-ups, see scripts test section 13): `location` is the display pair
  // {city,state}; `atsLocation` is the structured record {country,state,province,city}. Usually one of the two is populated.
  location?: {
    city?: string | null;
    state?: string | null;
    country?: string | null;
  } | null;
  atsLocation?: {
    city?: string | null;
    state?: string | null;
    province?: string | null;
    country?: string | null;
  } | null;
  departmentLabel?: string | null;
  employmentStatusLabel?: string | null;
  locationType?: string;
  isRemote?: boolean;
  department?: string;
  createdDate?: string;
  description?: string;
}

interface BambooHRResponse {
  meta?: { totalCount?: number };
  result?: BambooHRJob[];
  jobs?: BambooHRJob[];
}

export class BambooHRAdapter implements SourceAdapter {
  readonly type = 'bamboohr';
  /** Detail fetches are one request per posting, so reuse whatever the pipeline already stored. */
  readonly preloadsKnownJobs = true;
  /** Bounded per board so a large board still finishes inside its budget and writes what it has. */
  maxDetailFetchesPerBoard = 50;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const startedAt = (ctx?.now ?? Date.now)();
    const url = `https://${slug}.bamboohr.com/careers/list`;
    const data = await politeFetchJson<BambooHRResponse | BambooHRJob[]>(url);

    if (!data) return [];

    const rawList: BambooHRJob[] = Array.isArray(data)
      ? data
      : Array.isArray(data.result)
      ? data.result
      : Array.isArray(data.jobs)
      ? data.jobs
      : [];

    if (ctx?.report) {
      const total = !Array.isArray(data) && typeof data.meta?.totalCount === 'number' ? data.meta.totalCount : null;
      ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rawList.length });
      ctx.report.reportedTotal = total; // provider-reported (meta.totalCount); null when absent
    }

    const companyName = source.name.replace(/\s*\(BambooHR\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    // The list endpoint carries no description field at all. The body is one request per posting at
    // /careers/{id}/detail -> result.jobOpening.description (HTML, 2,924 chars on the board probed
    // 13 Dec 2026).
    //
    // The same response carries `jobOpening.datePosted` ("2026-01-07" on bakerave, 13 Dec 2026), and the
    // list carries no date at all - not even `createdDate`, which is why 39,086 bamboohr rows are stored
    // with posted_at = null and sort to the tail of every newest-first feed (and drop out of the
    // `posted_at.gte(...)` widening window in jobs/recommended entirely). So the detail pass stores the
    // date too. Only postings the pipeline has never seen are fetched here: a row already stored
    // without a body is backlog, and the backfill owns that. Retrying backlog in the hourly shard is
    // how 38k missing rows would become 38k requests inside one day's fires.
    const budget = detailBudget(ctx, startedAt);
    const stats = emptyDetailStats();
    const descriptionById = new Map<string, string>();
    const descriptionFullById = new Map<string, string>();
    const postedAtById = new Map<string, string>();
    // New jobs first, then rows we hold without a usable body, then the optional refreshes: the budget is finite and
    // a deferred new job is a row the feed has never seen, while a deferred refresh costs nothing (23 Dec 2026).
    const ordered = orderDetailCandidates(rawList, (j) => detailPriority(ctx?.knownJobs?.get(`${slug}-${String(j.id || j.jobOpeningId || '')}`)));
    for (const j of ordered) {
      const jobId = String(j.id || j.jobOpeningId || '');
      if (!jobId) continue;
      const known = ctx?.knownJobs?.get(`${slug}-${jobId}`);
      // A stored row with a usable body is the only case reuse can serve. A stored row whose body is a stub is work:
      // it used to be counted as backlog and skipped, which is why 16.0% of the corpus has no description and no run
      // ever reached it. It falls through to the budget check below, so it is fetched only when there is room.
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
        const detail = await politeFetchJson<{
          result?: { jobOpening?: { description?: string | null; datePosted?: string | null } };
        }>(`https://${slug}.bamboohr.com/careers/${jobId}/detail`);
        const opening = detail?.result?.jobOpening;
        const desc = cleanAndTruncateDescription(opening?.description, DESCRIPTION_STORE_CHARS);
        if (desc) descriptionById.set(jobId, desc);
        noteDescriptionResult(ctx, `${slug}-${jobId}`, { text: desc });
        const descFull = cleanDescriptionForExtraction(opening?.description);
        if (descFull) descriptionFullById.set(jobId, descFull);
        const postedAt = normalizeDate(opening?.datePosted);
        if (postedAt) postedAtById.set(jobId, postedAt);
      } catch {
        // A failed detail leaves the row without a body; the backfill picks it up. Never fails the board.
        noteDescriptionResult(ctx, `${slug}-${jobId}`, 'failed');
      }
    }
    // The ids whose body cost a request of its own, so the pipeline can count the ones that never landed.
    // The report carries the same id the row will be written under, so the pipeline can compare it with what it
    // wrote without knowing this adapter's key shape.
    if (ctx?.report) ctx.report.detailFetchedIds = Array.from(descriptionById.keys()).map((jobId) => `${slug}-${jobId}`);
    logDetailPass(source.name, stats);

    return rawList
      .filter((j) => j && (j.jobOpeningName || j.title) && (j.id || j.jobOpeningId))
      .map((j): NormalizedJob => {
        const jobId = String(j.id || j.jobOpeningId);
        const title = cleanText(j.jobOpeningName || j.title || '');
        const locParts = [placePart(j.location?.city), placePart(j.location?.state), placePart(j.location?.country)].filter((p): p is string => Boolean(p));
        if (locParts.length === 0) {
          locParts.push(...[placePart(j.atsLocation?.city), placePart(j.atsLocation?.state) || placePart(j.atsLocation?.province), placePart(j.atsLocation?.country)].filter((p): p is string => Boolean(p)));
        }
        const location = cleanText(locParts.join(', ') || 'Unspecified');
        const remote = Boolean(j.isRemote) || j.locationType === 'remote' || detectRemote(title, location);
        const countryCode = detectCountryCode(location);
        const applyUrl = `https://${slug}.bamboohr.com/careers/${jobId}`;

        return {
          source: 'bamboohr',
          source_type: 'ats',
          source_job_id: `${slug}-${jobId}`,
          title,
          company: companyName,
          company_slug: slug,
          location,
          country_code: countryCode,
          remote,
          remote_scope: remote ? 'remote' : 'onsite',
          remote_eligibility: detectRemoteEligibility(location, remote),
          job_type: sourceEmploymentType(title, j.employmentStatusLabel),
          seniority: detectSeniority(title),
          description: descriptionById.get(jobId) || null,
          descriptionFull: descriptionFullById.get(jobId) || null,
          apply_url: applyUrl,
          source_url: `https://${slug}.bamboohr.com/careers`,
          category: source.category || detectCategory(title, [j.departmentLabel || '']),
          category_source: source.category ? 'source' : 'rules',
          posted_at: postedAtById.get(jobId) ?? normalizeDate(j.createdDate),
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          is_active: true,
        };
      });
  }
}
