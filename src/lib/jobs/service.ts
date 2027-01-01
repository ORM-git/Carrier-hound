import { trackFeedImpression } from "@/lib/analytics/userEvents";
import { filterRowsByLocation, locationOrClause, resolveLocationFilter, resolvePlaceCountryCode } from "@/lib/jobs/locationFilter";
import type { WorkAuthRequirements } from "@/lib/jobs/workAuthorizationRequirements";
import type { SupplementalJobFieldsWire } from "@/lib/jobs/supplementalJobFieldsWire";
import { classifyApplyDestination, type ApplyDestination } from "./applyDestination";
import { experienceBucketsFor, normalizeLeanWireRow, deriveLegacyLeanEvidence } from "@/lib/jobs/leanList";
import { bandsForExperienceValue } from "@/lib/jobs/yearsBands";
import { extractSkillsFromJob } from "@/lib/matcher/scoring";
import { rungLabels } from "@/lib/jobs/relaxationLadder";
import { createClient } from "../supabase/client";
import { CANDIDATE_MATCH_TERM_CAP, extractTitleTerms } from "@/lib/jobs/titleTerms";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { proUnlockJobTitle } from "@/lib/jobs/proUnlockJobTitle";
import { descriptionStateOf } from "@/lib/jobs/descriptionRead";
import { appendExcludedSkillParams, appendIndustryParams, appendCompanyTypeParams, normalizeCompanyTypes, appendRequiredYearsParams } from "@/lib/preferences/advancedFilters";
import { normalizeIndustryIds } from "@/lib/companies/industryTaxonomy";
import { appendPreferenceExclusionParams, preferenceExclusionsActive } from "@/lib/jobs/preferenceExclusions";
import { normalizeSkillList } from "./skillKey";
import { feedFailureReasonFromServerError, SEARCH_DEADLINE_REASON, type FeedFailureReason } from "./feedFailureReason";
import type { ScoreBasis } from "./scoreBasis";
import { isRequiredYearsRangeActive, normalizeRequiredYearsRange, resolveRequiredYears, type ExplicitYears } from "./requiredYears";
import { appendFeedConstraintParams, companyConstraintsActive, datePostedCutoff, hasFeedConstraints, normalizeFeedConstraints, savedFeedConstraintsEnforced, stricterDatePosted, type SavedFeedConstraints } from "@/lib/preferences/feedConstraints";
import { CandidateProfile } from "../resume/types";
import type { MatchBreakdown } from "./displayScore";
import { computeFitDiagnostics, FitDiagnosticsResult, withSharedScore, scoreInputRevision, displayScoreFromRankedRow } from "../matcher/scoring";
import { formatSalaryUnlessUnknown } from "@/lib/salary/parser";
import type { UserPreferences } from "@/lib/auth/types";
import { sanitizeExternalUrl, stripHtmlAndExecutableMarkup } from "@/lib/security/xss";
import { countryEqualityOnly, countryFilter, displayCountry } from "@/lib/countries";
import { isExplicitClear, savedOrExplicit } from "@/lib/preferences/savedValueOverride";
import { feedRequestIdentity } from "@/lib/jobs/feedRequestIdentity";
import { normalizeUserCountries } from "@/lib/jobs/eligibility";
import { singleFlight } from "@/lib/cache/singleFlight";
import { sanitizeCompanyProfile, type CompanyProfile } from "@/lib/company-profile/types";
import {
  detectRoleCategory,
  extractTopKeywords,
  type CompanyCategory,
  type RoleCategory,
} from "@/lib/jobs/highVolumeEnrichment";
import { OPEN_ROWS_PER_CATEGORY } from "@/lib/jobs/openRows";
import {
  rankJobsByRecommendation,
  rankContinuation,
  hasOnboardingAnswers,
  buildRelevancePrefilter,
  answersFromCandidate,
} from "./recommendations";
import {
  applyExperienceLevelQuery,
  resolveEffectiveLevel,
  formatExperienceLevels,
  parseExperienceLevels,
  EARLY_CAREER_OR_CLAUSE,
  refuseSeniorTitles,
} from "./experienceLevels";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { withStallGuard, withStallGuardRetry } from "./stallGuard";
import { applyCategoryFallback, categoryFilterOrClause, categoryFilterSpec } from "@/lib/jobs/categoryTitleFallback";
import { UNKNOWN_JOB_FUNCTION_CODE_SET } from "@/lib/jobs/jobFunctionRefusalCodes";
import { MASKED_COMPANY_PLACEHOLDER, isMaskedCompany } from "@/lib/jobs/radarCompanies";

export interface LiveJob {
  id: string;
  /**
   * Row 334: what the server's own read of the posting body came to. `empty` means the read succeeded and nothing is
   * stored; `unavailable` means the read itself failed, and the page must not describe that as a posting without text.
   * Absent on payloads built before the state existed, which keep the older sentence rather than guess.
   */
  descriptionState?: "complete" | "snippet" | "empty" | "unavailable";
  isExpired?: boolean;
  status?: string;
  title: string;
  company: string;
  location: string;
  date: string;
  salary: string;
  // No experience-bounds fields here (25 Dec 2026). The type used to offer min_experience_years / max_experience_years,
  // which nothing in this repo writes and which are NULL on every active row; the card reads `experience` below, and
  // jobFacts reads the populated pair (experience_years_min / experience_years_max) where it needs numbers. A field a
  // type offers and nothing writes is how the next reader gets talked into using it.
  /**
   * The experience label both surfaces print, derived server-side from the job's full text (experienceFact) before a
   * lean row drops its description. Null when the server could not read the text; jobFacts then prints "0+ years".
   */
  experience?: string | null;
  category: string;
  /** Only a rules classification may supply the card label when the section is missing. */
  categorySource?: string | null;
  /**
   * The taxonomy a job-function pick selected on, when one is active (24 Dec). The card prints this in place of
   * `category`, which is the old classifier: under a Healthcare pick 12 of 100 rows read other/engineering/sales and
   * the card contradicted the filter the reader had just chosen. Null on every request without a pick.
   *
   * 29 Dec 2026. This remains the fallback for legacy rows and "other". A signed-in recommended row can
   * carry it without an active pick. A guest response can omit it when the taxonomy is unavailable.
   */
  jobFunctionCategory?: string | null;
  /**
   * The taxonomy SECTION the row is filed under ("Backend Engineering", "System Reliability & Security"), carried on
   * every service-key read since 24 Dec 2026. This is the card's label.
   *
   * It exists because nothing ever set `jobFunctionCategory` on a row either: the column was selected only under an
   * active pick and no mapper ever copied it, so the card fell back to `category`, the legacy 23-value column, and a
   * regulatory affairs role in a Healthcare feed printed "QA Testing". Null when the row has no section, which the
   * card renders as no label at all - a missing label is honest, a wrong one is not.
   *
   * There is no `job_function_pill` column: the pill lives in `public.job_function_pill_map`, a per-title lookup, and
   * a feed read does not join it. So the section is the whole of what a row can say.
   *
   * 29 Dec 2026. A section still wins. Without one, the card may use a canonical name only for a specific
   * rules classification, so "ai" can say "AI & Machine Learning" without trusting the old QA label.
   * Otherwise it uses jobFunctionCategory when available.
   */
  jobFunctionSection?: string | null;
  /**
   * Whether the route's own category predicate admitted this row (recommended feed only, and only when a category
   * filter is resolved). A bridged chip is answered by title terms, so its rows carry another category's value and
   * only this field can say they belong above the boundary.
   */
  categoryMatch?: boolean;
  role_category?: RoleCategory | string | null;
  company_category?: CompanyCategory | string | null;
  /** companies.industry: the sector id (24-value closed list), null when the company has not been classified. */
  company_industry?: string | null;
  top_keywords?: string[];
  remote: boolean;
  is_remote?: boolean;
  remoteScope?: string;
  remoteEligibility?: string;
  country: string;
  type: string;
  directSource: boolean;
  applyUrl: string;
  /** Initial URL hint only, never employer ownership or final redirect verification. */
  applyDestination?: ApplyDestination;
  description?: string;
  /** Pro list row served without its description (see leanList.ts): the full record comes from getLiveJobById on open. Never true on a detail. */
  lean?: boolean;
  /** Experience buckets this row matches, derived server-side from the full text; only on lean rows. */
  experienceBuckets?: string[];
  /** Lean rows: extractSkillsFromJob of the FULL row, derived server-side (card fit diagnostics / ranking input). Replaces the raw skills on lean rows. */
  evidencedSkills?: string[];
  skills?: string[];
  /** The relaxation ladder's provenance for this row: tier 0 is a strict match, tier > 0 lists the filters that gave
   *  way so the card can say why the row is here (owner, 13 Dec). Absent when the ladder is off. */
  tierProvenance?: { tier: number; relaxations: string[] };
  postedAt?: string;
  /** CM arrival: jobs.first_seen_at (DB default now() on insert, never written by ingestion). Not the employer date. */
  firstSeenAt?: string | null;
  trackerNotes?: string;
  proUnlockError?: ProUnlockError;
  applicantCount?: number;
  /** The posting states visa sponsorship is available (work_authorization_requirements.sponsorship.status ===
   *  "stated_yes"). Pro rows only, and only when the posting says so: 378 of 689k active rows on 14 Dec. */
  sponsorLikely?: boolean;
  company_id?: string | null;
  companyId?: string | null;
  companyGroupId?: string | null;
  logoUrl?: string | null;
  /** Stored companies.logo_url (Pro only); CompanyLogo tries it before logoUrl. */
  companyLogoUrl?: string | null;
  logo_url?: string | null;
  companyDomain?: string | null;
  salary_display?: string | null;
  salary_original?: string | null;
  /** Server lock flag (backend lane): true on non-paid rows, whose location/salary arrive blank.
   *  The blur placeholder renders from this flag and the plan, never from a field being present. */
  comp_masked?: boolean | null;
  matchScore?: number | null;
  /** What that number is: "computed" / "computed-zero" / "not-computed", stamped by the same call that stamps
   *  matchScore. The card uses it to tell a real 0% from a row nobody scored; see scoreIsComputed. */
  scoreBasis?: ScoreBasis | null;
  /** Preference-based parts of matchScore as % of each part's maximum (server, non-paid inputs for Free). Detail responses only. */
  matchBreakdown?: MatchBreakdown | null;
  /** Server deliberately withheld a rejected score; do not synthesize a fit fallback. */
  matchScoreSuppressed?: boolean;
  /** Server-stamped revision of this job's score inputs (scoreInputRevision); a feed score is reused only on a match. */
  scoreRevision?: string | null;
  /** Set only with NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED: the older card revision this row's score replaced. Not rendered. */
  scoreRevisionStaleFrom?: string | null;
  matchReasons?: string[];
  companyProfile?: CompanyProfile | null;
  /** Row 29, Pro detail only, present only when WORK_AUTH_REQUIREMENTS_ENABLED is on server-side. Display only: the clearance/citizen exclusions read the stored column, not this field. */
  workAuthorizationRequirements?: WorkAuthRequirements;
  /** Row 84, Pro detail only, present only when SUPPLEMENTAL_JOB_FIELDS_ENABLED is on server-side. No UI reads it. */
  supplemental?: SupplementalJobFieldsWire;
}

export function mapCompanyProfilePayload(value: unknown, companyId?: string | null): CompanyProfile | null {
  return sanitizeCompanyProfile(value, companyId || undefined);
}

/** Prevents an older detail lookup from replacing a newer in-place selection. */
export class LatestJobSelectionGate {
  private requestVersion = 0;

  begin(): number {
    this.requestVersion += 1;
    return this.requestVersion;
  }

  isCurrent(token: number): boolean {
    return token === this.requestVersion;
  }

  cancel(): void {
    this.requestVersion += 1;
  }
}

export interface ProUnlockError {
  status?: number;
  message?: string;
  isNetworkError?: boolean;
}

export interface GetJobsOptions {
  baseUrl?: string;
  /** Aborts the list request (e.g. a stale next-page load after filters change). */
  signal?: AbortSignal;
  page?: number;
  pageSize?: number;
  category?: string;
  /**
   * Jobright job function (18 Dec structure). Optional, so every caller that predates it is unchanged; the three
   * travel together because the API applies pill and section as one filter and relaxes the pill before the section.
   */
  jobFunctionCategory?: string;
  jobFunctionSection?: string;
  jobFunctionPill?: string;
  /** The category values the reader's list represents, so "other" can be the remainder rather than one column value. */
  representedCategories?: string[];
  search?: string;
  remoteOnly?: boolean;
  isPro?: boolean;
  sortBy?: "newest" | "match";
  candidate?: CandidateProfile | null;
  preferences?: UserPreferences | null;
  location?: string;
  level?: string;
  jobType?: string;
  workModel?: string;
  datePosted?: string;
  countryCode?: string;
  /**
   * True when the reader picked a country (the bar, or a country in the URL) rather than inheriting their saved one.
   *
   * A chosen country has to win for that request. Until this existed the saved locations always rode along
   * (`locations=India` beside `country_code=US`), the route read the saved country first, and a reader who changed
   * country was shown an empty list under a bar that still said Country: US - a filter that reported success while
   * doing nothing. The saved values are not deleted or rewritten: they are simply not sent for the request that
   * carries an explicit choice, and they resume the moment the reader clears it.
   */
  countryChosen?: boolean;
  experience?: string;
  salaryMin?: number | string | null;
  /** The reader asked to see jobs below their salary floor. Only a reader's own control ever sets this. */
  belowFloor?: boolean;
  /** Currency the salary minimum is expressed in (the user's Preferences target currency), so it is not read as USD. */
  salaryCurrency?: string | null;
  sourceType?: string | null;
  company?: string | null;
  /** Transient repeatable list filters; sent only when savedFeedConstraintsEnforced() (owner flag). */
  excludedTitles?: string[];
  includedCompanies?: string[];
  excludedCompanies?: string[];
  /** Explicit required-years choice from the filters drawer: inherit (saved applies) | any (clears saved) | range. */
  requiredYears?: ExplicitYears;
  cursor?: string | null;
  /** Keyset anchor for the feed tail (past the matched pool). Opaque; comes back from a previous response. */
  tailCursor?: string | null;
  eligibility?: "on" | "off" | string;
  currency?: string;
  /**
   * The country equality rule, as the SERVER resolved it (GET /api/jobs/capabilities). Inside a "use client"
   * bundle countryEqualityOnly() reads process.env, which cannot see a flag set on the deployment, so the
   * client pool and the route would silently disagree the day the flag is switched on. Callers that have the
   * server's answer pass it here; undefined keeps the old read for server-side callers.
   */
  countryEqualityOnly?: boolean;
}

/** Wire total -> client total. An unfiltered DB estimate is never surfaced as a total (count 0 = unknown, scope kept). */
export function resolveSearchTotal(json: { totalCount?: number | null; totalCountScope?: string | null; jobs?: unknown[] }): { totalCount: number | null; totalCountScope: "matched" | "unfiltered_estimate" } {
  if (json.totalCountScope === "unfiltered_estimate") return { totalCount: 0, totalCountScope: "unfiltered_estimate" };
  // An explicit null is the server saying "not counted": keep it null. Substituting the loaded row count would
  // print one page as the whole result ("We found 25 roles"). Only a response that omits totalCount entirely
  // falls back to the rows it carried.
  if (json.totalCount === null) return { totalCount: null, totalCountScope: "matched" };
  if (typeof json.totalCount === "number") return { totalCount: json.totalCount, totalCountScope: "matched" };
  return { totalCount: json.jobs?.length || 0, totalCountScope: "matched" };
}

export interface GetJobsResult {
  jobs: LiveJob[];
  /** null means unknown (a degraded answer reported no total); never substitute a row count for it. */
  totalCount: number | null;
  /** "unfiltered_estimate": the server total ignores the country eligibility filter; totalCount is then 0 (unknown) rather than shown as a filtered total. */
  totalCountScope?: "matched" | "unfiltered_estimate";
  nextCursor?: string | null;
  /** Set once the feed has run past the matched pool: the anchor the next page continues from. */
  tailCursor?: string | null;
  hasNextPage?: boolean;
  isDegraded?: boolean;
  /**
   * The caller aborted this request before it could answer (28 Dec 2026). Not a failure and not an answer: the page
   * asked, then changed its mind - a filter change or a re-render replaced the request - so the previous page stays
   * and nothing is recorded. Only an abort that is OURS is reported this way; a rejection while the caller's signal is
   * still live came from somewhere else and keeps the failure path.
   */
  aborted?: boolean;
  /**
   * A degraded answer that still carried rows: the list is real but wider than the reader's filters (the server
   * served its cheap corpus-wide fallback because the filtered query ran long). The page says so above the cards
   * instead of presenting a broader set as the reader's own feed.
   */
  widerSet?: boolean;
  /**
   * The order this answer's rows are in, as the route published it (`order`). `ranked` is the reader's match order;
   * `recency` is newest-first. The page reads it so a list that was not ranked says so (29 Dec 2026) - until now the
   * page raised that line only from a degraded reason, so an answer that was healthy and simply ordered by recency
   * showed its scores under no line at all.
   */
  order?: "ranked" | "recency" | null;
  /** Why the server degraded this answer (`x-cm-degraded`), so the notice can say which fallback it is. */
  degradedReason?: string | null;
  /**
   * The server narrowed this page to the last N days of postings because the full query hit its statement timeout
   * (`windowed` + `windowDays`, or `x-cm-windowed`). A windowed page is the reader's own filters over a shorter time
   * range - not a wider list - so the page says which range it is showing instead of presenting a shorter list as the
   * whole corpus. Absent on a page that was never narrowed.
   */
  windowedDays?: number | null;
  /**
   * The filters the server gave up to fill this page, and the reader-facing names for them.
   *
   * The route has emitted this since the ladder existed (`relaxed: { rungs, labels }`, route.ts:5684) and this function
   * dropped it, so the bar kept rendering filters the page had not applied and the reader had no way to know which one
   * gave way.
   */
  relaxed?: { rungs: string[]; labels: string[] } | null;
  /**
   * The route's own Server-Timing for a degraded answer (owner, 16 Dec). Carried so the client's report can name the
   * phase that spent the budget - pool, strict, total - instead of only the fallback's name. Durations only, exactly as
   * the header itself is; absent on healthy answers.
   */
  serverTiming?: string | null;
  /**
   * Whether this answer's degradation was decided by this request or inherited from a cached degraded pool
   * (`x-cm-degraded-source`, owner 17 Dec). A cached serve reports nothing: the overrun it names already happened, on
   * another request. The answer states it, rather than the client inferring it from Server-Timing marks that a reader
   * without a resolved session never receives.
   */
  degradedSource?: "cache" | "fresh" | null;
  error?: string | null;
  /**
   * Why the request failed, when the route named the read that failed: the company constraints and the
   * experience-years range answer 503 with their own error string, and the page says which read it was instead of
   * blaming the jobs directory. Null when the route named nothing, which keeps the generic copy.
   */
  failureReason?: FeedFailureReason | null;
  /** Set with failureReason "rate-limited": how long the route asked the caller to wait, from `Retry-After`. */
  retryAfterMs?: number | null;
  /**
   * Set with error "unknown-category": the category the server rejected. A caller error, not a load failure - the
   * page clears the category and says so, instead of offering a Retry that can never succeed.
   */
  invalidCategory?: string;
  /** Set with error "forbidden": which existing surface the rejection belongs on. */
  forbiddenSurface?: ForbiddenSurface;
  /** `poolShortBy`: places the ranked pool lost to ineligible rows, so some eligible jobs were not ranked with it. */
  appliedEligibility?: { countries: string[]; filteredOut: number; poolShortBy?: number } | null;
  /** A floor is applied and this page came up short: the page offers "show jobs below my floor". */
  belowFloorAvailable?: boolean;
  /** The server's own entitlement answer for this request (recommended feed). Used while the client's
   *  billing read is still unknown, so the page never has to gate the feed on it. */
  isPro?: boolean;
}

