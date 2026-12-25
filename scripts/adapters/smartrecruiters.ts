import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext, KnownJob } from './types';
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
  parseSalary,
  formatSalary,
  formatSalaryUnlessUnknown,
} from '../utils/sanitizer';
import { placePart } from '../utils/placePart';

export interface SmartRecruitersJob {
  id: string;
  name: string;
  uuid?: string;
  refNumber?: string;
  company?: {
    name?: string;
    identifier?: string;
  };
  location?: {
    city?: string;
    region?: string;
    country?: string;
    remote?: boolean;
    hybrid?: boolean;
    fullLocation?: string;
  };
  typeOfEmployment?: {
    id?: string;
    label?: string;
  };
  experienceLevel?: {
    id?: string;
    label?: string;
  };
  releasedDate?: string;
  creator?: {
    name?: string;
  };
  function?: {
    id?: string;
    label?: string;
  };
  department?: {
    id?: string;
    label?: string;
  };
  ref?: string;
}

export interface SmartRecruitersResponse {
  totalFound?: number;
  offset?: number;
  limit?: number;
  content?: SmartRecruitersJob[];
}

export interface SmartRecruitersCompensation {
  min?: number | null;
  max?: number | null;
  currency?: string | null;
  period?: string | null; // e.g. "YEARLY", "MONTHLY", "HOURLY"
}

export interface SmartRecruitersPostingDetail {
  id: string;
  name?: string;
  postingUrl?: string;
  applyUrl?: string;
  jobAd?: {
    sections?: {
      companyDescription?: { title?: string; text?: string };
      jobDescription?: { title?: string; text?: string };
      qualifications?: { title?: string; text?: string };
      additionalInformation?: { title?: string; text?: string };
    };
  };
  compensation?: SmartRecruitersCompensation;
  location?: {
    city?: string;
    region?: string;
    country?: string;
    remote?: boolean;
    hybrid?: boolean;
    fullLocation?: string;
  };
}

/**
 * In-memory bounded LRU-style cache for SmartRecruiters posting details.
 * Prevents redundant detail fetches across pagination, dry-plan, and audit sweeps.
 */
const DETAIL_CACHE = new Map<string, SmartRecruitersPostingDetail>();
const MAX_CACHE_ENTRIES = 1000;

function getCachedDetail(cacheKey: string): SmartRecruitersPostingDetail | undefined {
  return DETAIL_CACHE.get(cacheKey);
}

function setCachedDetail(cacheKey: string, detail: SmartRecruitersPostingDetail): void {
  if (DETAIL_CACHE.size >= MAX_CACHE_ENTRIES) {
    const firstKey = DETAIL_CACHE.keys().next().value;
    if (firstKey) DETAIL_CACHE.delete(firstKey);
  }
  DETAIL_CACHE.set(cacheKey, detail);
}

export class SmartRecruitersAdapter implements SourceAdapter {
  readonly type = 'smartrecruiters';
  /** Detail fetches are the expensive half, so this adapter reuses what the pipeline already stored. */
  readonly preloadsKnownJobs = true;

  /**
   * Maximum detailed posting lookups per board run to stay bounded within request budgets.
   * Jobs beyond this bound gracefully fall back to list metadata and verified job link.
   */
  maxDetailFetchesPerBoard: number = 50;

  /**
   * Absolute page ceiling for one board. Reaching it is reported as an error page, never as a complete board.
   * A test injects a small value to drive the truncation path without 500 mocked requests.
   */
  pageCeiling: number = 500;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    // Detail fetching is one request per posting, paced at one per second per domain and shared with
    // every other board queued on that host, so a board's wall clock is mostly queue time. Being
    // killed at the per-source timeout writes nothing: that is how 141 boards contributed zero jobs.
    // These deadlines make the adapter finish first and hand over what it has.
    const now = ctx?.now ?? Date.now;
    const startedAt = now();
    const budgetMs = Math.max(5_000, ctx?.timeoutMs ?? 60_000);
    const detailDeadline = startedAt + budgetMs * 0.6;
    const hardDeadline = startedAt + budgetMs * 0.9;
    const limit = 100;
    let offset = 0;
    let totalFound: number | null = null;
    const allListJobs: SmartRecruitersJob[] = [];
    // Pages are derived from the provider's own totalFound, plus one page to confirm the end. The ceiling is a
    // safety net, not a paging budget: at a flat 50 pages every board over 5,000 postings came back silently
    // short (measured 15 Dec 2026: AccorHotel reports 5,554, Bosch Group 5,097). A board that reaches the
    // ceiling is reported as an error page, so health sees the truncation instead of completeness quietly
    // declining to certify.
    let maxPages = this.pageCeiling;
    let pageCount = 0;
    const pageLog: { index: number; status: 'ok'; httpStatus: null; jobsReturned: number }[] = [];
    let reachedTotal = false;
    let pagingConsistent = true; // false if any page echoed a different offset than requested

