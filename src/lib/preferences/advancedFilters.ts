/**
 * Advanced saved filters (years of experience required; skills come later), the one place that turns them
 * into request params and query predicates. Same owner gate as the other saved constraints
 * (NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS, see feedConstraints.ts): with the gate off nothing here is
 * sent and the saved values are stored only.
 *
 * Required years: inclusive overlap with the job's stated range; a job that states no years is kept
 * (unknown is not "fails"). Upper handle at the top = no upper bound; 0..top = no filter.
 */
import { normalizeSkillList, skillKey } from "@/lib/jobs/skillKey";
import { isFlagEnabled } from "@/lib/flags/flags";
import { INDUSTRY_IDS, isIndustryId, normalizeIndustryIds, type IndustryId } from "@/lib/companies/industryTaxonomy";
import {
  buildRequiredYearsClause,
  isRequiredYearsRangeActive,
  normalizeRequiredYearsRange,
  type RequiredYearsRange,
} from "@/lib/jobs/requiredYears";

export const YEARS_PARAM = { min: "yearsMin", max: "yearsMax" } as const;

/** Adds the range to request params only when it restricts something. */
export function appendRequiredYearsParams(params: URLSearchParams, range: RequiredYearsRange | null | undefined): void {
  if (!isRequiredYearsRangeActive(range)) return;
  const r = normalizeRequiredYearsRange(range);
  if (r.min !== null) params.set(YEARS_PARAM.min, String(r.min));
  if (r.max !== null) params.set(YEARS_PARAM.max, String(r.max));
}

/** Server side: the validated range from a request (junk, negative or non-finite values are dropped). */
export function requiredYearsFromParams(params: URLSearchParams): RequiredYearsRange {
  return normalizeRequiredYearsRange({ min: params.get(YEARS_PARAM.min), max: params.get(YEARS_PARAM.max) });
}

interface OrQuery<Q> {
  or(expr: string): Q;
}

/** Applies the range to a jobs query. Reads jobs.experience_years_min / experience_years_max, the pair that carries data. */
export function applyRequiredYears<Q extends OrQuery<Q>>(query: Q, range: RequiredYearsRange | null | undefined): Q {
  const clause = buildRequiredYearsClause(range);
  return clause ? query.or(`${clause}`) : query;
}

// --- Excluded skills -------------------------------------------------------------------------------
// Exact skills only (jobs.skills, never title or top_keywords), same key as saving (skillKey). A job with no
// stated skills is kept. Membership is decided in the database by the jobs_without_excluded_skills RPC BEFORE
// paging, never by filtering a fetched page. Free and Pro both get the filter; the skills payload itself
// stays masked as before. Off until the owner applies the migration and sets the readiness flag.
export const EXCLUDED_SKILLS_PARAM = "excludedSkills";
export const EXCLUDED_SKILLS_RPC = "jobs_without_excluded_skills";

export function appendExcludedSkillParams(params: URLSearchParams, skills: readonly string[] | null | undefined): void {
  const list = normalizeSkillList(skills ?? []);
  if (list.length) params.set(EXCLUDED_SKILLS_PARAM, JSON.stringify(list));
}

export type ExcludedSkillsParse = { ok: true; keys: string[] } | { ok: false };

/**
 * Server side. ABSENT param = no filter. PRESENT must be a strict JSON array of 0..50 strings, each non-blank and at
 * most 100 UTF-16 units; anything else is invalid and the route must reject (400) before any query: a malformed
 * saved filter never turns into an unfiltered feed, and nothing is dropped or truncated to make it fit.
 * A valid empty array is a no-op. Valid terms are keyed (skillKey) and deduplicated.
 */
export function parseExcludedSkillParams(params: URLSearchParams): ExcludedSkillsParse {
  const raw = params.get(EXCLUDED_SKILLS_PARAM);
  if (raw === null) return { ok: true, keys: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed) || parsed.length > 50) return { ok: false };
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const v of parsed) {
    if (typeof v !== "string" || v.length > 100) return { ok: false };
    const k = skillKey(v);
    if (!k) return { ok: false };
    if (!seen.has(k)) {
      seen.add(k);
      keys.push(k);
    }
  }
  return { ok: true, keys };
}

/** Owner readiness flag: the RPC must be applied and cost-checked before this is set. */
export function excludedSkillsRpcReady(value: string | undefined | null): boolean {
  return value === "1";
}

/**
 * Whether the SEARCH route applies excluded skills to the rows it already fetched (25 Dec 2026).
 *
 * Its own variable, deliberately: that route never calls `jobs_without_excluded_skills` - it filters in memory - so
 * gating its keys on the RPC's flag made a shipped filter inert, and tying the two together means turning the filter
 * off also turns off a database story it has nothing to do with. One variable, default off, so production can switch
 * the filter on and back off in one step if a shape the tests do not cover turns up.
 */