/**
 * Accurately determines remote eligibility scope without false Worldwide assumptions.
 */
export function getJobRemoteEligibility(job: {
  remote?: boolean;
  remoteScope?: string;
  remoteEligibility?: string;
  remote_scope?: string;
  remote_eligibility?: string;
  location?: string;
}): "worldwide" | "country_restricted" | "unknown" | "onsite" {
  const loc = (job.location || "").toLowerCase();
  const scope = (job.remoteScope || job.remote_scope || "").toLowerCase();
  const elig = (job.remoteEligibility || job.remote_eligibility || "").toLowerCase();

  if (elig === "worldwide" || scope === "worldwide") return "worldwide";
  if (elig === "country_restricted" || scope === "country_restricted") return "country_restricted";

  if (!job.remote && !loc.includes("remote")) return "onsite";

  // Check if location has explicit country/city restriction
  if (
    /\b(united states|u\.s\.|usa|remote - us|remote \(us\)|remote, us|uk|canada|india|germany|france|europe|emea|apac)\b/i.test(
      loc
    )
  ) {
    return "country_restricted";
  }

  // Check if location explicitly confirms global worldwide eligibility
  if (/\b(worldwide|anywhere|global|work from anywhere|all timezones)\b/i.test(loc)) {
    return "worldwide";
  }

  // If remote is true but no geography is specified
  if (job.remote) {
    return "unknown";
  }

  return "unknown";
}


/**
 * Calculates the post age in hours from an ISO string, relative string, or date string.
 */
export function getJobAgeInHours(dateStr?: string): number | null {
  if (!dateStr) return null;
  const s = dateStr.trim().toLowerCase();
  if (s === "just now" || s.includes("minute") || s.includes("sec")) {
    return 0.1;
  }
  const hourMatch = s.match(/^(\d+)\s*(?:h|hour|hours)(?:\s*ago)?$/);
  if (hourMatch) {
    return parseInt(hourMatch[1], 10);
  }
  const dayMatch = s.match(/^(\d+)\s*(?:d|day|days)(?:\s*ago)?$/);
  if (dayMatch) {
    return parseInt(dayMatch[1], 10) * 24;
  }
  const timestamp = Date.parse(dateStr);
  if (!isNaN(timestamp)) {
    const diffMs = Date.now() - timestamp;
    if (diffMs >= 0) {
      return diffMs / (1000 * 60 * 60);
    }
    return 0;
  }
  if (s === "today") {
    return 12;
  }
  return null;
}

/**
 * Evaluates whether a job qualifies for the "Early applicant" badge.
 * Criteria:
 * - When applicant count is known: posted within the last 24 hours AND applicant count is low (<= 25).
 * - When no applicant-count data exists: posted under 6 hours old.
 */
export function isEarlyApplicant(job: {
  /**
   * CM arrival (jobs.first_seen_at), the same clock the card's own age label reads. Row 10: the pill was measuring the
   * employer's posting date, which the greenhouse adapter re-writes on every re-crawl (scripts/adapters/greenhouse.ts),
   * so a card could read "Posted 15 days ago" and "Early applicant" at once - measured live as 43 of 75 cards, some on
   * postings the same card called 15 and 23 days old. Arrival is the clock that cannot be re-dated.
   */
  firstSeenAt?: string | null;
  postedAt?: string;
  date?: string;
  applicantCount?: number | null;
  applicant_count?: number | null;
  applicantsCount?: number | null;
  applicants_count?: number | null;
  applicants?: number | null;
  [key: string]: any;
}): boolean {
  if (!job) return false;
  // Arrival first, the card's own clock; posted_at only for a caller that has no arrival time (a fixture, a preview
  // row). Owner decision 9 Dec, the same rule the age label already follows: the card never dates a job by the
  // employer's posting time.
  const dateStr = job.firstSeenAt || job.postedAt || job.date;
  const ageHours = getJobAgeInHours(dateStr);
  if (ageHours === null || ageHours < 0) return false;

  const rawCount =
    job.applicantCount ??
    job.applicant_count ??
    job.applicantsCount ??
    job.applicants_count ??
    job.applicants;

  const hasApplicantData =
    rawCount !== undefined && rawCount !== null && (rawCount as any) !== "";

  if (hasApplicantData) {
    const num = typeof rawCount === "number" ? rawCount : parseInt(String(rawCount), 10);
    const isLow = !isNaN(num)
      ? num <= 25 && num >= 0
      : String(rawCount).toLowerCase() === "low" || String(rawCount).toLowerCase() === "few";

    return ageHours < 24 && isLow;
  }

  // If no applicant-count data exists, show it only for posts under 6 hours old
  return ageHours < 6;
}

export function isGenuineInternshipJob(title: string, jobType?: string): boolean {
  if (!title) return false;
  const clean = title.replace(/\b(international|internal|internals)\b/gi, "");
  const internWordRegex = /\b(intern|interns|internship|internships|co-op|coop)\b/i;
  if (internWordRegex.test(clean)) return true;
  if (jobType?.toLowerCase() === "internship") {
    const isSeniorOrNonIntern = /\b(senior|sr\b|principal|lead|staff|director|vp|head|manager|analyst|international|internal|internals)\b/i.test(title);
    return !isSeniorOrNonIntern;
  }
  return false;
}

export { CANDIDATE_MATCH_TERM_CAP };

export function extractCandidateRelevanceTerms(
  candidate?: CandidateProfile | null,
  preferences?: UserPreferences | null
): string[] {
  const roleTexts: string[] = [
    ...(preferences?.roles || []),
  ];
  if (candidate?.headline) roleTexts.push(candidate.headline);
  if (candidate?.experience && candidate.experience.length > 0) {
    candidate.experience.forEach((e) => {
      if (e.role) roleTexts.push(e.role);
    });
  }
  return extractTitleTerms(roleTexts, candidate?.skills || []);
}

// The years pair is on the list (25 Dec 2026): the view carries it and the card prints it, but no Free-path
// statement asked for it, so every Free card rendered the fallback "0+ years" for a row that states 5. The card
// renderer already reads this pair first (jobFacts.experienceFact); it was being handed rows without it.
export const PUBLIC_SELECT_COLUMNS =
  "id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type, verified, posted_at, created_at, first_seen_at, experience_years_min, experience_years_max";

import { capJobsPerCompany } from "./capping";
import { jobTypeOrClause, sendableWorkModel, workModelOrClause } from "./jobFilters";

import { createLogger } from "@/lib/observability/logger";
import { readForbiddenSurface, type ForbiddenSurface } from "./forbiddenSurface";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { SESSION_HEADER, rememberSearchSession, sessionTokenFor } from "@/lib/pagination/searchSessionWire";

const log = createLogger({ context: { module: "jobs/service" } });
export { capJobsPerCompany };

/**
 * How long the first page-1 search attempt may have taken and still be worth retrying. Owner, 11 Dec: the page must
 * not get slower, so a 503 that already burned more than this is answered degraded instead of retried.
 */
const SEARCH_503_RETRY_BUDGET_MS = 3000;

// An abort is the caller changing its mind, so there is nothing to report and nothing to retry (28 Dec 2026). It is
// deliberately NOT the degraded result: the page paints "couldn't load jobs" over rows that were fine for a failure,
// and an abort is not a failure of the feed.
const ABORTED_JOBS_RESULT: GetJobsResult = {
  jobs: [],
  totalCount: null,
  nextCursor: null,
  hasNextPage: false,
  aborted: true,
};

const DEGRADED_JOBS_RESULT: GetJobsResult = {
  jobs: [],
  // A degraded answer did not count anything, so it reports no total rather than a false zero.
  totalCount: null,
  nextCursor: null,
  hasNextPage: false,
  isDegraded: true,
  error: "degraded",
};

/**
 * The longest a reader waits behind a rate limit before the retry card. Owner, 13 Dec: wait out a short limit and ask
 * once more, because a card they can tap beats a spinner on a clock; past this the wait itself is the worse answer.
 */
export const RATE_LIMIT_MAX_WAIT_MS = 2000;

/**
 * The answer for a rate limit the reader has to sit out: their own burst, named as one, with the wait the route
 * asked for. It is not the degraded state - that one says the feed could not be built, and painting a reader's own
 * request rate as our outage blames the wrong side.
 */
const rateLimitedResult = (retryAfterMs: number | null): GetJobsResult => ({
  jobs: [],
  totalCount: null,
  nextCursor: null,
  hasNextPage: false,
  isDegraded: true,
  error: "rate-limited",
  failureReason: "rate-limited",
  retryAfterMs,
});

/**
 * The route's own `error` string from a failed answer, or null. Read once per failed attempt: the body is gone after
 * this, so a caller that needs more (the 400's code) parses it itself before asking here.
 */
/**
 * A failed response's own account of itself: the error string the page maps to a read, and the degraded name the route
 * publishes on the body (`degraded`) or on `x-cm-degraded`.
 *
 * One body read, because a Response's body can only be consumed once: the previous code read it for `error` alone, so
 * a 503 carrying `degraded: "deadline-empty"` lost the name and the card fell back to the generic sentence.
 */
async function readErrorBody(res: Response): Promise<{ error: string | null; degraded: string | null }> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const error = typeof body?.error === "string" ? body.error : null;
  const fromBody = typeof body?.degraded === "string" ? body.degraded : null;
  const fromHeader = res.headers?.get?.("x-cm-degraded") || null;
  return { error, degraded: fromBody || fromHeader };
}

/**
 * Which degraded serves raise the notice above the list (20 Dec).
 *
 * Every reason here serves rows that are not the reader's ranked list, and every one of them was silent on a card:
 * the deadline fallback because it never ranked, the pool fallbacks because their marking was removed from the card
 * on 15 Dec. A continuation timeout is not here: that answer continues a list the reader already has, and the notice
 * is a page-level statement about the list itself.
 */
// `lean-text-skip` joined on 26 Dec: on a pool-cache hit whose text read failed, the route serves the cached rows
// instead of re-reading the pool, and on a Pro free-text search that re-read would have widened its OR to description
// matches. The list can therefore hold fewer matches than the same request returned before, which is a relaxation the
// reader is entitled to see for the same reason the pool fallbacks are.
/**
 * Which degraded reasons open the notice above the list when the answer still carries rows.
 *
 * The row this list answers (29 Dec 2026): "a degraded answer with rows renders as a normal list". The client only knew
 * an answer was degraded when it carried NO rows, because this set held four reasons and the routes write a dozen. So a
 * search cut by its own budget (`query-timeout`), a continuation that timed out (`continuation-timeout`), a handler or
 * wrapper deadline - all of them rows-carrying answers - rendered as the reader's list with nothing said.
 *
 * The rule for membership is the one the component can honestly speak to: a reason belongs here when the rows are real
 * and the LIST is not what the reader asked for - it stopped short, came from a fallback, or was cut. A reason about the
 * account rather than the list (`entitlement-unknown`) does not belong here, and neither do the empty answers: those
 * carry no rows, and the error block above the list already owns them.
 */
export const NOTICE_DEGRADED_REASONS: ReadonlySet<string> = new Set([
  "deadline-fallback",
  "pool-timeout",
  "pool-timeout-fallback",
  "lean-text-skip",
  // The search route's own cuts (24 Dec reasons the component already speaks to, 29 Dec added here so the notice opens
  // at all): the filters are intact and the list stopped early.
  "query-timeout",
  "continuation-timeout",
  "handler-deadline",
  "wrapper-deadline",
  "deadline-read-timeout",
  "rung-unavailable",
]);

/**
 * The `relaxed` field of an answer, validated, with the labels the reader will read.
 *
 * The server writes both halves. If it ever sends rungs without labels, the words are derived here with the same
 * function the server uses (`rungLabels`), because the alternative is rendering "these filters: " after a colon - a
 * silent mix wearing the shape of a disclosure.
 */
export function relaxedFromBody(raw: unknown): { rungs: string[]; labels: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const rungs = Array.isArray((raw as any).rungs)
    ? (raw as any).rungs.filter((r: unknown): r is string => typeof r === "string" && r.trim().length > 0)
    : [];
  if (rungs.length === 0) return null;
  const sent = Array.isArray((raw as any).labels)
    ? (raw as any).labels.filter((l: unknown): l is string => typeof l === "string" && l.trim().length > 0)
    : [];
  return { rungs, labels: sent.length > 0 ? sent : rungLabels(rungs) };
}

/** True when a rows-carrying degraded answer owes the reader the line above the list. Exported for the page's own
 * load-more branch, which used to open the notice for ANY degraded answer and so manufactured the "wider than your
 * filters" sentence for reasons it did not recognise. */
export function raisesDegradedNotice(reason: unknown): boolean {
  return typeof reason === "string" && NOTICE_DEGRADED_REASONS.has(reason);
}

/**
 * The server's own statement of which serve a degraded answer was (`x-cm-degraded-source`, owner 17 Dec). Only the two
 * values the route writes are accepted: anything else - an older answer that predates the header, a proxy that dropped
 * it - is null, which the report treats as "not stated" rather than as either answer.
 */

export function degradedSourceFromHeader(raw: string | null | undefined): "cache" | "fresh" | null {
  return raw === "cache" || raw === "fresh" ? raw : null;
}

/** `Retry-After` as milliseconds, in either of its two legal forms (delta-seconds, or an HTTP-date). */
export function retryAfterMs(res: Response): number | null {
  const raw = res.headers?.get?.("Retry-After");
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const at = new Date(trimmed).getTime();
  if (!Number.isFinite(at)) return null;
  return Math.max(0, at - Date.now());
}

/**
 * A bounded wait that a parent abort ends immediately: a query change is not a reason to sit out a rate limit.
 *
 * The timer and the listener are both released in the `finally`, in this function's own scope - the same shape
 * `withStallGuard` uses, which is what the lifecycle-cleanup contract reads. A wait that is cut short leaves nothing
 * behind, so a reader who changes filters mid-wait does not leave a pending timer holding the page.
 */