    // Paginate through listings using offset and totalFound
    while (pageCount < maxPages && now() < hardDeadline) {
      pageCount++;
      const listUrl = `https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=${limit}&offset=${offset}`;
      const data = await politeFetchJson<SmartRecruitersResponse>(listUrl);

      if (!data || !Array.isArray(data.content) || data.content.length === 0) {
        break;
      }

      if (typeof data.offset === 'number' && data.offset !== offset) pagingConsistent = false;
      allListJobs.push(...data.content);
      pageLog.push({ index: pageLog.length, status: 'ok', httpStatus: null, jobsReturned: data.content.length });

      if (typeof data.totalFound === 'number') {
        totalFound = data.totalFound;
        // One page past the count confirms the end without trusting a short page alone.
        maxPages = Math.min(this.pageCeiling, Math.max(1, Math.ceil(totalFound / limit) + 1));
      }

      offset += data.content.length;

      // Stop condition: collected all postings according to totalFound or received partial page
      if (totalFound != null && allListJobs.length >= totalFound) {
        reachedTotal = true;
        break;
      }
      if (data.content.length < limit) {
        break;
      }
    }

    // Stopped at the ceiling with rows still unread: an error page, so the run says "truncated" rather than
    // coming back short and looking complete.
    if (totalFound != null && allListJobs.length < totalFound && pageCount >= maxPages) {
      // Production hands the adapter a context with no report, so it is created here. Without this the run
      // would fall back to one aggregate OK page and the truncation would never be recorded.
      if (ctx) {
        ctx.report = {
          pages: [...pageLog, { index: pageCount, status: 'error', httpStatus: null, jobsReturned: 0 }],
          reportedTotal: totalFound,
        };
      }
    }

    if (allListJobs.length === 0) {
      return [];
    }

    // Row 78: report only when the loop ended because every posting the provider counted was collected
    // (paging stopped by the page cap, a short page or an empty page is NOT evidence of completeness).
    // Count equality alone can hide a duplicate plus an omission (offset paging is not a snapshot), so the
    // posting ids must also be present and unique. Residual limit: if the board changes between page
    // requests, a removed posting replaced by a new one still passes; completeness is "per this paging pass".
    const idsPresentAndUnique =
      allListJobs.every((j) => j && typeof j.id === 'string' && j.id.length > 0) &&
      new Set(allListJobs.map((j) => j.id)).size === allListJobs.length;
    if (ctx && reachedTotal && pagingConsistent && idsPresentAndUnique && totalFound != null && Number.isInteger(totalFound) && totalFound === allListJobs.length) {
      ctx.report = { pages: pageLog, reportedTotal: totalFound };
    }