export const EXCLUDED_SKILLS_KEYS_FLAG = "CM_EXCLUDED_SKILLS_KEYS";

/**
 * ON unless the variable says otherwise (26 Dec 2026).
 *
 * The reader-facing control is in the drawer either way, and a control we show and do not honour teaches the reader
 * the site is broken. It shipped OFF behind `v === "1"`, and production therefore ran with the control inert while
 * the one variable a dashboard showed (`CM_EXCLUDED_SKILLS_RPC`) was read by nothing at runtime at all - so flipping
 * it changed nothing and the filter looked broken rather than switched off.
 *
 * A behaviour that only happens if someone remembers to set a variable is a bug waiting to be reported, so the
 * default is ON and only an explicit off value turns it off.
 */
export function excludedSkillsKeysEnabled(value: string | undefined | null): boolean {
  // One source of truth: the registry's rule (strict_one since 27 Dec 2026: OFF unless exactly "1") for the unset case
  // as well as the set one. A local false-y list would be a second implementation of the same rule, which is how a flag
  // ends up on in one place and off in another (the same reason `experienceBandsEnabled` stopped carrying one).
  return isFlagEnabled(EXCLUDED_SKILLS_KEYS_FLAG, typeof value === "string" ? { [EXCLUDED_SKILLS_KEYS_FLAG]: value } : {});
}

// --- Server capability (what the server can honestly apply right now) ------------------------------
export interface AdvancedCapabilities {
  /** Saved constraints are applied to the feed at all (the owner gate). With this false nothing below applies. */
  savedConstraintsApplied: boolean;
  /**
   * Excluded skills are applied: the owner gate + the service key + the one variable, ON unless it is explicitly off.
   * Read through the SAME function the search route uses (26 Dec 2026): with a second implementation here, the sheet
   * reported "not applied" about a filter the route applied, which is the mirror of the bug this whole change fixes.
   */
  excludedSkillsFilter: boolean;
  /**
   * Industry include/exclude is applied: RPC applied + readiness flag + service key. Real companies.industry
   * values (the 23 sectors) only; jobs without a known company industry never match an include and are always
   * kept by an exclude. Same for Free and Pro.
   */
  industryFilter: boolean;
  /**
   * Company type include/exclude is applied: RPC applied + its own readiness flag + service key. Real
   * companies.category values only. The same four buckets the score's Company type part reads.
   */
  companyTypeFilter: boolean;
  /**
   * Preferred skills move jobs up for PRO accounts only (skills are a paid scoring input; Free never gets a boost).
   * Owner flag CM_PREFERRED_SKILLS_RANKING=1 plus the service key. Global, not per account: the UI must say Pro.
   */
  preferredSkillsRanking: boolean;
  /**
   * Transient required-years range from the All Filters drawer: owner gate + service key + a live read-only probe that
   * jobs.min/max_experience_years are queryable (yearsReadiness.ts). Technical readiness only; jobs that state no years
   * are kept, so data coverage is not promised. Recommended feed tab only.
   */
  requiredYearsFilter: boolean;
  /**
   * Owner 9 Dec preference exclusions (clearance, citizen-only, IC/manager, staffing agencies) are applied:
   * owner gate + service key + PREFERENCE_EXCLUSIONS_ENABLED=true. Same for Free and Pro.
   */
  /**
   * Title-based exclusions (IC/manager via the title rule, staffing agencies via the curated company list) are
   * applied: owner gate + service key + PREFERENCE_EXCLUSIONS_ENABLED=true. What decides the behaviour is the rule
   * itself - MANAGER_TITLE_ILIKE and IC_TITLE_ILIKE in jobs/preferenceExclusions.ts - not a measurement of live rows.
   *
   * The line here used to read "measured live on 12 Dec - roleTrack=manager returns only manager-titled rows,
   * roleTrack=ic returns none". That claim was false, and it was false by the same afternoon: run against twelve real
   * sales-heavy titles, five classify as ic (Sales Development Representative, Enterprise Account Executive,
   * NA Enterprise Expansion Account Executive, Enterprise Advertising Sales, Partnership Assistant) and five as
   * manager. The IC list gained its go-to-market, retail, healthcare and service families at 56b27e672 (13 Dec 15:07),
   * so an empty result from before that says nothing about the rule now. This flag is true when its gate is true; the
   * predicate is what keeps the behaviour correct, and a live sample cannot stand in for it.
   */
  titleExclusions: boolean;
  /**
   * Work-authorization exclusions (security clearance, citizen-only) are applied. These need
   * jobs.work_authorization_requirements populated for the rows: measured live on 12 Dec, excludeClearance=true
   * and excludeCitizenOnly=true returned the identical id set, including rows whose titles say "Active Secret
   * Clearance". The server logic is in place and stays; this flag is false until that classification is
   * backfilled AND CM_WORK_AUTH_EXCLUSIONS is set, so nobody quotes a flag that promises a no-op.
   */
  workAuthExclusions: boolean;
  /**
   * Live read-only probe that jobs.work_authorization_requirements is queryable (migration 20261204e).
   * A queryable column is not populated data: see workAuthExclusions for the difference.
   */
  workAuthRequirementsQueryable: boolean;
  /**
   * The country equality rule as resolved by the server (CM_COUNTRY_EQUALITY_ONLY). The client pool passes
   * this into getLiveJobs so its own query and the route's answer cannot diverge.
   */
  countryEqualityOnly: boolean;
}