async function waitFor(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return;
  let wake: (() => void) | undefined;
  const slept = new Promise<void>((resolve) => {
    wake = resolve;
  });
  const timer = setTimeout(() => wake?.(), ms);
  const onAbort = () => wake?.();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await slept;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * Saved constraints AND transient sheet lists. Exclusions add up; two inclusion lists intersect. An empty
 * intersection must match nothing, so it becomes include {saved} + exclude {saved} (empty by contract).
 */
export function mergeFeedConstraints(
  saved: { excludedTitles?: string[]; includedCompanies?: string[]; excludedCompanies?: string[]; datePosted?: string | null } | null | undefined,
  transient: { excludedTitles?: string[]; includedCompanies?: string[]; excludedCompanies?: string[] }
): SavedFeedConstraints {
  const s = normalizeFeedConstraints(saved);
  const t = normalizeFeedConstraints(transient);
  let included = s.includedCompanies.length ? s.includedCompanies : t.includedCompanies;
  let excluded = [...s.excludedCompanies, ...t.excludedCompanies];
  if (s.includedCompanies.length && t.includedCompanies.length) {
    const wanted = new Set(t.includedCompanies.map((n) => n.toLowerCase()));
    included = s.includedCompanies.filter((n) => wanted.has(n.toLowerCase()));
    if (!included.length) {
      included = s.includedCompanies;
      excluded = [...excluded, ...s.includedCompanies];
    }
  }
  return normalizeFeedConstraints({
    excludedTitles: [...s.excludedTitles, ...t.excludedTitles],
    includedCompanies: included,
    excludedCompanies: excluded,
    datePosted: s.datePosted,
  });
}

/**
 * Fetches live active jobs from Supabase with strict server/payload-level Pro gating.
 * When isPro is false, gated fields (company, salary, apply_url, description, skills)
 * are NEVER queried or included in the network response.
 * When sortBy is "match", computes fit across the full corpus on the server/DB.
 */
const CLIENT_MATCH_POOL = 1000;

/**
 * Rows one feed read asks for: the pool the cards are ranked from, and the window each tail read walks.
 *
 * Owner, 11 Dec, measured on the live signed-in page and confirmed by the plan: the window decides the plan. The
 * same predicate at LIMIT 1000 reads the whole active set (665k rows removed by filter, 22k heap fetches) to keep
 * 1,827; at LIMIT 25 the planner walks the posted_at index and stops. The page draws 25 cards and its load-ahead
 * fetches two more pages, so one number covers the first screen, the ahead pages and headroom for ranking - and
 * both halves of the page use it, because a pool of 200 feeding tails of 1000 was protection by accident.
 */
const FEED_READ_WINDOW = 200;

/**
 * How far one session may walk past the composed pool, in cards. This is not the reader's end: the tail ends
 * when the corpus does - an empty window, or nothing left below the cursor. This is the ceiling that stops one
 * session draining the corpus.
 *
 * Owner, 12 Dec: "han thk he but mereko unlimited jobs chyiye" - the feed must not stop while rows are left.
 * The 200 that stood here stopped it 8 pages past the pool at the default page size, which is a wall a reader
 * reaches. 20,000 cards is 400 tail requests at the maximum page size of 50: nobody scrolling with intent gets
 * there, and one scraper session is capped at 20,000 rows rather than a whole category (engineering in India
 * alone is 86,215 active rows today). Cost per request does not grow with depth - the tail is a keyset read of
 * at most one page - so this constant buys abuse protection, not latency.
 *
 * It does NOT land on its own, and the reason is the opposite of what the number suggests. The tail is the corpus
 * newest-first, not the reader's matches, so a large bound over a tail that does not apply the same admission rules as
 * the pool would keep a list full by serving rows the reader's filters exclude. That is padding, which is the failure
 * this whole line of work exists to remove. Before this bound is raised anywhere, the tail read must go through the
 * same admission the pool does - skill exclusion and the eligibility filter, one helper, so a refill cannot re-serve a
 * row the pool dropped. If the tail read cannot reach that helper, the helper moves; the constant does not.
 */
export const TAIL_SESSION_CARD_BOUND = 20000;

/** Where the feed tail stopped: the (posted_at, id) of the last tail card served. */
export interface FeedTailCursor {
  at: string | null;
  id: string;
}


// The cursor lives in src/lib/pagination/feedTailCursor.ts so the route that serves the tail server-side uses the
// same encoding rather than a second one. Re-exported here for the browser path that still reads it.
import { encodeFeedTailCursor, parseFeedTailCursor } from "@/lib/pagination/feedTailCursor";
import { otherCategoryClause } from "@/lib/jobs/otherCategory";
export { encodeFeedTailCursor, parseFeedTailCursor };

/** Everything strictly older than the anchor row, in the tail's own order (posted_at desc, nulls last, id desc). */
function applyFeedTailKeyset<T>(query: T, anchor: { at: string | null; id: string }): T {
  const q = query as any;
  if (!anchor.at) return q.is("posted_at", null).lt("id", anchor.id);
  return q.or(
    `posted_at.lt.${anchor.at},and(posted_at.eq.${anchor.at},id.lt.${anchor.id}),posted_at.is.null`
  );
}

export async function getLiveJobs(options: GetJobsOptions = {}): Promise<GetJobsResult> {
  // One reference instant per response: every score and revision below is computed at it.
  const scoredAt = Date.now();
  const isLegacyBehavior =
    process.env.NODE_ENV === "test" &&
    process.env.__CAREERMONKE_LEGACY_JOBS_SERVICE === "true";
  const {
    page = 1,
    pageSize = 25,
    category,
    representedCategories,
    search,
    remoteOnly,
    isPro = false,
    sortBy = "newest",
    candidate,
    preferences,
    location,
    level,
    jobType,
    workModel,
    datePosted,
    countryCode,
    countryChosen: countryChosenFlag,
    experience,
    salaryMin,
    salaryCurrency,
    sourceType,
    company,
    excludedTitles,
    includedCompanies,
    excludedCompanies,
    requiredYears: explicitYears,
    jobFunctionCategory,
    jobFunctionSection,
    jobFunctionPill,
    cursor,
    tailCursor,
  } = options;

  // One value for the whole request: the caller's (the server's own answer), else this environment's.
  const countryEquality = options.countryEqualityOnly ?? countryEqualityOnly();

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const isMatchSort = sortBy === "match";
  const relevanceTerms = isMatchSort
    ? extractCandidateRelevanceTerms(candidate, preferences)
    : [];
  // Match sort goes to /api/jobs/recommended whether or not there is a resume. The route ranks server-side for both
  // (`recommended/route.ts:842`, `isPersonalized || hasResume`), and a resume reader with filters used to fall through
  // to /api/jobs/search, which does not rank by relevance at all - it orders in the database and attaches a display
  // score. Routing them here keeps the list ranked and stops the browser ranking a 5 s pool.
  const isRecommendedWithoutResume = isMatchSort;

  // Applying SAVED constraints is an owner decision (savedFeedConstraintsEnforced, default off): until
  // enabled nothing saved narrows the feed. When enabled they travel only with the personalized feed's
  // preferences (Recommended tab / match sort); the saved date window AND the browsing one: the narrower
  // wins. Company predicates need the server (jobs_public has no company column).
  // Transient list filters from the Jobs filter sheet ride the same owner gate and are AND-ed with the saved ones.
  const feedConstraints = savedFeedConstraintsEnforced()
    ? mergeFeedConstraints(preferences, { excludedTitles, includedCompanies, excludedCompanies })
    : normalizeFeedConstraints(null);
  // Saved level: same owner gate and personalized-feed scope as the other saved constraints. An explicit
  // browse level overrides it (no intersection). Unknown job titles follow the existing level predicate.
  const effectiveLevelRaw = resolveEffectiveLevel(level, preferences?.experienceLevel, { enforced: savedFeedConstraintsEnforced(), personalized: isMatchSort });
  const effectiveLevel = Array.isArray(effectiveLevelRaw) ? effectiveLevelRaw.join(",") : effectiveLevelRaw;
  // Saved inputs the search route applies too. They used to be gated on the match sort, so switching the sort to
  // Most recent silently dropped the reader's excluded skills, industries, required years and exclusions (audit,
  // 13 Dec: the newest request carried only jobType, country_code and sortBy). A sort reorders the same question;
  // it does not get to ask a smaller one.
  const savedInputsApply = savedFeedConstraintsEnforced() && preferences?.advancedPreferencesAvailable !== false;
  // Saved required-years range: same owner gate and saved-input scope; storage must exist.
  const savedYears = savedInputsApply
    ? normalizeRequiredYearsRange({ min: preferences?.requiredYearsMin, max: preferences?.requiredYearsMax })
    : normalizeRequiredYearsRange(null);
  // An explicit drawer choice overrides the saved range (inherit keeps it, any clears it) and rides the same owner gate.
  const requiredYears = savedFeedConstraintsEnforced() ? resolveRequiredYears(explicitYears, savedYears) : savedYears;
  // Saved excluded skills: same gate and scope (Free and Pro alike); decided by the server before paging.
  const excludedSkills = savedInputsApply
    ? normalizeSkillList(preferences?.excludedSkills)
    : [];
  // Saved industries (real companies.industry sector ids) and saved company types (real companies.category ids):
  // same gate and scope as excluded skills. Two axes, one predicate: the RPC takes both.
  const industryGate = savedInputsApply;
  const industriesInclude = industryGate ? normalizeIndustryIds(preferences?.preferredIndustries) : [];
  const industriesExclude = industryGate ? normalizeIndustryIds(preferences?.excludedIndustries) : [];
  const companyTypesInclude = industryGate ? normalizeCompanyTypes(preferences?.preferredCompanyTypes) : [];
  const companyTypesExclude = industryGate ? normalizeCompanyTypes(preferences?.excludedCompanyTypes) : [];
  const industriesActive = industriesInclude.length > 0 || industriesExclude.length > 0 || companyTypesInclude.length > 0 || companyTypesExclude.length > 0;
  // Owner 9 Dec exclusions (clearance/citizen/IC-manager/staffing): same gate; the server ignores them while its flag is off.
  const prefExclusions = industryGate ? preferences?.preferenceExclusions : undefined;
  const effectiveDatePosted = stricterDatePosted(datePosted, feedConstraints.datePosted) ?? undefined;

  const baseUrl = options.baseUrl ?? (typeof window !== "undefined" ? "" : (process.env.TEST_BASE_URL || ""));
  const hasServerFilter = Boolean(hasFeedConstraints(feedConstraints) || isRequiredYearsRangeActive(requiredYears) || excludedSkills.length > 0 || industriesActive || preferenceExclusionsActive(prefExclusions ?? {}) || (search && search.trim()) || (company && company.trim()) || salaryMin || (sourceType && sourceType !== "all") || cursor);
  // A reader whose filters come from their saved profile (country, job type, work model, level, location, remote-only,
  // category, date window) used to stay on the browser pool path: none of those is in hasServerFilter, so the client
  // fetched up to 1000 jobs_public rows and ranked them in the browser - measured at 5.2 s for one pool query on
  // 12 Dec. Those are exactly the filters the server routes understand, so they count as a reason to use the server.
  const identityFiltersActive = Boolean(
    (countryCode && countryCode !== "all") ||
    (jobType && jobType !== "all") ||
    (workModel && workModel !== "all") ||
    (level && level !== "all") ||
    (location && location !== "all") ||
    remoteOnly ||
    (category && category !== "all") ||
    // A job-function pick is a server filter: the browser pool reads jobs_public, which has no job_function columns,
    // so without this a pick alone could be answered by the unfiltered pool.
    Boolean(jobFunctionCategory || jobFunctionSection || jobFunctionPill) ||
    effectiveDatePosted ||
    isRequiredYearsRangeActive(requiredYears)
  );
  const shouldUseServer = (typeof window !== "undefined" || Boolean(baseUrl)) && (hasServerFilter || identityFiltersActive || !candidate || relevanceTerms.length === 0);
  // Why the preview list below is being served *instead of* the search the reader asked for. Null on the ordinary
  // preview path (a guest browsing with no server): there the list is the answer, not a fallback. A failure sets it,
  // and the list then renders with the notice above it rather than passing itself off as the reader's search.
  let previewFallback: "preview-fallback" | null = null;
  if (shouldUseServer) {
    try {
      // Two attempts, not one. This read can fail transiently - a storage lock, a token refresh in flight - and the
      // failure used to be silent: the request went out with no Authorization header, and the route resolves identity
      // from that header alone (recommended/route.ts:3245), so it answered as a guest and every card printed its
      // no-score state for a signed-in reader. The page already retries this symptom in two places
      // (page.tsx:1262-1280 before the gate opens, page.tsx:1966-1968 for a page the server stamped not-computed);
      // the fetch path did not. Only a throw is retried: a null session is a guest, which is an answer, not a
      // failure, and retrying it would double every guest's first request.
      // One read, and one refresh attempt when the read finds nothing: a null from getSession is not a guest (see
      // sessionAccessToken). This is the read that decides whether the route personalizes the feed at all.
      const token = await sessionAccessToken();
      const headers: Record<string, string> = {};
      if (token) {
        headers["Authorization"] = `Bearer ${token}`;
      }

      // Wire recommendations into the real production path:
      // When user requests match/recommended jobs without an uploaded resume, call /api/jobs/recommended
      if (isRecommendedWithoutResume) {
        const recParams = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
        });
        // The feed's continuation cursor. The page hands back the server's nextCursor and passes it in as `cursor`;
        // without this line the recommended branch dropped it on the floor and paged by number into a list the server
        // rebuilds per request. Measured live on 5a19dcf5: nine feed requests from the browser, not one with a cursor,
        // and the list stalled at 131 cards while the server was returning a working cursor on every page.
        if (cursor) recParams.set("cursor", cursor);
        if (preferences?.roles?.length) recParams.set("roles", preferences.roles.join(","));
        if (preferences?.experienceLevel) recParams.set("experienceLevel", preferences.experienceLevel);
        // A saved Work model the reader removed arrives as workModel="all". It is not a hard filter, so there is
        // no clause to drop - but it is a RANKING input, and a chip you can dismiss that still reorders the list
        // is the same lie as one that still filters. If they removed it, it stops being used.
        if (preferences?.remotePreference && !isExplicitClear(workModel)) recParams.set("remotePreference", preferences.remotePreference);
        // A chosen country wins: the saved locations are a place preference, and sending them beside an explicit
        // country answers the saved place instead of the chosen one. Not sent, not deleted.
        const countryChosen = Boolean(countryChosenFlag && countryCode && countryCode !== "all");
        if (preferences?.locations?.length && !countryChosen) recParams.set("locations", preferences.locations.join(","));
        // One job-type value per request. jobType === "all" is the reader clearing a saved Job type chip: the
        // saved list must not ride along. An explicit choice ("internship" on the bar) must not ride along either:
        // the route reads employmentTypes BEFORE jobType (recommended/route.ts), so sending both answered the
        // saved full-time value and silently discarded the choice the reader had just made (audit, 13 Dec).
        const explicitJobType = Boolean(jobType) && !isExplicitClear(jobType);
        if (preferences?.employmentTypes?.length && !explicitJobType && !isExplicitClear(jobType)) recParams.set("employmentTypes", preferences.employmentTypes.join(","));
        // One salary floor per request, and the reader's own control wins.
        //
        // Main, 19 Dec 2026, live on 08d6c826: a reader with a saved 800000 moved the control to 12L, the chip read
        // Rs12L+, and the request carried BOTH minSalary=800000 and salaryMin=1200000 - and the route reads minSalary
        // first, so the feed answered the saved floor while the control showed the chosen one. That is a silently
        // wrong filter, worse than the invisible floor #2799 fixed.
        //
        // The line this replaces preferred the saved row over the live control (`preferences.minSalary ?? salaryMin`),
        // which is the same shape as the job-type and country bugs fixed directly above: the route reads the saved
        // name first, so sending both answered the saved value and discarded the choice the reader had just made.
        // A control that names a floor sends only `salaryMin`; only a request that names none falls back to the saved
        // row, under the name the route has always read for it.
        const explicitSalaryMin = salaryMin && Number(salaryMin) > 0 ? String(salaryMin) : "";
        if (explicitSalaryMin) {
          recParams.set("salaryMin", explicitSalaryMin);
          // The floor travels with the currency it was typed in. Without this the recommended request carried the
          // number alone, the route fell back to the saved answer and then to USD, and an INR reader's Rs 8L became a
          // $800,000 floor that excludes every Indian row stating a salary. The search builder has sent this beside its
          // floor all along (params.set("salaryMinCurrency", ...) below); the recommended one never did.
          if (salaryCurrency && String(salaryCurrency).trim()) {
            recParams.set("salaryMinCurrency", String(salaryCurrency).trim().toUpperCase());
          }
        } else {
          const prefMinSalary = preferences?.minSalary ?? (preferences as any)?.min_salary ?? "";
          if (prefMinSalary) recParams.set("minSalary", String(prefMinSalary));
        }
        // An explicit clear (countryCode="all", what the bar sends when a saved country is removed) must not be
        // undone here. The route reads countryCode before country_code, so sending the saved row beside the clear
        // answered the saved country and the dismissal never applied: a reader who picked San Francisco on the
        // globe still got their saved Country=IN and an empty feed. With the clear sent alone, the route's own
        // countryCleared branch (recommended/route.ts) drops the saved country for that request.
        if (countryChosen) {
          // The reader's choice, not the saved row: `preferences.country` used to win here, which is how a Country: US
          // bar sent countryCode=India. The route reads countryCode before country_code, so this is the one that counts.
          recParams.set("countryCode", String(countryCode));
        } else if (!isExplicitClear(countryCode)) {
          const prefCountry = (preferences as any)?.country ?? (preferences as any)?.countryCode ?? countryCode;
          if (prefCountry && prefCountry !== "all") recParams.set("countryCode", String(prefCountry));
        }
        if (category && category !== "all") recParams.set("category", category);
        // The job function travels on the recommended feed too (24 Dec 2026). It never did: the search branch has set
        // these three since 20 Dec, the recommended branch never did, so a pill pick reached the URL and stopped there.
        // Measured live on careermonke.com: the URL carried jobFunctionPill=Clinical Research Associate and the page
        // asked /api/jobs/recommended with countryCode and jobType only, so the list came back unfiltered and the
        // reader saw a pick that did nothing. The route has read all three params all along (recommended/route.ts:998);
        // it was the request that never carried them.
        if (jobFunctionCategory) recParams.set("jobFunctionCategory", jobFunctionCategory);
        if (jobFunctionSection) recParams.set("jobFunctionSection", jobFunctionSection);
        if (jobFunctionPill) recParams.set("jobFunctionPill", jobFunctionPill);
        if (remoteOnly) recParams.set("remoteOnly", "true");
        if (location && location !== "all") recParams.set("location", location);
        if (effectiveLevel && effectiveLevel !== "all") {
          const normLevel = formatExperienceLevels(parseExperienceLevels(effectiveLevel));
          if (normLevel) recParams.set("level", normLevel);
        }
        // An explicit clear travels too: without the parameter the route falls back to the saved value.
        if (jobType) recParams.set("jobType", jobType);
        if (workModel) recParams.set("workModel", workModel); // "all" too: a clear, as for the job type above
        // The country travels under BOTH spellings, and they are not duplicates (29 Dec 2026).
        // `countryCode` above is the reader's effective country - the saved row when they have not chosen, their
        // choice when they have - and the route uses it to scope the feed. `country_code` is set only when the caller
        // passed an explicit country, and the route's strict filter reads that spelling alone: it is what drops the
        // worldwide-remote rows a country-filtered page must not show. Removing it as a duplicate was measured and
        // wrong - countryCode=IN alone returned five rows where the page had three, the two extra being worldwide
        // remote postings. (The search builder sends `country_code` alone; that route reads all three spellings.)
        if (countryCode) recParams.set("country_code", countryCode);
        if (effectiveDatePosted) recParams.set("datePosted", effectiveDatePosted);
        appendFeedConstraintParams(recParams, feedConstraints);
        appendRequiredYearsParams(recParams, requiredYears);
        appendExcludedSkillParams(recParams, excludedSkills);
        appendIndustryParams(recParams, industriesInclude, industriesExclude);
        appendCompanyTypeParams(recParams, companyTypesInclude, companyTypesExclude);
        appendPreferenceExclusionParams(recParams, prefExclusions);
        if (experience && experience !== "all" && experience.toLowerCase() !== "all experience") recParams.set("experience", experience);
        // The bands the Experience control asks for, in the server's own vocabulary (24 Dec 2026). Sent alongside the
        // old value, not instead of it: the flag is off until the predicate is verified, and while it is off the server
        // ignores this parameter and the page's own re-filter still answers the reader.
        const experienceBands = bandsForExperienceValue(experience);
        if (experienceBands.length) recParams.set("yearsBands", experienceBands.join(","));
        if (salaryMin) recParams.set("salaryMin", String(salaryMin));
        if (salaryMin && options.belowFloor) recParams.set("belowFloor", "1");
        if (sourceType && sourceType !== "all") recParams.set("sourceType", sourceType);
        if (company && company.trim() && company.toLowerCase() !== "all") recParams.set("company", company.trim());
        if (search && search.trim()) recParams.set("search", search.trim());
        // The reader's own sort (26 Dec 2026). The route has to be told which order to build: it never read a sort at
        // all, so `newest` and `match` asked the same question and the page re-ordered the twenty-five rows it had.
        // Sent in the server's own vocabulary (`sort`), not the client's (`sortBy`), which the search route uses.
        if (sortBy) recParams.set("sort", sortBy);

        // A failed request is a retryable error, never a silently unpersonalized or empty feed.
        // The stall guard bounds the wait: a hung request becomes the same retryable degraded
        // result instead of infinite skeletons (owner report 6 Dec). Owner report 9 Dec: a cold
        // page that answers in 15s must land, not render as an error, so a stall or transport
        // failure now gets one bounded retry before the degraded state.
        const recommendedUrl = `${baseUrl}/api/jobs/recommended?${recParams.toString()}`;
        const fetchRecommended = (signal: AbortSignal) => fetch(recommendedUrl, { headers, signal });

        // One attempt at the personalized page.
        //
        // Owner report 9 Dec (signed-in first load, saved filters): the route's pool watchdog answers
        // 200 + degraded:"pool-timeout" + an empty list when its pool budget is spent. That is not a
        // stall (nothing aborts, so the stall guard never fires) and not a 503 (the only status that
        // used to retry), so a single request became "Couldn't load jobs" at ~10s with no second
        // attempt. The condition is as transient as a 503 (the route says so itself: a second request
        // usually gets a plain pool), so it is retryable here too. One retry, then the degraded state.
        const attemptRecommended = async (
          retryStalls: boolean
        ): Promise<
          | { retryable: true; rateLimited?: boolean; retryAfterMs?: number | null; failureReason?: FeedFailureReason | null; degradedEmpty?: GetJobsResult; degradedReason?: string | null }
          | { retryable: false; result: GetJobsResult }
        > => {
          let recRes: Response | null = null;
          try {
            recRes = retryStalls
              ? await withStallGuardRetry(options.signal, fetchRecommended)
              : await withStallGuard(options.signal, fetchRecommended);
          } catch {
            // An abort is the caller changing its mind, not a failure of the feed (28 Dec 2026). A filter change or a
            // re-render aborts the request it replaced; read as a failure it sent the page through a second dead
            // attempt and then painted "couldn't load jobs" over a list that was fine. Only an abort that is OURS is
            // treated this way: the caller's own signal is the one that fired. A rejection with that signal still live
            // came from somewhere else, and that failure keeps today's path.
            if (options.signal?.aborted) return { retryable: false, result: ABORTED_JOBS_RESULT };
            recRes = null;
          }
          if (!recRes) return { retryable: true };
          if (recRes.status === 403) {
            // A rejected request is an authorization answer, not a load failure: it carries which
            // surface it belongs on, so the page never paints "no jobs" for it.
            return {
              retryable: false,
              result: {
                jobs: [],
                totalCount: null,
                nextCursor: null,
                hasNextPage: false,
                error: "forbidden",
                forbiddenSurface: await readForbiddenSurface(recRes),
              },
            };
          }
          if (recRes.status === 400) {
            // A caller error cannot succeed on a retry, so it must not become the generic degraded state with a
            // Retry button that is guaranteed to fail. The route names the code; the page acts on it.
            const badBody: any = await recRes.json().catch(() => null);
            if (badBody?.code === "UNKNOWN_CATEGORY") {
              return {
                retryable: false,
                result: {
                  jobs: [],
                  totalCount: null,
                  nextCursor: null,
                  hasNextPage: false,
                  error: "unknown-category",
                  invalidCategory: String(badBody.category || category || ""),
                },
              };
            }
            // Every other 400 is a caller error too: the request the page built is malformed (an invalid industry
            // or excluded-skills param). A second attempt re-sends the same malformed request, so it cannot succeed;
            // it only spends a request and a tick of the reader's own rate-limit budget on an answer we already have.
            // One attempt, and the same card the reader sees today.
            log.warn("Recommended endpoint rejected the request (400); answering it once, without a retry", {
              routeError: typeof badBody?.error === "string" ? badBody.error : null,
            });
            return {
              retryable: false,
              result: {
                jobs: [],
                totalCount: null,
                nextCursor: null,
                hasNextPage: false,
                error: "bad-request",
              },
            };
          }
          if (recRes.status === 429) {
            // A rate limit is not a load failure and it is not a reason to paint the feed twice for nothing: a short
            // one is waited out and asked once more, a long one is the retry card straight away (owner, 13 Dec).
            const wait = retryAfterMs(recRes);
            log.warn("Recommended endpoint is rate limited", { retryAfterMs: wait });
            return { retryable: true, rateLimited: true, retryAfterMs: wait };
          }
          if (!recRes.ok) {
            // The route names the read it could not complete. Carry that name to the page: "a temporary issue
            // querying the jobs directory" is the wrong story for a filter or preference read, and the status alone
            // cannot tell the reader which one failed. A body that does not name a known read stays unnamed.
            const { error: serverError, degraded: degradedName } = await readErrorBody(recRes);
            const failureReason = feedFailureReasonFromServerError(serverError);
            // A 503 is not one failure, and it can carry the route's own name for the one it is: the deadline fallback
            // answers `degraded: "deadline-empty"` in the body and on `x-cm-degraded` (deadlineFallback.ts:587, :770).
            // Reading only `error` threw that name away, so a deadline was painted with the generic sentence - the
            // reader was told "a temporary issue querying the jobs directory" about a read that had simply run out of
            // time, and the page could not say the one true thing: this filter set is too slow right now.
            log.warn(`Recommended endpoint responded with status ${recRes.status}; one retry before the degraded state.`, {
              failureReason,
              degradedReason: degradedName,
            });
            return { retryable: true, failureReason, degradedReason: degradedName };
          }
          const json = await recRes.json();
          const rows = (json.jobs || []).map(normalizeLeanWireRow);
          const degraded = Boolean(json.degraded);
          // The reason the server publishes on its own header, used when the body did not carry a name. A degraded
          // answer whose reason arrives as anything but a string is what produced "degraded answer carried 25 rows:
          // unnamed" on real readers' pages (Sentry CAREERMONKE-9), and an unnamed event cannot be acted on.
          const degradedHeader = recRes.headers.get("x-cm-degraded");
          // The reason, resolved once: the body's name when it has one, else the server's own header. The notice gate
          // below and the field the page reads must agree, and a body that says only `degraded: true` is a real shape
          // (Sentry CAREERMONKE-9: "degraded answer carried 25 rows: unnamed").
          const degradedReasonName = typeof json.degraded === "string" ? json.degraded : degradedHeader || null;
          // Owner 10 Dec: a degraded answer carries no total, and the rows we happen to hold are not a
          // total either. Keep it unknown (null) instead of substituting rows.length: an unknown count
          // shows nothing, a wrong one stops the feed early. Healthy answers keep the server's number.
          // An explicit null is the server saying the total is unknown (FEED_NO_COUNT): keep it null rather than
          // substituting the rows we hold, which would claim the whole result is one page long. An absent field
          // keeps the older fallback below.
          const count: number | null = typeof json.totalCount === "number"
            ? json.totalCount
            : json.totalCount === null ? null : degraded ? null : (json.jobs?.length || 0);
          // A degraded answer with no rows cannot fill a page: retry it. A degraded answer that does
          // carry rows is a real list and renders (owner: never blank rows we already have), marked
          // degraded so the notice shows.
          // A degraded answer with no rows is the pool running out of budget: a state, not a failure of the request and
          // not the end of the list. It is carried to the caller so the page can be given that state (keeper, 15 Dec:
          // 398 cards, then 200 + degraded + zero rows, then a 503, and the page was handed one anonymous "couldn't
          // load more" for what was a slow pool).
          const result = {
            jobs: rows,
            totalCount: count,
            // The server's anchor, passed through rather than dropped: this hard-coded null is why a degraded page
            // could not be continued even when the route had handed back a cursor.
            nextCursor: typeof json.nextCursor === "string" && json.nextCursor ? json.nextCursor : null,
            // With no total, a full page is the only honest evidence that more may follow.
            hasNextPage: typeof json.hasNextPage === "boolean" ? json.hasNextPage : count === null ? rows.length >= pageSize : (page * pageSize) < count,
            // Owner, 14 Dec: the flag is set whenever the server answered degraded, rows or not.
            isDegraded: degraded,
            ...(degraded
              ? {
                  degradedReason: degradedReasonName,
                  // The marks ride along with the state they explain, and only with it.
                  serverTiming: recRes.headers.get("server-timing"),
                  // And the server's own statement of which serve this was, which survives for a reader whose answer
                  // carries no marks at all.
                  degradedSource: degradedSourceFromHeader(recRes.headers.get("x-cm-degraded-source")),
                }
              : {}),
            // One signal for every fallback that serves rows (restated 20 Dec, live read on build 2475223960ae).
            // Owner, 14 Dec split this: the deadline fallback raised the notice, and a pool fallback was left to mark
            // its own rows. Owner, 15 Dec then took every marking off the card ("nothing is written on a card to say a
            // filter gave way - no pill, no label, no tooltip"), so since that day a pool-timeout answer has carried no
            // signal to the reader at all: the response says x-cm-degraded, the page says everything is fine, and the
            // list is the relaxed pool rather than the ranked one (route.ts: relaxedFallbackPool covers pool-timeout and
            // pool-timeout-fallback). Measured: a live pool-timeout answer, 25 rows, five open, no notice rendered. The
            // notice is now the one surface, and the sentence stays the fallback's own (FeedDegradedNotice).
            ...(degraded && rows.length > 0 && raisesDegradedNotice(degradedReasonName) ? { widerSet: true } : {}),
            // The windowed pool serves the reader's filters over a shorter time range. Which range is a fact the answer
            // carries and the page did not use: without it a narrowed page reads as a short one.
            ...(typeof json.windowDays === "number" && json.windowDays > 0
              ? { windowedDays: json.windowDays }
              : (() => { const w = Number(recRes.headers?.get?.("x-cm-windowed")); return w > 0 ? { windowedDays: w } : {}; })()),
            // The server's entitlement answer for this request, so the page never has to gate the feed on
            // the client's own billing read.
            // The filters this page gave up, named. Emitted by the route and dropped here until now.
            ...(relaxedFromBody(json.relaxed) ? { relaxed: relaxedFromBody(json.relaxed) } : {}),
            ...(typeof json.isPro === "boolean" ? { isPro: json.isPro } : {}),
            // The route's own statement of this answer's order, passed through rather than dropped.
            ...(json.order === "ranked" || json.order === "recency" ? { order: json.order } : {}),
            ...(json.belowFloorAvailable ? { belowFloorAvailable: true } : {}),
          } as GetJobsResult;
          if (rows.length === 0 && degradedReasonName === SEARCH_DEADLINE_REASON) {
            // This request found no page, not zero matches. Return the named Retry state without another request.
            return { retryable: false, result: { ...result, isDegraded: true, error: "degraded", failureReason: "search-deadline" } };
          }
          if (degraded && rows.length === 0) return { retryable: true, degradedEmpty: result };
          // A degraded answer that cannot fill a page is the retryable state (the notice + Retry);
          // a degraded full page is a plain-pool fallback and renders as a normal list.
          // Owner-visible rule (QA live, 11 Dec): a response that carries rows renders its rows, degraded or not.
          // The recommended route answers 200 with x-cm-degraded and a full page when the pool query runs long,
          // and the page was painting the failure block over 25 real rows. The block is for zero rows only; a
          // degraded answer with no rows is still retried below, and the retryable state stays where it was.
          trackFeedImpression({ source: "recommended", params: recParams, jobIds: (json.jobs || []).map((j: any) => j?.id).filter(Boolean), totalCount: count });
          return { retryable: false, result };
        };

        const firstRecommended = await attemptRecommended(true);
        if (!firstRecommended.retryable) return firstRecommended.result;
        // A degraded answer with no rows is a state the page knows how to show (the notice, the rows it has, the cursor
        // it keeps). It is not worth a second request: a pool that ran out of budget does not get cheaper because the
        // reader pressed Retry, and spending the press on it is what turned a slow pool into "couldn't load more".
        if (firstRecommended.degradedEmpty) return firstRecommended.degradedEmpty;
        // A parent abort is the caller changing its mind: no retry, no second request, and no failure to report.
        if (options.signal?.aborted) return ABORTED_JOBS_RESULT;
        // Rate limited: wait out a short limit, and do not spend a second request on a long one.
        if (firstRecommended.rateLimited) {
          const wait = firstRecommended.retryAfterMs;
          if (wait !== null && wait !== undefined && wait > RATE_LIMIT_MAX_WAIT_MS) {
            log.warn("Recommended endpoint asked for a longer wait than a reader should sit through; showing the retry card", {
              retryAfterMs: wait,
            });
            // The wait is the whole answer: say it is a rate limit and how long it is, so the page can hold the Retry
            // until the route said it may ask again.
            return rateLimitedResult(wait);
          }
          if (typeof wait === "number") await waitFor(wait, options.signal);
          if (options.signal?.aborted) return ABORTED_JOBS_RESULT;
        }
        const secondRecommended = await attemptRecommended(false);
        if (!secondRecommended.retryable) return secondRecommended.result;
        // A second 429 is still the reader's own burst, not a broken feed: keep it named, with its wait.
        if (secondRecommended.rateLimited) return rateLimitedResult(secondRecommended.retryAfterMs ?? null);
        // A degraded-empty second attempt is still the pool's state, not an outage.
        if (secondRecommended.degradedEmpty) return secondRecommended.degradedEmpty;
        // Both attempts failed: the answer keeps the name the route gave, so the page can say which read it was.
        const failureReason = secondRecommended.failureReason ?? firstRecommended.failureReason ?? null;
        // The degraded name survives the failure too: without it the card cannot say which failure it is, and a
        // deadline-empty would read as an unnamed outage for the second request in a row.
        const degradedReason = secondRecommended.degradedReason ?? firstRecommended.degradedReason ?? null;
        return { ...DEGRADED_JOBS_RESULT, failureReason, ...(degradedReason ? { degradedReason } : {}) };
      }

      const params = new URLSearchParams({
        q: (search || '').trim(),
        page: String(page),
        pageSize: String(pageSize),
      });
      if (category && category !== "all") params.set("category", category);
      if (remoteOnly) params.set("remoteOnly", "true");
      if (location && location !== "all") params.set("location", location);
      if (effectiveLevel && effectiveLevel !== "all") {
        const normLevel = formatExperienceLevels(parseExperienceLevels(effectiveLevel));
        if (normLevel) params.set("level", normLevel);
      }
      if (jobType && jobType !== "all") params.set("jobType", jobType);
      const sentWorkModel = sendableWorkModel(workModel);
      if (sentWorkModel && sentWorkModel !== "all") params.set("workModel", sentWorkModel);
      if (effectiveDatePosted) params.set("datePosted", effectiveDatePosted);
      appendFeedConstraintParams(params, feedConstraints);
      appendRequiredYearsParams(params, requiredYears);
      appendExcludedSkillParams(params, excludedSkills);
      appendIndustryParams(params, industriesInclude, industriesExclude);
      appendCompanyTypeParams(params, companyTypesInclude, companyTypesExclude);
      appendPreferenceExclusionParams(params, prefExclusions);
      if (countryCode && countryCode !== "all") params.set("country_code", countryCode);
      if (experience && experience !== "all" && experience !== "All Experience") params.set("experience", experience);
      const searchExperienceBands = bandsForExperienceValue(experience);
      if (searchExperienceBands.length) params.set("yearsBands", searchExperienceBands.join(","));
      if (salaryMin && options.belowFloor) params.set("belowFloor", "1");
      if (salaryMin) {
        params.set("salaryMin", String(salaryMin));
        if (salaryCurrency && String(salaryCurrency).trim()) {
          params.set("salaryMinCurrency", String(salaryCurrency).trim().toUpperCase());
        }
      }
      if (sourceType && sourceType !== "all") params.set("sourceType", sourceType);
      if (company && company !== "all") params.set("company", company);
      // The job function travels on Most recent too. The sort reorders the same question; it must not ask a smaller one.
      // This builder never set these three, so a Product pick on Most recent asked /api/jobs/search for every function.
      if (jobFunctionCategory) params.set("jobFunctionCategory", jobFunctionCategory);
      if (jobFunctionSection) params.set("jobFunctionSection", jobFunctionSection);
      if (jobFunctionPill) params.set("jobFunctionPill", jobFunctionPill);
      if (cursor) params.set("cursor", cursor);
      if (sortBy) params.set("sortBy", sortBy);
      if (options.eligibility) params.set("eligibility", options.eligibility);
      if (options.currency) params.set("currency", options.currency);

      // Stable search session (server flag OFF by default: no session is ever held, so no header is ever sent).
      const sessionToken = sessionTokenFor(params);
      const searchUrl = `${baseUrl}/api/jobs/search?${params.toString()}`;
      const requestSearch = () =>
        fetch(searchUrl, { headers: sessionToken ? { ...headers, [SESSION_HEADER]: sessionToken } : headers, signal: options.signal });
      const searchAttemptStartedAt = Date.now();
      let res = await requestSearch();
      let json: any = null;
      let bodyUnreadable = false;
      if (res.ok) {
        try {
          json = await res.json();
        } catch (readErr) {
          // An abort is the caller changing its mind, never a damaged body: no re-request, and no fall-through
          // to the direct query, which would turn a cancelled page into a degraded one.
          if (options.signal?.aborted) throw readErr;
          // The server answered 200 and the body did not survive the trip. That is a failed read of THIS
          // response, not a failed search, so read the same URL once more before calling the search failed.
          // Exactly one re-request per attempt: a second damaged body ends the search as degraded, honestly.
          res = await requestSearch();
          if (res.ok) {
            try {
              json = await res.json();
            } catch (readErr2) {
              if (options.signal?.aborted) throw readErr2;
              bodyUnreadable = true;
            }
          }
        }
      }
      // A rate limit is the one failure that must never reach the public-preview fallback below: that answers with a
      // different, unranked list and no notice, which reads as success. Owner, 13 Dec: wait out a short limit and ask
      // once more; a long one, or a second 429, is the retry card.
      if (res.status === 429) {
        const wait = retryAfterMs(res);
        if (wait !== null && wait <= RATE_LIMIT_MAX_WAIT_MS) {
          await waitFor(wait, options.signal);
          res = await requestSearch();
          if (res.ok) {
            try {
              json = await res.json();
            } catch (retryReadErr) {
              if (options.signal?.aborted) throw retryReadErr;
              bodyUnreadable = true;
            }
          }
        }
        if (res.status === 429) {
          await res.json().catch(() => ({}));
          log.warn("Search route is rate limited; serving the retry state instead of a different list", { retryAfterMs: wait });
          return rateLimitedResult(wait);
        }
      }
      // A 503 is the search route's own degraded answer - which is exactly what one transient upstream blip
      // becomes (a gateway 5xx, a dropped connection) - and it used to be final here while every other non-ok
      // status got the public-preview fallback below. One bounded re-request first: a single blip must not turn
      // into "Couldn't load jobs", and the second answer, whatever it is, then follows the ordinary path.
      // The retry stops being free when the first attempt was already slow. A 503 that took longer than
      // SEARCH_503_RETRY_BUDGET_MS is a genuinely loaded server, and re-requesting it would double the worst-case wait
      // for the reader who has already waited longest. Owner, 11 Dec: no 503s and no slower page.
      if (res.status === 503 && Date.now() - searchAttemptStartedAt <= SEARCH_503_RETRY_BUDGET_MS) {
        res = await requestSearch();
        if (res.ok) {
          try {
            json = await res.json();
          } catch (retryReadErr) {
            if (options.signal?.aborted) throw retryReadErr;
            bodyUnreadable = true;
          }
        }
        if (res.status === 503) {
          // Still degraded after one retry: the route really is down. Answer the degraded state directly instead
          // of dropping to the public-preview fallback - a narrower, staler feed served silently is worse than an
          // honest "try again", and the page's own Retry is the recovery.
          await res.json().catch(() => ({}));
          return {
            jobs: [],
            totalCount: null,
            nextCursor: null,
            hasNextPage: false,
            isDegraded: true,
            error: "degraded",
          };
        }
      }
      if (res.status === 403) {
        return {
          jobs: [],
          totalCount: null,
          nextCursor: null,
          hasNextPage: false,
          error: "forbidden",
          forbiddenSurface: await readForbiddenSurface(res),
        };
      }
      if (res.ok && !bodyUnreadable) {
        rememberSearchSession(params, json);
        trackFeedImpression({ source: "search", params, jobIds: (json.jobs || []).map((j: any) => j?.id).filter(Boolean), totalCount: json.totalCount ?? null });
        // A partial page is a cut page, and it must say so (24 Dec). The route answers one with 200, the rows it
        // found, `partial: true` and `partialReason` = budget | deadline | ladder, and marks it x-cm-partial. Nothing
        // in this client read any of it, so a page that stopped short rendered as an ordinary list: the exact shape
        // the owner named, something wrong presented as right. Same surface and vocabulary as the degraded answers -
        // the notice above the rows, with the retry - because it is the same fact about the page.
        const searchRows = (json.jobs || []).map(normalizeLeanWireRow);
        const partialReasonName =
          json.partial === true
            ? (typeof json.partialReason === "string" && json.partialReason ? json.partialReason : (res.headers?.get?.("x-cm-partial") || null))
            : null;
        const searchDegradedReason = typeof json.degraded === "string" ? json.degraded : partialReasonName;
        return {
          jobs: searchRows,
          ...resolveSearchTotal(json),
          nextCursor: json.nextCursor ?? null,
          hasNextPage: Boolean(json.hasNextPage),
          // Same rule on the search parse path: rows in hand are the answer, and the block is for zero rows.
          isDegraded: (Boolean(json.degraded) || partialReasonName !== null) && searchRows.length === 0,
          // The notice is for a page that carries rows: it is a statement about the list, and there is no list to
          // make it above when the answer is empty (the block and its retry are that case).
          ...(partialReasonName !== null && searchRows.length > 0
            ? { widerSet: true, degradedReason: searchDegradedReason }
            : {}),
          // The statement-timeout ladder answers a 200 with the reader's filters narrowed to a posted_at window, and it
          // names the window in the body and the header. A page that does not say so is shorter than the corpus for a
          // reason the reader cannot see (route.ts:1923, x-cm-windowed).
          ...(typeof json.windowDays === "number" && json.windowDays > 0
            ? { windowedDays: json.windowDays }
            : (() => { const w = Number(res.headers?.get?.("x-cm-windowed")); return w > 0 ? { windowedDays: w } : {}; })()),
          appliedEligibility: json.appliedEligibility || null,
          ...(json.belowFloorAvailable ? { belowFloorAvailable: true } : {}),
          ...(json.degraded ? { error: "degraded" } : {}),
        };
      } else if (res.ok) {
        // Two reads of the same 200 and neither body could be read. The search itself is not the thing that
        // failed, but there is nothing to show, so the degraded state is now the honest one.
        log.warn("Server search answered 200 twice with an unreadable body, falling back to public preview query.");
        previewFallback = "preview-fallback";
      } else if (res.status === 400) {
        const badBody: any = await res.json().catch(() => null);
        if (badBody?.code === "UNKNOWN_CATEGORY") {
          return {
            jobs: [],
            totalCount: null,
            nextCursor: null,
            hasNextPage: false,
            error: "unknown-category",
            invalidCategory: String(badBody.category || category || ""),
          };
        }
        // Row 463: only an old or typed link carries a job-function name that the taxonomy does not have. That page keeps
        // the empty card it had. "bad-request" would show "a temporary issue" and a retry that cannot succeed. Row 442
        // (28 Dec 2026) extended the refusal to the section and pill levels, so the set is read rather than one code.
        if (UNKNOWN_JOB_FUNCTION_CODE_SET.has(String(badBody?.code ?? ""))) {
          return { jobs: [], totalCount: null, nextCursor: null, hasNextPage: false };
        }
        // A 400 that is not an unknown category is a caller error too: the request the page built is malformed (an
        // invalid industry or excluded-skills param). The public-preview query below would answer it with a
        // different, unranked list and no notice, which reads as success and hands the reader rows they did not ask
        // for. The caller error is the honest answer, and the page already has a surface for a failed request.
        log.warn("Server search rejected the request (400); answering the caller error instead of a different list", {
          routeError: typeof badBody?.error === "string" ? badBody.error : null,
        });
        return {
          jobs: [],
          totalCount: null,
          nextCursor: null,
          hasNextPage: false,
          error: "bad-request",
        };
      } else if (res.status === 503 && res.headers?.get?.("x-cm-degraded")) {
        // A 503 that names itself degraded on the route's own header is not a mystery to be re-asked: the route has
        // already told us why. Falling through to the preview list below spends the reader's time twice on the slowest
        // path - the preview query is a second round trip, measured live at 17 Dec as a page still on skeletons 14.6s
        // after a 6.7s 503 - and then answers a wider list they did not ask for. The route's own statement is the
        // honest answer, and it is the same one the retry branch above returns when its retry also 503s.
        await res.json().catch(() => ({}));
        return DEGRADED_JOBS_RESULT;
      } else {
        // Any other status is the server failing to answer the search (a 5xx, a gateway error). The preview list below
        // is a defensible answer - an error page is worse - but it is not the list the reader asked for, so it is
        // marked as the fallback it is and says so above the rows.
        log.warn(`Server search responded with status ${res.status}, falling back to public preview query.`);
        previewFallback = "preview-fallback";
      }
    } catch (searchErr) {
      if (options.signal?.aborted) return DEGRADED_JOBS_RESULT;
      log.warn("Server search failed, falling back to public preview query:", { error: searchErr });
      previewFallback = "preview-fallback";
    }
  }

  // The direct jobs_public query cannot express saved title/company constraints or a required-years range
  // (the view may lack the columns): a retryable error, never a silently broadened personalized feed.
  if (feedConstraints.excludedTitles.length || companyConstraintsActive(feedConstraints) || isRequiredYearsRangeActive(requiredYears) || excludedSkills.length > 0 || industriesActive) {
    return DEGRADED_JOBS_RESULT;
  }

  try {
    const supabase = createClient();
    const isMatchSort = sortBy === "match";
    const relevanceTerms = isMatchSort
      ? extractCandidateRelevanceTerms(candidate, preferences)
      : [];

    // What this request asks for, once the reader's explicit choice and their saved row are resolved. Resolved
    // once here and threaded into the browse path below. The saved country used to be resolved inside the pool
    // alone, so the title-list queries that actually run on a category page asked for nothing and the chip said
    // Country (saved) IN over a global request.
    const identity = feedRequestIdentity({ countryCode, jobType, workModel }, preferences as any);
    // Saved preferences are a HARD filter on the browse path only - the page whose chips say "Country (saved):
    // IN" and "Full-time" over a request that went global. The recommended path keeps explicit parameters and
    // treats saved preferences as ranking inputs, which is its own contract (route.test.ts:1409): a
    // resume-carrying reader is ranked by their saved country and job types, not intersected by them.
    const browsing = !(isMatchSort && candidate && relevanceTerms.length > 0);
    const browseCountry = browsing ? identity.country : countryCode;
    // The resolved country and job type are therefore threaded per call site: the base query and the category
    // builder take them on a browse, and only the explicit parameters on the recommended path. The saved work
    // model stays out of the predicate on both, because a saved "remote" would drop every on-site row instead
    // of ranking it - a filter the reader never asked for.
    const jobTypeClause = jobTypeOrClause(browsing ? identity.jobTypes : jobType);
    const workModelClause = workModelOrClause(workModel);
    // Builds the shared filtered query; a fresh builder per use, since PostgREST filters mutate the builder.
    // `withCount` is false only for the client pool read: the exact count is the half that measured 25.7s on
    // jobs directly (a 594k-row index-only scan that goes to 30s while an autovacuum dirties the visibility
    // map), and the pool draws cards from rows, never from a total. Every other caller keeps its count.
    const buildBaseQuery = (withCount = true) => {
    let query = supabase
      .from("jobs_public")
      .select(PUBLIC_SELECT_COLUMNS, withCount ? { count: "exact" } : undefined).or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active");

    if (category && category !== "all") {
      const c = category.toLowerCase().trim();
      const categorySpec = categoryFilterSpec(c);
      if (categorySpec) {
        // One definition, shared with the catalog that counts this chip (categoryTitleFallback.categoryFilterSpec):
        // the stored category values it selects, then the whole-word title terms that also belong to it. The count
        // and the page cannot drift, because neither has a list of its own.
        query = categorySpec.terms.length
          ? query.or(categoryFilterOrClause(categorySpec))
          : query.in("category", categorySpec.categories);
      } else if (c === "internships") {
        query = query.or("job_type.eq.internship,title.imatch.\\yinternship\\y,title.imatch.\\yinternships\\y,title.imatch.\\yintern\\y,title.imatch.\\yco-?op\\y");
      } else if (c === "remote") {
        query = query.eq("remote", true);
      } else if (c === "fresher") {
        query = query.or(refuseSeniorTitles("title.imatch.\\yjunior\\y,title.imatch.\\yentry\\y,title.imatch.\\yassociate\\y,title.imatch.\\yinternship\\y,title.imatch.\\yintern\\y,job_type.eq.internship"));
      } else if (c === "other") {
        // A title ilike '%other%' would match 'Mother'/'Brother', so this never matches on the title. It is the
        // REMAINDER, not one column value: a null category, an empty one, or a value the list does not represent all
        // belong here (owner report, 12 Dec - Other held exactly one job). Falls back to the exact value when the
        // catalog could not be read.
        const otherClause = otherCategoryClause(representedCategories);
        query = otherClause ? query.or(otherClause) : query.eq("category", "other");
      } else {
        query = query.or(`category.ilike.%${c}%,title.ilike.%${c}%`);
      }
    }

    if (remoteOnly) {
      query = query.eq("remote", true);
    }

    if (browseCountry && browseCountry.trim() && browseCountry.toLowerCase() !== "all") {
      const code = browseCountry.trim().replace(/[%_(),"'`;\\$*]/g, " ").toUpperCase().trim();
      if (code) {
        const countryClause = countryFilter(code, countryEquality);
        if (countryClause.kind === "or") {
          query = query.or(countryClause.expr);
        } else {
          query = query.eq("country_code", countryClause.code);
        }
      }
    }

    if (location && location.trim() && location.toLowerCase() !== "all") {
      // Same rule as the search route: resolve to the city's spellings and OR them. This path used to strip the comma
      // to a space without collapsing whitespace, so "Bengaluru, Karnataka" became "%bengaluru  karnataka%".
      const resolved = resolveLocationFilter(location);
      if (resolved.kind === "remote") {
        query = query.or("remote.eq.true,location.ilike.%remote%");
      } else {
        const clause = locationOrClause(resolved.patterns);
        if (clause) query = query.or(clause);
        else if (resolved.patterns.length === 1) query = query.ilike("location", "%" + resolved.patterns[0] + "%");
      }
    }

    if (jobTypeClause) query = query.or(jobTypeClause);

    if (effectiveLevel && effectiveLevel.trim() && effectiveLevel.toLowerCase() !== "all") {
      query = applyExperienceLevelQuery(query, effectiveLevel);
    }

    if (experience && experience.trim() && experience.toLowerCase() !== "all" && experience.toLowerCase() !== "all experience") {
      const exp = experience.trim().toLowerCase();
      if (exp.includes("8") || exp.includes("lead") || exp.includes("staff") || exp.includes("principal")) {
        query = query.or("title.ilike.%staff%,title.ilike.%principal%,title.ilike.%lead%");
      } else if (exp.includes("3-5") || exp.includes("3 to 5") || exp.includes("mid")) {
        query = query
          .not("title", "ilike", "%senior%")
          .not("title", "ilike", "%sr.%")
          .not("title", "ilike", "%staff%")
          .not("title", "ilike", "%principal%")
          .not("title", "ilike", "%lead%")
          .not("title", "ilike", "%junior%")
          .not("title", "ilike", "%entry%");
      } else if (exp.includes("1-3") || exp.includes("1 to 3") || exp.includes("entry") || exp.includes("junior") || exp.includes("intern")) {
        query = query
          .or(EARLY_CAREER_OR_CLAUSE)
          .not("title", "ilike", "%senior%")
          .not("title", "ilike", "%sr.%")
          .not("title", "ilike", "%staff%")
          .not("title", "ilike", "%principal%")
          .not("title", "ilike", "%lead%");
      } else if (exp.includes("5") || exp.includes("senior") || exp.includes("sr")) {
        query = query.or("title.ilike.%senior%,title.ilike.%sr.%");
      }
    }

    if (workModelClause) query = query.or(workModelClause);

    // 24h / 3d / 7d / 30d. A NULL posted_at (unknown source date) never passes an active window.
    const postedCutoff = datePostedCutoff(effectiveDatePosted);
    if (postedCutoff) query = query.gte("posted_at", postedCutoff);

    // Note: company, salaryMin, and sourceType columns are not present in jobs_public view.
    // They are guarded here and safely resolved via server search (/api/jobs/search).

    if (search && search.trim()) {
      const q = search.trim().replace(/[%_(),"'`;\\$*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
      const parts = q.split(" ").filter((p) => p.length >= 2);
      if (parts.length > 1) {
        for (const p of parts) {
          query = query.or(`title.ilike.%${p}%,location.ilike.%${p}%,category.ilike.%${p}%`);
        }
      } else {
        query = query.or(`title.ilike.%${q}%,location.ilike.%${q}%,category.ilike.%${q}%`);
      }
    }

    return query;
    };
    // The client pool is the one read that must not ask for an exact count: it draws cards from rows, and the
    // count on this predicate is a 594k-row index-only scan that goes to 30s while an autovacuum dirties the
    // visibility map. Every other path here still reports a total and keeps its count.
    const poolOnlyPath = isMatchSort && (!candidate || relevanceTerms.length === 0) && hasOnboardingAnswers(preferences);
    // Owner, 11 Dec: "hata do if count query kuch kaam nahi he." The page+count statement is the half that dies on
    // a category browse - the exact count is a 594k-row index-only scan that goes to 30s while an autovacuum dirties
    // the visibility map, and it takes the rows down with it. So a filtered browse stops asking for it. The plain
    // newest-first feed and the guest path keep theirs: they are cheap, and their total is what the page prints.
    const filteredBrowse = Boolean(
      (category && category !== "all") ||
      (search && search.trim()) ||
      (location && location !== "all") ||
      remoteOnly ||
      jobType ||
      workModel ||
      level ||
      datePosted ||
      countryCode ||
      salaryMin ||
      (sourceType && sourceType !== "all") ||
      (company && company.trim()) ||
      experience
    );
    const readerWithProfile = Boolean(candidate || (preferences && hasOnboardingAnswers(preferences as any)));
    const query = buildBaseQuery(!poolOnlyPath && !(filteredBrowse && readerWithProfile));

    let data: any[] | null = null;
    let count: number | null = null;
    let moreAfterMatches: boolean | null = null;
    let nextTailCursor: string | null = null;

    if (isMatchSort && candidate && relevanceTerms.length > 0) {
      // 1. Corpus-wide matching for candidate profile
      const matchClause = relevanceTerms.map((t) => `title.ilike.%${t}%`).join(",");
      const matchQuery = query
        .or(matchClause)
        .order("posted_at", { ascending: false, nullsFirst: false })
        .limit(CLIENT_MATCH_POOL);

      const res = await matchQuery;
      if (res.error && !isLegacyBehavior) {
        return DEGRADED_JOBS_RESULT;
      }
      let candidatePool = res.data || [];
      count = res.count;

      // Set when this request's pool came from the category fallback below. That fallback exists to end an empty
      // list, so the relevance gate is relaxed over it - running the strict gate on a pool built only because nothing
      // matched puts the emptiness back (owner, 14 Dec: same reasoning as the continuation).
      let poolFromCategoryFallback = false;
      if (candidatePool.length === 0 && preferences?.categories?.length) {
        let catQuery = supabase
          .from("jobs_public")
          // Same reason as the base builder: no exact count on the pool read.
          .select(PUBLIC_SELECT_COLUMNS).or(VISIBLE_SOURCE_FILTER)
          .eq("is_active", true)
          .eq("status", "active")
          .in("category", preferences.categories);

        if (remoteOnly) {
          catQuery = catQuery.eq("remote", true);
        }
        if (browseCountry && browseCountry.trim() && browseCountry.toLowerCase() !== "all") {
          const code = browseCountry.trim().replace(/[%_(),"'`;\\$*]/g, " ").toUpperCase().trim();
          if (code) {
            const countryClause = countryFilter(code, countryEquality);
            if (countryClause.kind === "or") {
              catQuery = catQuery.or(countryClause.expr);
            } else {
              catQuery = catQuery.eq("country_code", countryClause.code);
            }
          }
        }
        if (location && location.trim() && location.toLowerCase() !== "all") {
          // Same resolver as the base builder. This fallback kept the old comma-stripped single ILIKE, so a city the
          // base query now matches came back empty here and the reader saw nothing on the path that only runs when
          // the first pool is empty - the one case nobody would ever report as "the city filter is broken".
          const resolved = resolveLocationFilter(location);
          if (resolved.kind === "remote") {
            catQuery = catQuery.or("remote.eq.true,location.ilike.%remote%");
          } else {
            const clause = locationOrClause(resolved.patterns);
            if (clause) catQuery = catQuery.or(clause);
            else if (resolved.patterns.length === 1) catQuery = catQuery.ilike("location", "%" + resolved.patterns[0] + "%");
          }
        }
        if (jobTypeClause) catQuery = catQuery.or(jobTypeClause);
        if (workModelClause) catQuery = catQuery.or(workModelClause);
        if (effectiveLevel && effectiveLevel.trim() && effectiveLevel.toLowerCase() !== "all") {
          catQuery = applyExperienceLevelQuery(catQuery, effectiveLevel);
        }

        if (experience && experience.trim() && experience.toLowerCase() !== "all" && experience.toLowerCase() !== "all experience") {
          const exp = experience.trim().toLowerCase();
          if (exp.includes("8") || exp.includes("lead") || exp.includes("staff") || exp.includes("principal")) {
            catQuery = catQuery.or("title.ilike.%staff%,title.ilike.%principal%,title.ilike.%lead%");
          } else if (exp.includes("3-5") || exp.includes("3 to 5") || exp.includes("mid")) {
            catQuery = catQuery
              .not("title", "ilike", "%senior%")
              .not("title", "ilike", "%sr.%")
              .not("title", "ilike", "%staff%")
              .not("title", "ilike", "%principal%")
              .not("title", "ilike", "%lead%")
              .not("title", "ilike", "%junior%")
              .not("title", "ilike", "%entry%");
          } else if (exp.includes("1-3") || exp.includes("1 to 3") || exp.includes("entry") || exp.includes("junior") || exp.includes("intern")) {
            catQuery = catQuery
              .or(EARLY_CAREER_OR_CLAUSE)
              .not("title", "ilike", "%senior%")
              .not("title", "ilike", "%sr.%")
              .not("title", "ilike", "%staff%")
              .not("title", "ilike", "%principal%")
              .not("title", "ilike", "%lead%");
          } else if (exp.includes("5") || exp.includes("senior") || exp.includes("sr")) {
            catQuery = catQuery.or("title.ilike.%senior%,title.ilike.%sr.%");
          }
        }

        catQuery = catQuery
          .order("posted_at", { ascending: false, nullsFirst: false })
          .limit(CLIENT_MATCH_POOL);
        const catRes = await catQuery;
        if (catRes.error && !isLegacyBehavior) {
          return DEGRADED_JOBS_RESULT;
        }
        candidatePool = catRes.data || [];
        poolFromCategoryFallback = candidatePool.length > 0;
        count = catRes.count;
      }

      if (candidatePool.length === 0) {
        const fallbackRes = await query
          .order("posted_at", { ascending: false, nullsFirst: false })
          .order("id", { ascending: false })
          .range(from, to);
        if (fallbackRes.error && !isLegacyBehavior) {
          return DEGRADED_JOBS_RESULT;
        }
        data = fallbackRes.data;
        count = fallbackRes.count;
      } else {
        // Shared recommendation scorer (relevance gate, seniority/location/salary filters, score, order),
        // with the resume's titles, headline and skills added to the saved preferences.
        const ranked = rankJobsByRecommendation(candidatePool, answersFromCandidate(candidate, preferences), scoredAt, {
          relaxRelevance: poolFromCategoryFallback,
        });
        const cappedPool = capJobsPerCompany(ranked, 3, 30);
        // Option A: the list does not end at the last match.
        // 1. The same filtered pool without the relevance gate follows the ranked rows, exactly as on main:
        //    role misses are kept, and a row the scorer zeroes on seniority, country, location or salary stays
        //    out. That gate is the user's own filter and /api/jobs/recommended shares it.
        // 2. Past that pool, the tail fills from the visible corpus, keyset-paged on (posted_at, id) from the
        //    last row served, so a later page never re-reads the window an earlier one already returned.
        // 3. A tail that cannot run is a degraded feed, never an end of list.
        const answers = answersFromCandidate(candidate, preferences);
        let continuation: any[] = [];
        if (to + 1 >= cappedPool.length) {
          const contRes = await buildBaseQuery()
            .order("posted_at", { ascending: false, nullsFirst: false })
            .order("id", { ascending: false })
            .limit(CLIENT_MATCH_POOL);
          if (!contRes.error) {
            const seenIds = new Set<string>(cappedPool.map((j: any) => String(j.id)));
            continuation = rankContinuation(
              (contRes.data || []).filter((j: any) => !seenIds.has(String(j.id))),
              answers,
              scoredAt
            );
          }
        }
        // Same per-company cap over the whole composed list: continuation rows never flood a company.
        const composedPool = capJobsPerCompany([...cappedPool, ...continuation], 3, 30);
        const matchedSlice = composedPool.slice(from, to + 1);
        const need = Math.max(0, pageSize - matchedSlice.length);
        // The session bound caps the cards served past the composed pool, so the pool's own length is exactly
        // what it was before the tail existed: a longer corpus extends the feed, it does not shorten the pool.
        const tailServed = Math.max(0, from - composedPool.length);
        const tailRemaining = Math.max(0, TAIL_SESSION_CARD_BOUND - tailServed);
        const prevTail = parseFeedTailCursor(tailCursor);
        let tailRows: any[] = [];
        let tailExhausted = false;
        let lastBatchRows = 0;
        // Rows read for this page but not shown, because the page was already full. They sit below the cursor
        // and the next page re-reads them, so they are proof the tail is not finished.
        let tailUnserved = 0;
        if (need > 0 && tailRemaining > 0) {
          const want = Math.min(need, tailRemaining);
          const seen = new Set<string>(composedPool.map((j: any) => String(j.id)));
          // The tail starts at the newest row of the corpus, not below the composed pool: the pool is the newest
          // block of the title-match set, not of the corpus, so anything newer than its oldest row that did not
          // match a title would never be served.
          let anchor: FeedTailCursor | null = prevTail ? { ...prevTail } : null;
          const read: any[] = [];
          // The first window of a fresh walk asks for the page plus the composed pool, because the pool's own
          // rows come back as duplicates. Later windows scale by the duplicate ratio below.
          let ask = prevTail ? want : Math.min(want + composedPool.length, FEED_READ_WINDOW);
          // The window grows only while it comes back entirely as rows the composed pool already holds, which
          // are genuinely consumed. Exhaustion is only ever the query returning fewer rows than it was asked
          // for; a window of duplicates says nothing about the end.
          for (let attempt = 0; read.length < want && !tailExhausted && attempt < 60; attempt++) {
            let q = buildBaseQuery()
              .order("posted_at", { ascending: false, nullsFirst: false })
              .order("id", { ascending: false });
            if (anchor) q = applyFeedTailKeyset(q, anchor);
            const tailRes = await q.limit(ask);
            if (tailRes.error) {
              if (!isLegacyBehavior) {
                log.error("[jobs] feed tail query failed", { error: tailRes.error.message ?? String(tailRes.error) });
                return DEGRADED_JOBS_RESULT;
              }
              tailExhausted = true;
              break;
            }
            const rows = tailRes.data || [];
            lastBatchRows = rows.length;
            if (rows.length < ask) tailExhausted = true;
            if (rows.length === 0) break;
            const last = rows[rows.length - 1];
            anchor = { at: last.posted_at ?? null, id: String(last.id) };
            // Gate the window exactly as the composed pool is gated: a row the relaxed scorer zeroes on
            // seniority, country, location or salary is never shown, and the page keeps reading for rows that
            // do pass instead of coming back empty.
            const allowed = new Set<string>(
              rankContinuation(rows, answers, scoredAt).map((j: any) => String(j.id))
            );
            const readBefore = read.length;
            for (const row of rows) {
              if (seen.has(String(row.id))) continue;
              seen.add(String(row.id));
              if (!allowed.has(String(row.id))) continue;
              read.push(row);
            }
            const survivors = read.length - readBefore;
            if (survivors === 0) {
              ask = Math.min(ask * 2, CLIENT_MATCH_POOL);
            } else {
              // Scale the next window by this window's ratio of rows read to rows usable. Asking for exactly
              // the shortfall costs a round trip per row when the pool is interleaved through the corpus.
              const remaining = Math.max(1, want - read.length);
              ask = Math.min(Math.max(remaining, Math.ceil((remaining * rows.length) / survivors)), CLIENT_MATCH_POOL);
            }
          }
          if (read.length === 0 && anchor && (anchor.id !== prevTail?.id || anchor.at !== prevTail?.at)) {
            // Rows came back and none of them passed the gate, so this page has nothing to show. Continue below
            // the last row read rather than from the previous anchor: the next request must not scan the same
            // rows again. A row the gate declines is declined on every page, so skipping it costs nothing.
            nextTailCursor = encodeFeedTailCursor({ at: anchor.at ?? null, id: anchor.id });
          }
          if (read.length > 0) {
            // Take the newest rows the page can show, in corpus order, and anchor on the oldest of those. Any
            // row read below it is older than the anchor, so the next page reads it again rather than losing it.
            const served = read.slice(0, want);
            tailUnserved = read.length - served.length;
            const boundary = served[served.length - 1];
            tailRows = capJobsPerCompany(rankContinuation(served, answers, scoredAt), 3, 30);
            nextTailCursor = encodeFeedTailCursor({ at: boundary.posted_at ?? null, id: String(boundary.id) });
          }
        }
        data = [...matchedSlice, ...tailRows];
        // The total keeps its old meaning: the number of scored matches. The declined rows and the corpus
        // tail are not matches and are never counted as one.
        count = cappedPool.length;
        const composedHasMore = from + matchedSlice.length < composedPool.length;
        const tailServedAfter = tailServed + tailRows.length;
        // Never report no next page while the budget is unspent and the corpus still returned rows below the
        // anchor: a window of duplicates that ran into the attempt cap is not the end of the corpus.
        // Exhaustion is not the same as finished: a page that read past what it could show still has rows
        // waiting below its cursor. Only a spent session bound, an empty window or the end of the corpus ends it.
        const tailHasMore = tailUnserved > 0 || (!tailExhausted && lastBatchRows > 0);
        const corpusHasMore = need > 0 && tailRows.length === 0 && !tailExhausted && lastBatchRows > 0;
        moreAfterMatches = composedHasMore || (tailServedAfter < TAIL_SESSION_CARD_BOUND && tailHasMore) || corpusHasMore;
      }
    } else if (isMatchSort && (!candidate || relevanceTerms.length === 0)) {
      if (hasOnboardingAnswers(preferences)) {
        // Owner, 11 Dec, measured: the window decides the plan. The same predicate at LIMIT 1000 reads the whole
        // active set (665k rows removed by filter, 22k heap fetches) to keep 1,827; at LIMIT 25 the planner walks
        // the posted_at index and stops. The page draws 25 cards and its load-ahead fetches two more pages, so 200
        // fills the first screen and the ahead pages with headroom for ranking, and asks for a fifth of the rows.
        const poolLimit = FEED_READ_WINDOW;
        // Pool = latest relevant jobs (same pre-filter as /api/jobs/recommended), then the shared scorer
        const relevancePrefilter = buildRelevancePrefilter(preferences);
        // Owner report, 11 Dec: the chips said Country: IN and Full-time while the fetch was global - country_code was
        // only in the select list, so the browser pulled a thousand rows, discarded most of them and filtered ten by
        // hand. The reader's own country and job type belong in the predicate: it asks for the rows they asked for,
        // and it is the difference between a pool of their jobs and a pool of everyone's. Same clauses the server
        // route applies, no ranking change.
        let poolBase = relevancePrefilter ? query.or(relevancePrefilter.orClause) : query;
        // Explicit beats saved, and an explicit clear (countryCode=all, the value the filter bar sends when a
        // saved chip is removed) means no country clause at all. Without that, removing a saved country sent
        // nothing, the pool fell back to the saved row, and the chip came back on the next request.
        const poolCountry = identity.country;
        if (poolCountry) {
          // Resolve a name the way the eligibility code does ("Germany" -> DE, "United States" -> US). Truncating the
          // first two letters turned Germany into GE, which is Georgia, and the United States into UN, which is
          // nothing (QA, 11 Dec).
          const poolCodes = normalizeUserCountries([String(poolCountry)]).codes;
          const clause = countryFilter(poolCodes[0] ?? "", countryEquality);
          if (clause.kind === "or") poolBase = poolBase.or(clause.expr);
          else if (clause.code) poolBase = poolBase.eq("country_code", clause.code);
        }
        const poolJobType = jobTypeOrClause(identity.jobTypes);
        if (poolJobType) poolBase = poolBase.or(poolJobType);
        const poolQuery = poolBase
          .order("posted_at", { ascending: false, nullsFirst: false })
          .order("id", { ascending: false })
          .limit(poolLimit);
        const poolRes = await poolQuery;
        if (poolRes.error && !isLegacyBehavior) {
          return DEGRADED_JOBS_RESULT;
        }
        const ranked = rankJobsByRecommendation(poolRes.data || [], preferences, scoredAt);
        const capped = capJobsPerCompany(ranked, 3, 30);
        data = capped.slice(from, to + 1);
        // The capped pool length is not a corpus total, and the read no longer asks for one: unknown, so the
        // page cannot print a total it did not measure and cannot read "no count" as "no more pages".
        count = null;
      } else {
        // Guest or profile without confirmed resume or preferences: sensible global relevance (verified roles first, then newest)
        const res = await query
          .order("verified", { ascending: false })
          .order("posted_at", { ascending: false, nullsFirst: false })
          .order("id", { ascending: false })
          .range(from, to);
        if (res.error && !isLegacyBehavior) {
          return DEGRADED_JOBS_RESULT;
        }
        data = capJobsPerCompany(res.data || [], 3, 30);
        count = res.count;
      }
    } else {
      // Default newest first
      const res = await query
        .order("posted_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false })
        .range(from, to);
      if (res.error && !isLegacyBehavior) {
        return DEGRADED_JOBS_RESULT;
      }
      data = res.data;
      count = res.count;
    }

    if (!data && !isLegacyBehavior) {
      return DEGRADED_JOBS_RESULT;
    }

    if (data) {
      if (data.length === 0) {
        // A page the gate allowed nothing in is not the end of the list. The tail cursor points below the rows
        // this request already read, so the client asks again and the walk continues from there instead of the
        // feed stopping on an empty page and rescanning the same rows on the next load.
        return {
          jobs: [],
          totalCount: count,
          nextCursor: null,
          ...(nextTailCursor ? { tailCursor: nextTailCursor } : {}),
          hasNextPage: moreAfterMatches ?? false,
        };
      }
      // Browser-ranked scores, applied only to rows the server unlocks as Pro (below).
      // Rows here come from rankJobsByRecommendation (raw ranker score in matchScore/_matchScore), never from a wire response: remap once.
      const rankedScores = new Map<string, number>(data.flatMap((r: any) => { const v = displayScoreFromRankedRow(r); return v === null ? [] : [[r.id, v] as [string, number]]; }));
      // Free score needs a real signed-in session; a guest (or a client-only claim) never gets one.
      //
      // This read is also the gate the open-rows request sits behind (openFirstRowsForFreeReader returns on
      // !signedIn before it asks for a token), so it goes through the same helper as the feed request: one read, and
      // one refresh when the read finds nothing. A raw getSession here answers null on a cold load - the state that
      // made the feed request go out cookie-only - and on this path a null does more than lose the bearer: the request
      // is never fired at all, and the free card's score is dropped with it. Measured on cmwalk1610, build 1618c5854024:
      // every request went to jobs_public and none to /api/jobs/*, which is this gate, not the bearer.
      let signedInSession = false;
      if (!isPro) {
        signedInSession = Boolean(await sessionAccessToken());
      }
      // A Free card shows the ranker's score for that row, or nothing. It used to fall back to re-scoring the row
      // with its skills, description and salary stripped and showing that as the job's match - a number about the
      // masking rather than about the job, which is how five cards out of six read exactly 50% (owner, 13 Dec). The
      // ranker already scored the full row server-side, so only the number crosses the wire; nothing private does.
      const freeCardScore = (row: any): number | null => {
        if (!signedInSession) return null;
        const ranked = rankedScores.get(row.id);
        return typeof ranked === "number" ? ranked : null;
      };
      // The pool read's clause is a substring prefilter, so it also returns rows from other places whose text contains
      // the pattern. The same authority the routes use decides what this path serves, before anything is ranked.
      const admittedPoolRows = filterRowsByLocation(data || [], location, resolvePlaceCountryCode(countryCode));
      const mappedJobs: LiveJob[] = admittedPoolRows.map((row: any) =>
        poolRowToLiveJob(row, { isPro, scoredAt, freeCardScore })
      );

      // If user is verified as Pro on the client, fetch unlocked details from server endpoint.
      if (isPro && mappedJobs.length > 0) {
        await unlockProJobDetails(mappedJobs, { rankedScores });
      }

      // The pool path decides its own rows, so it also has to ask which of them are open. One request carrying this
      // reader's own query, first page only, signed-in Free only; a guest and a Pro reader make none.
      if (page === 1 && mappedJobs.length > 0) {
        const openParams = openRowsRequestParams({
          search,
          category,
          remoteOnly,
          location,
          jobType,
          workModel,
          datePosted: effectiveDatePosted,
          countryCode,
          salaryMin,
          sortBy,
        });
        await openFirstRowsForFreeReader(mappedJobs, openParams, { isPro, signedIn: signedInSession });
      }

      const isInternCat = category && category.toLowerCase().trim() === "internships";
      const filteredJobs = isInternCat
        ? mappedJobs.filter((j) => isGenuineInternshipJob(j.title, j.type))
        : mappedJobs;

      return {
        jobs: filteredJobs,
        // A count we did not ask for is unknown, not zero: reporting 0 claims there are no more jobs.
        totalCount: count,
        nextCursor: null,
        ...(nextTailCursor ? { tailCursor: nextTailCursor } : {}),
        // The reader asked for a search and this is a general list served because that search could not be answered.
        // Marked the way every other fallback answer is marked: `isDegraded` says the answer came from a fallback (so
        // the page renders these rows instead of re-filtering them against filters the query never applied), and
        // `widerSet` plus the reason raise the notice line above the list. Not an error: the rows are the answer, and
        // the notice is what stops them passing for the search the reader ran.
        ...(previewFallback
          ? { isDegraded: true, widerSet: true, degradedReason: previewFallback }
          : {}),
        // A feed that cannot prove it is finished must not say it is finished. With no count, a full page means
        // there is more to ask for and a short page means there is not.
        hasNextPage: moreAfterMatches ?? (count === null ? filteredJobs.length >= pageSize : (page * pageSize) < count),
      };
    }
  } catch (err) {
    log.warn("Supabase live jobs fetch error, falling back:", { error: err });
    if (!isLegacyBehavior) {
      return DEGRADED_JOBS_RESULT;
    }
  }


  // Fallback: If database query or API fails, return the empty state (never fake or sample jobs). No total: the
  // query never completed, so reporting 0 would claim there are none.
  return {
    jobs: [],
    totalCount: null,
  };
}

/**
 * The session's access token, as the feed requests need it.
 *
 * A null from getSession() is not evidence of a guest: on a cold navigation the cookie session may not be restored yet,
 * and a token refresh in flight reads the same way. The page's own bootstrap already answers this with one refresh
 * attempt (getAuthUser, src/lib/auth/session.ts); the feed request did not, so it went out with no Authorization header,
 * the route resolved the reader as a guest and answered the non-personalized body - measured live on build df70d4d23b2a,
 * account cmwalk1610, a signed-in Free reader with a resume: cookies-only request personalized false and zero open rows,
 * the identical request with the bearer personalized true and five open. Same rule here: read, and if there is no
 * session, refresh once before giving up.
 */
async function sessionAccessToken(): Promise<string | undefined> {
  // A reader with no session cookie at all is a guest: there is nothing to read and nothing to refresh, so the guest
  // path pays no extra round trip (main, 19 Dec: guest latency is the path being brought down, and this fix must not
  // make it worse). The cookie test is the same shape hasStoredSession uses on the jobs page.
  if (typeof document !== "undefined" && !/(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/.test(document.cookie)) return undefined;
  try {
    const supabase = createClient();
    // One recovery for either failure (keeper, 19 Dec): a read that answers null - a cold navigation, or a token the
    // SDK has not loaded yet - and a read that throws - a storage or network fault inside getSession - are the same
    // state for this caller, the token is not in hand, and both are answered by the same single refresh. The loop this
    // replaced retried a throw and often recovered; dropping that turned one transient throw into a tokenless page,
    // which is the regression its own test pins. A read that keeps failing still sends no token and the page still
    // loads: a guest page is recoverable, a failed page is not.
    let session: { access_token?: string } | null = null;
    try {
      session = (await supabase.auth.getSession()).data.session;
    } catch {
      session = null;
    }
    if (session?.access_token) return session.access_token;
    const refreshed = await supabase.auth.refreshSession().catch(() => null);
    return refreshed?.data?.session?.access_token ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The five open rows on a page this browser built itself.
 *
 * Owner, 19 Dec (via main): a reader with a resume is served by the client-side pool path - the browser reads
 * jobs_public and ranks locally - and that path never asked the server which rows are open, so a signed-in Free
 * reader there saw every card masked (measured on build 1618c5854024, account cmwalk1610: 75 of 75, then 250 of 250).
 *
 * The reader's own query is what this sends: the same terms, filters and sort the pool used, page one, five rows.
 * No ids travel, so a row outside the answer to their own query is not reachable - the rule is five open per view,
 * never five open per targeted id. The server decides which rows open (signed in, not Pro, page one) and answers
 * only what an open card renders: the employer, the place and the salary.
 *
 * The merge is across the whole page, not its first five: the server picks its five by its own ranking of the same
 * query and the pool picks its own by the browser's local ranking, so the two sets generally do not coincide. Matching
 * only the first five of this page against the server's five opened nothing whenever they differed (keeper, 19 Dec:
 * zero open when the server's five were the browser's rows 6-10), which is the same 75-of-75 shape in a green suite.
 * The five open cards are therefore the server's five for the reader's own query, and which five is the server's call.
 *
 * Fails soft on every path: a request that does not answer leaves the rows exactly as masked as they were.
 */
/** The identity, place and pay an opened row carries, merged onto a card the page already holds. */
function applyOpenRow(job: LiveJob, row: any): void {
  if (row.company) job.company = stripHtmlAndExecutableMarkup(row.company);
  if (row.location) job.location = stripHtmlAndExecutableMarkup(row.location);
  if (row.salary) job.salary = stripHtmlAndExecutableMarkup(row.salary);
  if (row.salary_display !== undefined) job.salary_display = row.salary_display ?? null;
  if (row.salary_original !== undefined) job.salary_original = row.salary_original ?? null;
  job.comp_masked = false;
}

/**
 * A card for an opened row the browser's own page does not hold.
 *
 * The pool's page is the browser's ranking of a masked pool; the server's five are its ranking of the full rows, and
 * the two can share no row at all. When they do not, the opened row still has to render, so it is built the way the
 * pool builds one: the fields the card reads, no apply link (a Free reader's Apply leads to pricing) and the score the
 * server itself computed for this reader.
 */
function liveJobFromOpenRow(row: any): LiveJob {
  const location = stripHtmlAndExecutableMarkup(row.location || (row.remote ? "Remote (Worldwide)" : "Remote"));
  return {
    id: String(row.id),
    title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
    company: stripHtmlAndExecutableMarkup(row.company || ""),
    // The group key the page's own rows bucket by (keeper, 19 Dec). Without it this card keys on the company NAME while
    // every other row for the same employer keys on the group id, so the same employer and role land in two buckets -
    // the opened card at the head and a masked twin in place, the role printed twice. The server's open row carries the
    // group id (search/route.ts:2370), so it is copied rather than invented.
    companyGroupId: row.companyGroupId ?? null,
    companyId: row.company_id ?? row.companyId ?? null,
    company_id: row.company_id ?? row.companyId ?? null,
    location,
    date: formatPostedDate(row.posted_at || row.created_at),
    salary: stripHtmlAndExecutableMarkup(row.salary || ""),
    category: row.category || "other",
    jobFunctionCategory: row.job_function_category ?? null,
    jobFunctionSection: row.job_function_section ?? null,
    role_category: row.role_category || detectRoleCategory(row.title, row.category, row.skills),
    remote: Boolean(row.remote),
    is_remote: Boolean(row.is_remote ?? row.remote),
    remoteScope: row.remote_scope || undefined,
    remoteEligibility: row.remote_eligibility || undefined,
    country: displayCountry(row.country_code, row.country),
    type: wireJobType(row.job_type),
    directSource: Boolean(row.verified),
    applyUrl: "",
    applyDestination: classifyApplyDestination(""),
    description: "",
    skills: [],
    postedAt: row.posted_at || row.created_at,
    firstSeenAt: row.first_seen_at ?? null,
    logoUrl: null,
    logo_url: null,
    comp_masked: false,
    matchScore: typeof row.matchScore === "number" ? row.matchScore : null,
  } as LiveJob;
}

/**
 * The mask flag a row carries, kept three-valued.
 *
 * `comp_masked` is the one signal the card trusts about whether a value may be read (JobCardContent.tsx:179): true
 * means the server withheld this row's values, false means it opened the row for this reader, and anything else means
 * nobody decided. The pool path reads the `jobs_public` view, which has no comp_masked column, so every pool row used
 * to be stamped false by a `row.comp_masked === true` test - the same answer for "the server opened it" as for "no
 * column here". That one collapsed value killed the blur on every masked pool card and left openRowsFirst with no
 * masked row to separate, so the rows the server really opened could not lead the page (measured live 19 Dec on build
 * 460578e642e9). Absent stays absent here, and every caller decides what absent means for its own surface.
 */
export function compMaskedFromRow(row: { comp_masked?: boolean | null } | null | undefined): boolean | null {
  if (row?.comp_masked === true) return true;
  if (row?.comp_masked === false) return false;
  return null;
}

/**
 * The query the pool path sends to learn which of its rows the server opened.
 *
 * The reader's own query, first page only. The batch is deliberately WIDER than the five the page opens: the route
 * opens the first five DISTINCT roles among the rows it is handed (openRows.ts:46-62), so a batch of exactly five that
 * happens to carry two rows of one role can only yield four open rows. Measured live 19 Dec: 8aad4bb8 and 9d1bf919
 * were both Tipalti "Director, Customer Onboarding" (company_id ae3c180b), the batch came back with four open and one
 * masked, and the walker drew four open cards for a reader entitled to five. A wider batch gives the picker room to
 * reach the fifth distinct role; the duplicate it passes over comes back masked and the card folds it away anyway.
 *
 * Exported so the width and the filter plumbing are held by a test rather than by a comment.
 */
export function openRowsRequestParams(input: {
  search?: string | null;
  category?: string | null;
  /** Jobright job function, same three as GetJobsOptions: sent only when set. */
  jobFunctionCategory?: string | null;
  jobFunctionSection?: string | null;
  jobFunctionPill?: string | null;
  remoteOnly?: boolean | null;
  location?: string | null;
  jobType?: string | null;
  workModel?: string | null;
  datePosted?: string | null;
  countryCode?: string | null;
  salaryMin?: string | number | null;
  sortBy?: string | null;
}): URLSearchParams {
  const params = new URLSearchParams({
    q: (input.search || "").trim(),
    page: "1",
    pageSize: String(OPEN_ROWS_PER_CATEGORY * 2),
  });
  if (input.category && input.category !== "all") params.set("category", input.category);
  // Jobright job function. Sent only when set, so a request without them is the request that shipped before.
  if (input.jobFunctionCategory) params.set("jobFunctionCategory", input.jobFunctionCategory);
  if (input.jobFunctionSection) params.set("jobFunctionSection", input.jobFunctionSection);
  if (input.jobFunctionPill) params.set("jobFunctionPill", input.jobFunctionPill);
  if (input.remoteOnly) params.set("remoteOnly", "true");
  if (input.location && input.location !== "all") params.set("location", input.location);
  if (input.jobType && input.jobType !== "all") params.set("jobType", input.jobType);
  const sentWorkModel = sendableWorkModel(input.workModel);
  if (sentWorkModel && sentWorkModel !== "all") params.set("workModel", sentWorkModel);
  if (input.datePosted) params.set("datePosted", input.datePosted);
  if (input.countryCode && input.countryCode !== "all") params.set("country_code", input.countryCode);
  if (input.salaryMin) params.set("salaryMin", String(input.salaryMin));
  if (input.sortBy) params.set("sortBy", input.sortBy);
  return params;
}

/**
 * One `jobs_public` row as the pool path's card reads it.
 *
 * Extracted from the mapper so a test can drive the REAL mapping with a row shaped the way the view actually serves it -
 * no `comp_masked` column at all - instead of only exercising a helper beside it. Reverting the mask line below to
 * `row.comp_masked === true` reds that test; nothing else in the suite notices, which is how the bug shipped.
 */
export function poolRowToLiveJob(
  row: any,
  opts: { isPro: boolean; scoredAt: any; freeCardScore?: (row: any) => number | null }
): LiveJob {
  const isPro = opts.isPro;
  const resolvedLogo = (isPro && row.company && !isMaskedCompany(row.company))
    ? (row.logo_url || row.logoUrl || row.companies?.logo_url || null)
    : null;
  // Masked base rows (isPro here is only a client claim): title-only keywords; a server Pro unlock below restores the full set.
  const resolvedKeywords = extractTopKeywords(row.title, null, null, 8);
  return {
    id: row.id,
    title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
    company: (isPro && row.company && !isMaskedCompany(row.company))
      ? row.company
      : MASKED_COMPANY_PLACEHOLDER,
    companyId: row.company_id || row.companyId || null,
    company_id: row.company_id || row.companyId || null,
    location: row.comp_masked === true ? "" : (row.location || (row.remote ? "Remote (Worldwide)" : "Remote")),
    date: formatPostedDate(row.posted_at || row.created_at),
    salary: "",
    // Three-valued, never two. The pool reads the `jobs_public` view and that view has no comp_masked column at all, so
    // `row.comp_masked === true` answered FALSE for every pool row - and false is the card's signal for "the server
    // opened this row for you" (JobCardContent.tsx:179). Every masked pool card therefore took the readable branch,
    // printed the mapper's substitutes (place "Remote", pay "Unlisted") instead of blurring them, and openRowsFirst
    // (openRows.ts:78) found no masked row to separate, so the rows the server really opened could not lead the page.
    // Measured live 19 Dec on build 460578e642e9: ten masked cards, no blur, place "Remote", pay "Unlisted". Absent
    // stays absent here: only an explicit true masks, only an explicit false opens.
    comp_masked: compMaskedFromRow(row),
    category: row.category || "other",
    jobFunctionCategory: row.job_function_category ?? null,
    jobFunctionSection: row.job_function_section ?? null,
    role_category: row.role_category || detectRoleCategory(row.title, row.category, row.skills),
    top_keywords: resolvedKeywords,
    remote: Boolean(row.remote),
    is_remote: Boolean(row.is_remote ?? row.remote),
    remoteScope: row.remote_scope || undefined,
    remoteEligibility: row.remote_eligibility || undefined,
    country: displayCountry(row.country_code, row.country),
    type: wireJobType(row.job_type),
    directSource: Boolean(row.verified),
    applyUrl: "",
    applyDestination: classifyApplyDestination(""),
    description: "",
    skills: [],
    postedAt: row.posted_at || row.created_at,
    firstSeenAt: row.first_seen_at ?? null,
    logoUrl: resolvedLogo,
    logo_url: resolvedLogo,
    scoreRevision: scoreInputRevision(row, isPro, opts.scoredAt),
    // Pro: set by the server unlock below. Free (owner, 28 Nov): the onboarding/filter score from the same shared scorer
    // on these masked rows (no description, skills or salary), clamped like the server. Never a browser fit/resume score.
    matchScore: isPro ? null : (opts.freeCardScore ? opts.freeCardScore(row) : null),
  };
}

export async function openFirstRowsForFreeReader(
  jobs: LiveJob[],
  params: URLSearchParams,
  opts: { isPro: boolean; signedIn: boolean }
): Promise<void> {
  // The gate lives here, not only at the call site: a Pro reader sees everything already, and a guest has no session
  // to ask with. Exported so the tests can hold both of those lines - they are the ones a leak would ship through.
  if (opts.isPro || !opts.signedIn) return;
  if (jobs.length === 0) return;
  const token = await sessionAccessToken();
  if (!token) return;
  try {
    const res = await fetch(`/api/jobs/search?${params.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return;
    const body = await res.json();
    const opened: any[] = (Array.isArray(body?.jobs) ? body.jobs : []).filter((row: any) => row?.comp_masked === false);
    if (opened.length === 0) return;

    // The server's five lead the page (main, 19 Dec). Matching the answer against the browser's own page and dropping
    // what did not match opened NOTHING whenever the two rankings disagreed - the server ranks full rows with the
    // reader's resume, the browser ranks a masked jobs_public pool by title, so the two orderings can share no row at
    // all. Measured live: the response carried five open rows and the page drew zero of seventy-five.
    //
    // So the opened rows become the head of the list, in the server's order, and the browser's rows follow in exactly
    // the order they already had. A row that is both in the answer and in the page is the SAME object, moved to the
    // head and merged in place, so no id can appear twice.
    const byId = new Map<string, LiveJob>(jobs.map((job) => [String(job.id), job]));
    const head: LiveJob[] = [];
    const headIds = new Set<string>();
    for (const row of opened) {
      const id = String(row?.id ?? "");
      if (!id || headIds.has(id)) continue;
      headIds.add(id);
      const target = byId.get(id) ?? liveJobFromOpenRow(row);
      applyOpenRow(target, row);
      head.push(target);
    }
    if (head.length === 0) return;
    const rest = jobs.filter((job) => !headIds.has(String(job.id)));
    jobs.splice(0, jobs.length, ...head, ...rest);
  } catch {
    // Fail soft: the rows keep the masked shape they had before this call.
  }
}

/**
 * Pro batch unlock: one POST of the ids already on screen, and the masked rows are replaced with the server's
 * unlocked detail. Extracted from getLiveJobs so the page can unlock rows it already holds when the entitlement
 * lands after the first feed request (row 38: the cold load left before billing answered, the queryKey deliberately
 * excludes isPro, so no second feed request ever ran and every card stayed hidden behind the mask).
 *
 * Only the server decides. A non-Pro session gets the same masked rows back and no field changes. A failure marks
 * every row with proUnlockError; callers must not retry in a loop, and the rows stay masked.
 */
export async function unlockProJobDetails(
  jobs: LiveJob[],
  opts: { rankedScores?: Map<string, number> } = {}
): Promise<{ ok: boolean }> {
  const rankedScores = opts.rankedScores;
  if (!jobs.length) return { ok: true };
  let supabase: any;
  try { supabase = createClient(); } catch { return { ok: false }; }
    try {
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (token) {
        let proRes: Response | null = null;
        try {
          proRes = await fetch("/api/jobs/pro", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({ ids: jobs.map((j) => j.id), lean: true }),
          });
        } catch (netErr: any) {
          log.error(`[API /jobs/pro error]: Network failure during batch Pro unlock (${netErr?.message || "fetch failed"})`);
          jobs.forEach((j) => {
            j.proUnlockError = { isNetworkError: true, message: "Network connection error while unlocking Pro job details." };
          });
        }

        if (proRes) {
          if (proRes.ok) {
            const proData = await proRes.json();
            if (Array.isArray(proData.jobs)) {
              const unlockedMap = new Map<string, any>(
                proData.jobs.map((pj: any) => [pj.id, pj])
              );
              jobs.forEach((job) => {
                const u = unlockedMap.get(job.id);
                if (u) {
                  job.matchScoreSuppressed = u.matchScoreSuppressed === true;
                  job.matchScore = job.matchScoreSuppressed ? null : typeof u.matchScore === "number" ? u.matchScore : rankedScores?.get(job.id) ?? null;
                  // The unlock sends the same basis the recommended route does, so a card unlocked this way can tell a
                  // computed 0% from a row nobody scored (scoreIsComputed) instead of inferring it from the number.
                  if (u.scoreBasis) job.scoreBasis = u.scoreBasis;
                  if (u.scoreRevision) job.scoreRevision = u.scoreRevision;
                  if (u.company) job.company = stripHtmlAndExecutableMarkup(u.company);
                  if (u.companyProfile) job.companyProfile = mapCompanyProfilePayload(u.companyProfile, job.companyId);
                  if (u.salary_text || u.salary_min != null) {
                    job.salary = stripHtmlAndExecutableMarkup(u.salary_display || formatSalaryUnlessUnknown(u.salary_min, u.salary_max, u.currency, u.salary_period) || u.salary_text || "");
                    job.salary_display = u.salary_display || null;
                    job.salary_original = u.salary_original || null;
                  }
                  job.comp_masked = u.comp_masked === true;
                  if (u.apply_url) job.applyUrl = sanitizeExternalUrl(u.apply_url) || "";
                  job.applyDestination = classifyApplyDestination(job.applyUrl);
                  // Lean batch (requested above): the server omits the description and sends the Experience buckets.
                  // An older server that still sends it is handled the same way: buckets derived here, description dropped.
                  if (u.lean === true && Array.isArray(u.experienceBuckets)) {
                    job.experienceBuckets = u.experienceBuckets;
                    if (Array.isArray(u.evidencedSkills)) {
                      job.evidencedSkills = u.evidencedSkills;
                    } else {
                      // Previously deployed lean DTO (raw skills + descriptionSkills, no evidencedSkills): derive the exact evidence
                      // (raw skills, then description skills, then title; same order/case as before) BEFORE the raw skills are dropped.
                      job.evidencedSkills = deriveLegacyLeanEvidence({ title: job.title, category: job.category, skills: u.skills, descriptionSkills: u.descriptionSkills });
                    }
                    job.lean = true;
                    job.description = "";
                  } else if (u.description || u.skills) {
                    job.experienceBuckets = experienceBucketsFor({ title: job.title, description: u.description, skills: u.skills || job.skills });
                    job.evidencedSkills = extractSkillsFromJob({ title: job.title, description: u.description || "", skills: u.skills || job.skills || [], category: job.category } as any);
                    job.lean = true;
                    job.description = "";
                  }
                  // Lean rows never get the raw skills back (the evidenced list stands in); only a non-lean unlock restores them.
                  if (u.skills && !job.lean) job.skills = u.skills;
                  if (Array.isArray(u.top_keywords) && u.top_keywords.length > 0) {
                    job.top_keywords = u.top_keywords.slice(0, 8);
                  } else if (u.description || u.skills) {
                    job.top_keywords = extractTopKeywords(job.title, u.description, u.skills, 8);
                  }
                  if (u.role_category) job.role_category = u.role_category;
                  // Same resolution as the search / recommended serializers: job logo, then companies.*.
                  const unlockedLogo = u.logo_url || u.logoUrl || u.companies?.logo_url || null;
                  if (unlockedLogo) {
                    job.logoUrl = unlockedLogo;
                    job.logo_url = unlockedLogo;
                  }
                  if (u.companies?.logo_url) job.companyLogoUrl = u.companies.logo_url;
                  if (u.companies?.domain) job.companyDomain = u.companies.domain;
                }
              });
            }
          } else {
            log.error(`[API /jobs/pro error]: Pro batch unlock failed with status ${proRes.status}`);
            if (proRes.status === 401) {
              // Only redirect if getSession shows no session (prevents redirect loop)
              const { data: { session: currentSession } } = await supabase.auth.getSession();
              if (!currentSession && typeof window !== "undefined") {
                const returnTo = window.location.pathname + window.location.search;
                window.location.assign(`/login?returnTo=${encodeURIComponent(returnTo)}`);
              }
            }
            jobs.forEach((j) => {
              j.proUnlockError = {
                status: proRes.status,
                message: `Pro unlock request failed with status ${proRes.status}`,
              };
            });
          }
        }
      }
    } catch (proErr: any) {
      log.error(`[API /jobs/pro error]: Unexpected batch Pro unlock error (${proErr?.message || "error"})`);
    }
  return { ok: !jobs.some((j) => j.proUnlockError) };
}

/**
 * Fetches single job detail by ID with strict server/payload-level Pro gating.
 */
/**
 * Detail data for the job the viewer already has from the listing may omit the employer logo / domain the listing
 * carried. Keep those permitted fields for the SAME job only (matched by id); a different job, or a detail that
 * failed to unlock, never inherits them. Nothing is guessed: only values the listing object already held are kept.
 */
export function keepSameJobLogoIdentity(detail: LiveJob, listing: LiveJob | null | undefined): LiveJob {
  if (!listing || listing.id !== detail.id || detail.proUnlockError) return detail;
  return {
    ...detail,
    tierProvenance: detail.tierProvenance ?? listing.tierProvenance,
    logoUrl: detail.logoUrl || listing.logoUrl || null,
    logo_url: detail.logo_url || detail.logoUrl || listing.logo_url || listing.logoUrl || null,
    companyLogoUrl: detail.companyLogoUrl || listing.companyLogoUrl || null,
    companyDomain: detail.companyDomain || listing.companyDomain || null,
  };
}

/**
 * What a single-job read actually learned. A bare null used to stand for both "no such job" and "the
 * server would not hand this one over" (a 403 gate, or an ambiguous answer the client fallback could not
 * settle), so the detail view called a withheld job missing and cleared its id from the URL.
 *
 * - found:   the row came back (a masked row is still "found": comp_masked true, company "Verified Employer").
 * - masked:  the read was refused or stayed ambiguous. Not evidence of absence: keep the id, keep the place.
 * - missing: the server said so definitively (`jobLookup: "not-found"`), or there was no id to read.
 */
export type JobReadResult =
  | { status: "found"; job: LiveJob }
  | { status: "masked" }
  | { status: "missing" };

const detailInFlight = new Map<string, Promise<JobReadResult>>();

/**
 * The discriminated read, for callers that must tell "withheld" from "absent" (the detail view's
 * not-found branch). Returns a copy of the job so a caller's edits cannot reach the shared result.
 */
/**
 * The Similar jobs rail: a rail that cannot show the reader a DIFFERENT job is worse than no rail.
 *
 * Live, 21 Dec (job detail lane, confirmed against the card): five distinct postings whose full titles were identical -
 * "Founding Lead, Client Onboarding & Implementation" - filled the rail, and to a Free reader they were indistinguishable
 * because the employer is masked. The rail was the first five rows of the same-category pool with no dedupe, so a category
 * dominated by one role, or one requisition re-posted across boards, filled it with five cards that read the same.
 *
 * Two postings are "the same card" here when the normalised title AND the employer NAME THE READER SEES match. The key
 * is deliberately the displayed company and not the company group id: on a masked card every employer prints the same
 * name, so two postings a Free reader cannot tell apart are one card to them, whatever the hidden ids say. Using the
 * group id would have kept five cards that read identically, which is the defect this exists to remove.
 *
 * Under `minDistinct` survivors the rail is hidden: [] is the caller's signal to render nothing.
 */
export function distinctSimilarJobs<T extends { id?: string | null; title?: string | null; company?: string | null; companyGroupId?: string | null; company_id?: string | null }>(
  rows: readonly T[],
  selectedId: string | null | undefined,
  limit = 5,
  minDistinct = 2
): T[] {
  const normalise = (v: unknown) =>
    String(v ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const seen = new Set<string>();
  const out: T[] = [];
  for (const row of rows) {
    if (!row || (row.id && selectedId && String(row.id) === String(selectedId))) continue;
    const employer = normalise(row.company);
    const key = `${normalise(row.title)}|${employer}`;
    // A row with neither a title nor an employer cannot be told apart from anything: it does not earn a slot.
    if (!normalise(row.title) && !employer) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= limit) break;
  }
  return out.length >= minDistinct ? out : [];
}

/**
 * The rail's whole decision, in one place so it can be tested: same category first, the same country only as a fallback,
 * the job the reader is on removed, then distinctSimilarJobs. A rail that cannot show a different job is no rail.
 */
export function similarJobsFor<
  T extends { id?: string | null; title?: string | null; company?: string | null; category?: string | null; country?: string | null }
>(pool: readonly T[], selectedJob: { id?: string | null; category?: string | null; country?: string | null } | null | undefined, limit = 5): T[] {
  if (!selectedJob) return [];
  const cat = String(selectedJob.category ?? "").toLowerCase();
  const country = String(selectedJob.country ?? "").toUpperCase();
  const others = pool.filter((j) => j && (!j.id || !selectedJob.id || String(j.id) !== String(selectedJob.id)));
  const sameCategory = others.filter((j) => cat && j.category && String(j.category).toLowerCase() === cat);
  const sameCountryFallback = others.filter(
    (j) => !(cat && j.category && String(j.category).toLowerCase() === cat) && country && j.country && String(j.country).toUpperCase() === country
  );
  return distinctSimilarJobs([...sameCategory, ...sameCountryFallback], selectedJob.id, limit);
}

export async function readLiveJobById(jobId: string, isPro: boolean = false): Promise<JobReadResult> {
  const key = `${isPro ? "pro" : "free"}:${(jobId || "").trim()}`;
  let pending = detailInFlight.get(key);
  if (!pending) {
    pending = loadLiveJobById(jobId, isPro).finally(() => { detailInFlight.delete(key); });
    detailInFlight.set(key, pending);
  }
  const result = await pending;
  return result.status === "found" ? { status: "found", job: { ...result.job } } : result;
}

/** Concurrent detail requests for the same job and tier share one network round trip (select + refresh effect). */
/**
 * The same read as getLiveJobById, for a bounded set of ids at once.
 *
 * The tracker draws a badge per tracked application and used to issue one single-id read per row - up to 60 requests
 * on one page load, with a hard ceiling at 60 because every badge cost a request. The search route answers `ids=` as
 * a bounded batch (at most MAX_BATCH_IDS per request, refused above it), so one request reads the whole set. Each row
 * comes back in the same wire shape the single read returns, and the mapping below is the single read's own:
 * isExpired from the same three fields, no second copy to drift.
 */
/** The server's own ceiling on one `ids=` request (src/app/api/jobs/search/route.ts MAX_BATCH_IDS). */
const MAX_BATCH_IDS_PER_REQUEST = 60;

export async function getLiveJobsByIds(ids: string[]): Promise<Record<string, LiveJob>> {
  const unique = Array.from(new Set((ids || []).filter((id): id is string => Boolean(id))));
  const found: Record<string, LiveJob> = {};
  if (unique.length === 0 || typeof window === "undefined") return found;
  let token: string | undefined;
  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    token = session?.access_token;
  } catch {}
  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  // The server refuses a batch above its own cap, so the client never sends one: chunks here, not a truncation there.
  for (let start = 0; start < unique.length; start += MAX_BATCH_IDS_PER_REQUEST) {
    const chunk = unique.slice(start, start + MAX_BATCH_IDS_PER_REQUEST);
    try {
      const res = await fetch(`/api/jobs/search?ids=${encodeURIComponent(chunk.join(","))}`, { headers });
      if (!res.ok) continue;
      const json = await res.json();
      for (const job of (json?.jobs || []) as any[]) {
        found[job.id] = {
          ...job,
          isExpired: Boolean(job.isExpired || job.status === "expired" || job.status === "closed"),
          proUnlockError: null,
        } as LiveJob;
      }
    } catch (error: any) {
      log.warn("Batch job read failed", { error: error?.message || String(error), ids: chunk.length });
    }
  }
  return found;
}

export async function getLiveJobById(jobId: string, isPro: boolean = false): Promise<LiveJob | null> {
  const result = await readLiveJobById(jobId, isPro);
  return result.status === "found" ? { ...result.job } : null;
}

async function loadLiveJobById(jobId: string, isPro: boolean = false): Promise<JobReadResult> {
  // One reference instant per response: every score and revision below is computed at it.
  const scoredAt = Date.now();
  if (!jobId || !jobId.trim()) return { status: "missing" };
  const cleanId = jobId.trim();

  let proUnlockError: ProUnlockError | undefined;

  // 1. If Pro user, fetch full unlocked job from authenticated server endpoint
  if (isPro) {
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;
      if (token) {
        let res: Response | null = null;
        try {
          res = await fetch(`/api/jobs/pro?id=${encodeURIComponent(cleanId)}`, {
            headers: {
              Authorization: `Bearer ${token}`,
            },
          });
        } catch (fetchErr: any) {
          log.error(`[API /jobs/pro error]: Network failure unlocking job ${cleanId} (${fetchErr?.message || "fetch failed"})`);
          proUnlockError = { isNetworkError: true, message: "Network connection error while unlocking Pro job details." };
        }

        if (res) {
          if (res.ok) {
            const { job } = await res.json();
            if (job) {
              const isInactive = Boolean(job.isExpired || job.is_expired || job.is_active === false || job.status === "expired" || job.status === "closed");
              return {
              status: "found",
              job: {
                id: job.id,
                title: proUnlockJobTitle(job.title),
                company: stripHtmlAndExecutableMarkup(job.company || ""),
                location: job.comp_masked === true ? "" : stripHtmlAndExecutableMarkup(job.location || (job.remote ? "Remote (Worldwide)" : "Remote")),
                date: formatPostedDate(job.posted_at || job.first_seen_at || job.created_at),
                salary: stripHtmlAndExecutableMarkup(job.salary_display || formatSalaryUnlessUnknown(job.salary_min, job.salary_max, job.currency, job.salary_period) || job.salary_text || ""),
                salary_display: job.salary_display || null,
                salary_original: job.salary_original || null,
                // Three-valued for the same reason as the pool mapper above: a payload that never decided this row's
                // mask (a guest's row carries no comp_masked at all) must not read as "the server opened it".
                comp_masked: compMaskedFromRow(job),
                category: stripHtmlAndExecutableMarkup(job.category || "other"),
                role_category: job.role_category || detectRoleCategory(job.title, job.category, job.skills),
                top_keywords: Array.isArray(job.top_keywords) && job.top_keywords.length > 0
                  ? job.top_keywords.slice(0, 8)
                  : extractTopKeywords(job.title, job.description, job.skills, 8),
                remote: Boolean(job.remote),
                is_remote: Boolean(job.is_remote ?? job.remote),
                remoteScope: job.remote_scope || undefined,
                remoteEligibility: job.remote_eligibility || undefined,
                country: displayCountry(job.country_code, job.country),
                type: wireJobType(job.job_type),
                directSource: Boolean(job.verified ?? true),
                applyUrl: isInactive ? "" : (sanitizeExternalUrl(job.apply_url) || ""),
                applyDestination: classifyApplyDestination(isInactive ? "" : (sanitizeExternalUrl(job.apply_url) || "")),
                description: stripHtmlAndExecutableMarkup(job.description || ""),
                skills: job.skills || [],
                postedAt: job.posted_at || job.first_seen_at || job.created_at,
                firstSeenAt: job.first_seen_at ?? null,
                ...(job.workAuthorizationRequirements ? { workAuthorizationRequirements: job.workAuthorizationRequirements as WorkAuthRequirements } : {}),
                ...(job.supplemental ? { supplemental: job.supplemental as SupplementalJobFieldsWire } : {}),
                isExpired: isInactive,
                status: isInactive ? "expired" : (job.status || "active"),
                // Same employer logo / domain resolution as the Pro listing (search route): job logo, then companies.*.
                logoUrl: job.logo_url || job.logoUrl || job.companies?.logo_url || null,
                logo_url: job.logo_url || job.logoUrl || job.companies?.logo_url || null,
                companyLogoUrl: job.companies?.logo_url || null,
                companyDomain: job.companies?.domain || null,
                companyId: job.company_id || job.companyId || job.companyProfile?.companyId || null,
                company_id: job.company_id || job.companyId || job.companyProfile?.companyId || null,
                companyProfile: mapCompanyProfilePayload(job.companyProfile, job.company_id),
                matchScore: typeof job.matchScore === "number" ? job.matchScore : null,
                matchScoreSuppressed: job.matchScoreSuppressed === true,
                scoreBasis: job.scoreBasis ?? null,
                matchBreakdown: job.matchBreakdown && typeof job.matchBreakdown === "object" ? job.matchBreakdown : null,
                scoreRevision: job.scoreRevision ?? null,
                // Why there is no body, when there is none. The page words the absence from it.
                descriptionState: descriptionStateOf(job),
              },
              };
            }
          } else {
            log.error(`[API /jobs/pro error]: Pro unlock failed with status ${res.status}`);
            proUnlockError = {
              status: res.status,
              message: res.status === 403
                ? "Pro subscription required to access full job details."
                : `Pro unlock request failed with status ${res.status}`,
            };

            if (res.status === 401) {
              // Only redirect if getSession shows no session (prevents redirect loop)
              const { data: { session: currentSession } } = await supabase.auth.getSession();
              if (!currentSession && typeof window !== "undefined") {
                const currentPath = window.location.pathname + window.location.search;
                window.location.assign(`/login?returnTo=${encodeURIComponent(currentPath)}`);
              }
            }
          }
        }
      }
    } catch (proErr: any) {
      log.error(`[API /jobs/pro error]: Unexpected error during Pro unlock (${proErr?.message || "error"})`);
      if (!proUnlockError) {
        proUnlockError = { isNetworkError: true, message: "Network error unlocking Pro job details." };
      }
    }
  }

  // 2. Query server search endpoint for single job (works for both active and inactive/expired roles)
  if (typeof window !== "undefined") {
    try {
      let token: string | undefined;
      try {
        const supabase = createClient();
        const { data: { session } } = await supabase.auth.getSession();
        token = session?.access_token;
      } catch {}
      const headers: Record<string, string> = {};
      if (token) headers["Authorization"] = `Bearer ${token}`;

      const res = await fetch(`/api/jobs/search?id=${encodeURIComponent(cleanId)}`, { headers });
      if (res.status === 403) {
        // The gate refused this read. That is not evidence the job does not exist.
        return { status: "masked" };
      }
      if (res.ok) {
        const json = await res.json();
        // The route answers definitively when it read the base jobs table: no row means no such job, so the
        // client-side fallback below would only add two round trips it cannot answer (anon holds no grant on
        // public.jobs, and the jobs_public view filters inactive rows out). Without the marker the answer is
        // ambiguous, so the fallback still runs.
        if (json?.jobLookup === "not-found") return { status: "missing" };
        if (Array.isArray(json.jobs) && json.jobs.length > 0) {
          const job = json.jobs[0];
          return {
              status: "found",
              job: {
            ...job,
            isExpired: Boolean(job.isExpired || job.status === "expired" || job.status === "closed"),
            proUnlockError,
          },
          };
        }
      }
    } catch (fetchErr) {
      log.warn("Server search single job fetch failed, falling back to direct query:", { error: fetchErr });
    }
  }

  // Fallback / direct Supabase client query:
  try {
    const supabase = createClient();
    const selectColumns =
      "id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type, verified, posted_at, created_at, status, is_active";

    let { data } = await supabase
      .from("jobs_public")
      .select(selectColumns).or(VISIBLE_SOURCE_FILTER)
      .eq("id", cleanId)
      .maybeSingle();

    let isInactive = false;
    if (!data) {
      // Direct query fallback for inactive/expired row fixture
      const inactiveRes = await supabase
        .from("jobs")
        .select(selectColumns).or(VISIBLE_SOURCE_FILTER)
        .eq("id", cleanId)
        .maybeSingle();
      if (!inactiveRes.error && inactiveRes.data) {
        data = inactiveRes.data;
        isInactive = true;
      }
    }

    if (data) {
      const row = data as any;
      const expired = Boolean(isInactive || row.is_active === false || row.status === "expired" || row.status === "closed");
      return {
              status: "found",
              job: {
        id: row.id,
        title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
        company: MASKED_COMPANY_PLACEHOLDER,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        date: formatPostedDate(row.posted_at || row.created_at),
        salary: "",
        category: row.category || "other",
        remote: Boolean(row.remote),
        remoteScope: row.remote_scope || undefined,
        remoteEligibility: row.remote_eligibility || undefined,
        country: displayCountry(row.country_code, row.country),
        type: wireJobType(row.job_type),
        directSource: Boolean(row.verified),
        applyUrl: "",
        applyDestination: classifyApplyDestination(""),
        description: "",
        skills: [],
        scoreRevision: scoreInputRevision(row, false, scoredAt),
        postedAt: row.posted_at || row.created_at,
        firstSeenAt: row.first_seen_at ?? null,
        isExpired: expired,
        status: expired ? "expired" : (row.status || "active"),
        proUnlockError,
      },
      };
    }
  } catch (err) {
    log.warn("Public job fetch error:", { error: err });
  }

  // Every path that reached here failed to read the row: refused, errored, or answered ambiguously. None of
  // that is proof the job does not exist, so the detail view must not call it missing.
  return { status: "masked" };
}

let cachedAllActiveJobs: LiveJob[] | null = null;
let cacheTimestamp = 0;
const CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * Loads the full active live dataset across all pages in parallel chunks.
 */
export async function getAllActiveJobs(): Promise<LiveJob[]> {
  const now = Date.now();
  if (cachedAllActiveJobs && now - cacheTimestamp < CACHE_TTL_MS) {
    return cachedAllActiveJobs;
  }

  // Cache stampede guard: concurrent callers on an expired cache share one load.
  return singleFlight("jobs:getAllActiveJobs", loadAllActiveJobs);
}

/** One jobs_public row as the cached corpus shape. Shared by the complete read and the partial one. */
function mapActiveJobRow(row: any): LiveJob {
  return {
    id: row.id,
    title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
    company: MASKED_COMPANY_PLACEHOLDER,
    location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
    date: formatPostedDate(row.posted_at || row.created_at),
    salary: "",
    category: row.category || "other",
    remote: Boolean(row.remote),
    remoteScope: row.remote_scope || undefined,
    remoteEligibility: row.remote_eligibility || undefined,
    country: displayCountry(row.country_code, row.country),
    type: wireJobType(row.job_type),
    directSource: Boolean(row.verified),
    applyUrl: "",
    applyDestination: classifyApplyDestination(""),
    description: "",
    skills: [],
    postedAt: row.posted_at || row.created_at,
    firstSeenAt: row.first_seen_at ?? null,
  };
}

async function loadAllActiveJobs(): Promise<LiveJob[]> {
  const now = Date.now();
  try {
    const supabase = createClient();
    const { count, error: countError } = await supabase
      .from("jobs_public")
      .select("id", { count: "exact", head: true }).or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active");

    // A count that did not answer is not a count of 1,000: defaulting to it reads ONE chunk and then treats it as the
    // whole corpus, which is the same defect as a failed chunk by a quieter route. The count only decides how many
    // chunks to ask for; whether the result is complete is decided below, from the rows.
    const countKnown = !countError && typeof count === "number";
    const total = countKnown ? (count as number) : 1000;
    const CHUNK_SIZE = 1000;
    const numChunks = Math.max(1, Math.min(Math.ceil(total / CHUNK_SIZE), 3)); // Load up to 3000 rows max for active pool

    const readChunk = (i: number) => {
      const from = i * CHUNK_SIZE;
      const to = from + CHUNK_SIZE - 1;
      return supabase
        .from("jobs_public")
        .select(PUBLIC_SELECT_COLUMNS).or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active")
        .range(from, to);
    };
    // A failed chunk IS distinguishable on this path: PostgREST answers { data: null, error }, and an empty range
    // answers { data: [], error: null }. The old read dropped any chunk without data and then cached whatever was
    // left, so one failed chunk of three cached two thirds of the active set for the full TTL as if it were all of
    // it. Missing rows here are not a smaller answer, they are a wrong one: this loader is the corpus.
    const isFailed = (res: any) => Boolean(res?.error) || !Array.isArray(res?.data);
    const results: any[] = await Promise.all(Array.from({ length: numChunks }, (_, i) => readChunk(i)));

    // One retry of exactly the chunks that failed. A single retry, because the caller is a page render and the point
    // is to recover a transient read, not to turn a broken dependency into a slow one.
    const failedIdx = results.map((res, i) => (isFailed(res) ? i : -1)).filter((i) => i >= 0);
    if (failedIdx.length > 0) {
      const retried = await Promise.all(failedIdx.map((i) => readChunk(i)));
      failedIdx.forEach((chunkIndex, k) => { results[chunkIndex] = retried[k]; });
    }
    // With no count to bound the read, a full last chunk cannot be told apart from a corpus that continues past the
    // three-chunk cap, so it is not a complete set either.
    const lastChunkFull = (results[numChunks - 1]?.data?.length ?? 0) >= CHUNK_SIZE;
    const incomplete = results.some(isFailed) || (!countKnown && lastChunkFull);
    const allRows: any[] = [];
    for (const res of results) {
      if (Array.isArray(res?.data)) {
        allRows.push(...res.data);
      }
    }

    if (incomplete) {
      // Serve the rows that did arrive, but never cache them: a partial corpus cached for five minutes is the failure
      // this guard exists to prevent, and the next call has to be free to read the missing chunk again.
      log.warn("getAllActiveJobs: the active corpus was not read in full; serving partial rows without caching", {
        chunks: numChunks, failedChunks: failedIdx.length, countKnown, lastChunkFull,
      });
      return allRows.map(mapActiveJobRow);
    }

    if (allRows.length > 0) {
      const mapped: LiveJob[] = allRows.map(mapActiveJobRow);

      cachedAllActiveJobs = mapped;
      cacheTimestamp = now;
      return mapped;
    }
  } catch (err) {
    log.warn("getAllActiveJobs error:", { error: err });
  }

  return [];
}

/**
 * Computes fit diagnostics across the corpus and returns the top ranked jobs for the given candidate profile.
 * Delegates to the server-side /api/jobs/top10 endpoint to avoid heavy client-side downloads.
 */
export async function getTopRankedJobsForCandidate(
  candidate: CandidateProfile,
  limit = 10,
  isPro = false
): Promise<{ job: LiveJob; diagnostics: FitDiagnosticsResult }[]> {
  if (!isPro) {
    // Pro-only feature: strictly return empty array for non-Pro to prevent unentitled data exposure
    return [];
  }
  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const token = session?.access_token;

    if (token && isPro) {
      const res = await fetch("/api/jobs/top10", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ candidate, limit }),
      });

      if (res.status === 403) {
        return [];
      }

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.jobs) && data.jobs.length > 0) {
          return data.jobs;
        }
      }
    }
  } catch (err) {
    log.warn("[getTopRankedJobsForCandidate] Server top10 fetch failed, using fallback:", { error: err });
  }

  // Graceful client fallback using unified scoring and identical inputs
  const result = await getLiveJobs({
    sortBy: "match",
    candidate,
    pageSize: Math.max(limit, 25),
    isPro,
  });

  // getLiveJobs already ranked these with the shared recommendation scorer (relevance gate included);
  // diagnostics only explain the match and carry that same score.
  // Every job the feed served is explained, zero score included: a row is never absent because of its number.
  const scored = result.jobs
    .map((job) => {
      const diagnostics = computeFitDiagnostics(candidate, {
        id: job.id,
        title: job.title,
        company: job.company,
        location: job.location,
        remote_scope: job.remoteScope || (job.remote ? "worldwide" : undefined),
        category: job.category,
        skills: job.skills,
        evidencedSkills: job.evidencedSkills,
        lean: job.lean,
        salary_text: job.salary,
        description: job.description,
      });

      return { job, diagnostics: withSharedScore(diagnostics, job.matchScore as number) };
    });

  scored.sort((a, b) => b.diagnostics.score - a.diagnostics.score);
  return scored.slice(0, limit);
}