    const companyName = source.name.replace(/\s*\(SmartRecruiters\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    const validJobs = allListJobs.filter((j) => j && j.name && j.id);

    // Bounded cached detail fetching, with two rules that keep the board inside its budget:
    //   1. never fetch a detail we already hold: the pipeline passes what it stored last run;
    //   2. stop starting new ones once the board is 60% through its budget, and return what we have.
    let detailFetchesCount = 0;
    let detailReused = 0;
    let detailDeferred = 0;
    // Postings the per-board cap skipped. They used to `continue` without being counted anywhere, so the only number
    // that could see them was the drain's "came back with no body at the source" - a fact about our cap printed as a
    // fact about the source. 24 Dec 2026: 1,532 of the newest 5,000 textless rows were this source.
    let detailSkippedByCap = 0;
    const detailMap = new Map<string, SmartRecruitersPostingDetail>();
    const storedMap = new Map<string, KnownJob>();

    for (let idx = 0; idx < validJobs.length; idx++) {
      const j = validJobs[idx];
      const cacheKey = `${slug}:${j.id}`;
      const cached = getCachedDetail(cacheKey);
      if (cached) {
        detailMap.set(j.id, cached);
        continue;
      }
      const stored = ctx?.knownJobs?.get(`${slug}-${j.id}`);
      // A stored row is only "a detail we already have" when its description is not the list-only
      // stub this adapter used to write when it ran out of budget ("<title> at <company>", the shape
      // 30,289 rows still carry). That stub is treated as missing so those rows get a real body.
      const listStub = `${cleanText(j.name)} at ${companyName}`;
      if (stored && stored.description && stored.description.trim().length > 0 && stored.description !== listStub) {
        storedMap.set(j.id, stored);
        detailReused++;
        continue;
      }
      if (detailFetchesCount >= this.maxDetailFetchesPerBoard) {
        detailSkippedByCap++;
        continue;
      }
      if (now() >= detailDeadline) {
        detailDeferred = validJobs.length - idx;
        break;
      }
      detailFetchesCount++;
      try {
        const detailUrl = `https://api.smartrecruiters.com/v1/companies/${slug}/postings/${j.id}`;
        const detail = await politeFetchJson<SmartRecruitersPostingDetail>(detailUrl);
        if (detail && detail.id) {
          setCachedDetail(cacheKey, detail);
          detailMap.set(j.id, detail);
        }
      } catch {
        // Graceful fallback: detail fetch failure leaves detailMap empty for this job
      }
    }

    if (detailReused || detailDeferred || detailSkippedByCap) {
      console.log(
        `   ⏱ [Detail Budget] ${slug}: ${detailFetchesCount} fetched, ${detailReused} reused from storage, ` +
          `${detailDeferred} left for the next run by the budget, ${detailSkippedByCap} skipped by the ` +
          `${this.maxDetailFetchesPerBoard}-per-board cap.`
      );
    }

    // Tell the drain what WE skipped, so its "no body at the source" line stops carrying our cap. The two causes are
    // reported as one count with the proximate reason: a posting the budget deadline stopped and a posting the cap
    // stopped are both "not consulted this run", and neither is the source being silent.
    if (ctx) {
      const skipped = detailDeferred + detailSkippedByCap;
      if (skipped > 0) {
        ctx.report = {
          ...(ctx.report ?? { pages: pageLog, reportedTotal: totalFound }),
          unfetched: { count: skipped, reason: detailDeferred > 0 ? 'budget' : 'cap' },
        };
      }
    }

    return validJobs.map((j): NormalizedJob => {
      const title = cleanText(j.name);
      const detail = detailMap.get(j.id);

      // Location resolution: detail takes precedence if richer
      const locObj = detail?.location || j.location;
      const locParts = [placePart(locObj?.city), placePart(locObj?.region), placePart(locObj?.country)].filter((p): p is string => Boolean(p));
      const location = locParts.length > 0 ? cleanText(locParts.join(', ')) : 'Unspecified';

      // Workplace / Remote detection
      const isHybrid = Boolean(locObj?.hybrid);
      const isRemote = Boolean(locObj?.remote);
      let remote = false;
      let remoteScope: 'remote' | 'hybrid' | 'onsite' = 'onsite';

      if (isHybrid) {
        remote = false;
        remoteScope = 'hybrid';
      } else if (isRemote) {
        remote = true;
        remoteScope = 'remote';
      } else {
        remote = detectRemote(title, location);
        remoteScope = remote ? 'remote' : 'onsite';
      }

      const jobType = sourceEmploymentType(title, j.typeOfEmployment?.label);
      const postedAt = normalizeDate(j.releasedDate);
      // Prefer the board's FUNCTION over its DEPARTMENT: a function is the discipline the role belongs to
      // ("Engineering"), while a department is the org unit that owns it ("Strategy and Marketing - 003" at Coface,
      // which put a Software Engineer in marketing). Department stays as the fallback for boards that send only that.
      const category =
        source.category ||
        detectCategory(title, [j.function?.label || j.department?.label || '']);
      const category_source = source.category ? 'source' : 'rules';
      const seniority = detectSeniority(title);
      const countryCode = locObj?.country ? locObj.country.toUpperCase() : detectCountryCode(location);
      const remoteEligibility = detectRemoteEligibility(location, remote);

      // Apply URL & Source URL: prefer documented employer applyUrl and postingUrl
      const fallbackUrl = `https://jobs.smartrecruiters.com/${slug}/${j.id}`;
      const applyUrl = detail?.applyUrl || detail?.postingUrl || fallbackUrl;
      const sourceUrl = detail?.postingUrl || detail?.applyUrl || fallbackUrl;

      // Real description from jobAd sections
      let description: string | null;
      // The extraction-length body: declared in the same scope as `description` so the returned job can carry it.
      let descriptionFull: string | null = null;
      if (detail?.jobAd?.sections) {
        const sec = detail.jobAd.sections;
        const sectionsText = [
          sec.companyDescription?.text,
          sec.jobDescription?.text,
          sec.qualifications?.text,
          sec.additionalInformation?.text,
        ].filter(Boolean).join('\n\n');
        // No sections means no body: store none. "Title at Company" is not a description - it passed
        // every 60-character body gate downstream, so 30,289 active rows looked described (measured
        // 20 Dec 2026) and the scorer refused them for a requirement they never carried.
        description = sectionsText ? cleanAndTruncateDescription(sectionsText, DESCRIPTION_STORE_CHARS) : null;
        descriptionFull = sectionsText ? cleanDescriptionForExtraction(sectionsText) : null;
      } else {
        description = null;
      }

      // Structured salary extraction
      let salaryText: string | null = null;
      let salaryMin: number | null = null;
      let salaryMax: number | null = null;
      let currency: string | undefined = undefined;
      let salaryPeriod: 'yearly' | 'monthly' | 'hourly' | undefined = undefined;
      let salaryPeriodStated = false;

      if (detail?.compensation && typeof detail.compensation === 'object') {
        const rawComp = detail.compensation;
        const minVal = typeof rawComp.min === 'number' && rawComp.min > 0 ? Math.round(rawComp.min) : null;
        const maxVal = typeof rawComp.max === 'number' && rawComp.max > 0 ? Math.round(rawComp.max) : null;

        if (minVal != null || maxVal != null) {
          salaryMin = minVal;
          salaryMax = maxVal;
          if (salaryMin != null && salaryMax != null && salaryMin > salaryMax) {
            salaryMin = maxVal;
            salaryMax = minVal;
          }

          if (rawComp.currency && rawComp.currency.trim()) {
            currency = rawComp.currency.trim().toUpperCase();
          }

          const rawPeriod = (rawComp.period || '').toLowerCase();
          if (rawPeriod.includes('hour')) {
            salaryPeriod = 'hourly';
          } else if (rawPeriod.includes('month')) {
            salaryPeriod = 'monthly';
          } else if (rawPeriod.includes('year') || rawPeriod.includes('annu')) {
            salaryPeriod = 'yearly';
          } else {
            salaryPeriod = undefined;
          }
          salaryPeriodStated = salaryPeriod !== undefined; // native period field only

          if (currency) {
            salaryText = formatSalaryUnlessUnknown(salaryMin, salaryMax, currency, salaryPeriod);
          }
        }
      }

      // Fallback to description regex parsing if no structured compensation exists
      if (!salaryText && salaryMin == null && salaryMax == null && description) {
        const fallback = parseSalary(description, { title, location });
        if (fallback.salary_min != null || fallback.salary_max != null) {
          salaryText = fallback.salary_text;
          salaryMin = fallback.salary_min;
          salaryMax = fallback.salary_max;
          currency = fallback.currency;
          salaryPeriod = fallback.salary_period;
          salaryPeriodStated = fallback.salary_period_stated;
        }
      }

      const stored = storedMap.get(j.id);
      if (stored) {
        // Reuse the detail we already hold instead of overwriting a real description with the list stub.
        description = stored.description ?? description;
        salaryText = stored.salary_text ?? null;
        salaryMin = stored.salary_min ?? null;
        salaryMax = stored.salary_max ?? null;
        currency = stored.currency ?? undefined;
        salaryPeriod = (stored.salary_period as typeof salaryPeriod) ?? undefined;
        // Never infer statedness from the presence of a period. The stored row keeps salary_period,
        // which adapters default to 'yearly', and keeps no record of whether the source stated it, so
        // a reused row claims nothing: the period is carried, the provenance is not.
        salaryPeriodStated = false;
      }

      return {
        source: 'smartrecruiters',
        source_type: 'ats',
        source_job_id: `${slug}-${j.id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: countryCode,
        remote,
        remote_scope: remoteScope,
        remote_eligibility: remoteEligibility,
        job_type: jobType,
        seniority,
        description,
        descriptionFull,
        apply_url: applyUrl,
        source_url: sourceUrl,
        salary_text: salaryText,
        salary_min: salaryMin,
        salary_max: salaryMax,
        currency: (salaryMin != null || salaryMax != null) ? currency : undefined,
        salary_period: (salaryMin != null || salaryMax != null) ? salaryPeriod : undefined,
        salary_period_stated: (salaryMin != null || salaryMax != null) && salaryPeriodStated,
        category,
        category_source,
        posted_at: postedAt,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      };
    });
  }
}