/** Pure: callers pass the server-side values (nothing here reads the client). */
export function computeAdvancedCapabilities(input: {
  enforced: boolean;
  hasServiceKey: boolean;
  excludedSkillsRpcFlag: string | undefined | null;
  preferredSkillsRankingFlag: string | undefined | null;
  industryFilterRpcFlag?: string | undefined | null;
  companyTypeFilterRpcFlag?: string | undefined | null;
  /** Result of probeRequiredYearsColumns; false when not probed. */
  requiredYearsQueryable?: boolean;
  /** PREFERENCE_EXCLUSIONS_ENABLED value (strict "true"). */
  preferenceExclusionsFlag?: string | undefined | null;
  /** CM_WORK_AUTH_EXCLUSIONS value (strict "1"): set by the owner once the work-authorization data is backfilled. */
  workAuthExclusionsFlag?: string | undefined | null;
  /** Result of probeWorkAuthRequirementsColumn; false when not probed. */
  workAuthRequirementsQueryable?: boolean;
  /** The server's own countryEqualityOnly() answer, resolved from the deployment env by the caller. */
  countryEquality?: boolean;
}): AdvancedCapabilities {
  return {
    savedConstraintsApplied: input.enforced,
    excludedSkillsFilter: input.enforced && input.hasServiceKey && excludedSkillsKeysEnabled(input.excludedSkillsRpcFlag),
    industryFilter: input.enforced && input.hasServiceKey && industryFilterRpcReady(input.industryFilterRpcFlag),
    companyTypeFilter: input.enforced && input.hasServiceKey && companyTypeFilterRpcReady(input.companyTypeFilterRpcFlag),
    preferredSkillsRanking: input.enforced && input.hasServiceKey && input.preferredSkillsRankingFlag === "1",
    requiredYearsFilter: input.enforced && input.hasServiceKey && input.requiredYearsQueryable === true,
    titleExclusions: input.enforced && input.hasServiceKey && input.preferenceExclusionsFlag === "true",
    workAuthExclusions:
      input.enforced &&
      input.hasServiceKey &&
      input.preferenceExclusionsFlag === "true" &&
      input.workAuthRequirementsQueryable === true &&
      input.workAuthExclusionsFlag === "1",
    workAuthRequirementsQueryable: input.workAuthRequirementsQueryable === true,
    // Not an owner gate on a filter: this is the country rule the SERVER applies, published so the client's
    // own jobs_public pool applies the same one. Without it the two resolve the flag from different places
    // (cfEnv on the route, process.env inside a client bundle) and disagree the day it is switched on.
    countryEqualityOnly: input.countryEquality === true,
  };
}

// --- Industry include / exclude (the sector axis) ---------------------------------------------------
// Real companies.industry values only (the 23 sectors in src/lib/companies/industryTaxonomy.ts). A job whose
// company has no industry, or no linked company, NEVER matches an include list and is ALWAYS kept by an exclude
// list (excluded-skills semantics: unknown is not a match). Membership is decided in the database by the
// jobs_matching_industry_filter RPC BEFORE paging, never by filtering a fetched page. Free and Pro both get the
// filter. Off until the owner applies the migration and sets the readiness flag.
//
// This replaced the four-value company TYPE list that used to live behind these same param names. That list is
// still here, under its own params and its own RPC, because it is real data (companies.category) that the Company
// type part of the match score reads - it was only ever the word "Industry" on top of it that was wrong.
export const INDUSTRY_INCLUDE_PARAM = "industriesInclude";
export const INDUSTRY_EXCLUDE_PARAM = "industriesExclude";
export const INDUSTRY_FILTER_RPC = "jobs_matching_industry_filter";

export function appendIndustryParams(params: URLSearchParams, include: readonly string[] | null | undefined, exclude: readonly string[] | null | undefined): void {
  const inc = normalizeIndustryIds(include);
  const exc = normalizeIndustryIds(exclude);
  if (inc.length) params.set(INDUSTRY_INCLUDE_PARAM, JSON.stringify(inc));
  if (exc.length) params.set(INDUSTRY_EXCLUDE_PARAM, JSON.stringify(exc));
}

export type IndustryParse = { ok: true; include: IndustryId[]; exclude: IndustryId[] } | { ok: false };

/**
 * Server side. BOTH params absent = no filter. A PRESENT param must be a strict JSON array of 0..23 known sector
 * ids without duplicates; anything else is invalid and the route must reject (400) before any query: a malformed
 * saved filter never turns into an unfiltered feed. A valid empty array is a no-op.
 */
export function parseIndustryParams(params: URLSearchParams): IndustryParse {
  const parseList = (raw: string | null): IndustryId[] | null => {
    if (raw === null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!Array.isArray(parsed) || parsed.length > INDUSTRY_IDS.length) return null;
    const out: IndustryId[] = [];
    for (const v of parsed) {
      if (!isIndustryId(v) || out.includes(v)) return null;
      out.push(v);
    }
    return out;
  };
  const include = parseList(params.get(INDUSTRY_INCLUDE_PARAM));
  const exclude = parseList(params.get(INDUSTRY_EXCLUDE_PARAM));
  if (include === null || exclude === null) return { ok: false };
  return { ok: true, include, exclude };
}

/** Owner readiness flag: the RPC must be applied and cost-checked before this is set. */
export function industryFilterRpcReady(value: string | undefined | null): boolean {
  return value === "1";
}

// --- Company type include / exclude (the four-bucket axis) ------------------------------------------
// companies.category: MNC / Big Tech, Product / YC, Startups, Indian IT & Other. This is the list the UI used to
// label "Industry"; the label and the params moved, the data did not. Same semantics as above, same gate.
export const COMPANY_TYPE_INCLUDE_PARAM = "companyTypesInclude";
export const COMPANY_TYPE_EXCLUDE_PARAM = "companyTypesExclude";
export const COMPANY_TYPE_FILTER_RPC = "jobs_matching_company_type_filter";

/** Real companies.category values (supabase schema check constraint). */
export const COMPANY_CATEGORY_IDS = ["MNC_BIGTECH", "HIGH_PRODUCT_YC", "OTHER_STARTUPS", "INDIAN_IT_AND_OTHER"] as const;
export type CompanyCategoryId = (typeof COMPANY_CATEGORY_IDS)[number];
export const COMPANY_CATEGORY_LABELS: Record<CompanyCategoryId, string> = {
  MNC_BIGTECH: "MNC / Big Tech",
  HIGH_PRODUCT_YC: "Product / YC",
  OTHER_STARTUPS: "Startups",
  INDIAN_IT_AND_OTHER: "Indian IT & Other",
};

/** Keeps only known category ids, deduplicated, order preserved. Unknown values are dropped (client side). */
export function normalizeCompanyTypes(values: readonly string[] | null | undefined): CompanyCategoryId[] {
  const out: CompanyCategoryId[] = [];
  for (const v of values ?? []) {
    if ((COMPANY_CATEGORY_IDS as readonly string[]).includes(v) && !out.includes(v as CompanyCategoryId)) out.push(v as CompanyCategoryId);
  }
  return out;
}

export function appendCompanyTypeParams(params: URLSearchParams, include: readonly string[] | null | undefined, exclude: readonly string[] | null | undefined): void {
  const inc = normalizeCompanyTypes(include);
  const exc = normalizeCompanyTypes(exclude);
  if (inc.length) params.set(COMPANY_TYPE_INCLUDE_PARAM, JSON.stringify(inc));
  if (exc.length) params.set(COMPANY_TYPE_EXCLUDE_PARAM, JSON.stringify(exc));
}

export type CompanyTypeParse = { ok: true; include: CompanyCategoryId[]; exclude: CompanyCategoryId[] } | { ok: false };

/** Server side, same contract as parseIndustryParams: absent = none, present must be a strict array of known ids. */
export function parseCompanyTypeParams(params: URLSearchParams): CompanyTypeParse {
  const parseList = (raw: string | null): CompanyCategoryId[] | null => {
    if (raw === null) return [];
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (!Array.isArray(parsed) || parsed.length > COMPANY_CATEGORY_IDS.length) return null;
    const out: CompanyCategoryId[] = [];
    for (const v of parsed) {
      if (typeof v !== "string" || !(COMPANY_CATEGORY_IDS as readonly string[]).includes(v) || out.includes(v as CompanyCategoryId)) return null;
      out.push(v as CompanyCategoryId);
    }
    return out;
  };
  const include = parseList(params.get(COMPANY_TYPE_INCLUDE_PARAM));
  const exclude = parseList(params.get(COMPANY_TYPE_EXCLUDE_PARAM));
  if (include === null || exclude === null) return { ok: false };
  return { ok: true, include, exclude };
}

export function companyTypeFilterRpcReady(value: string | undefined | null): boolean {
  return value === "1";
}
