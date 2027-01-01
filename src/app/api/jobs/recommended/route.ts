import { feedDbPaging } from "@/lib/jobs/feedSort";
import { emptyEnv } from "@/lib/api/envCheck";
import { isFlagEnabled } from "@/lib/flags/flags";
import { continuationPoolActive, hasExplicitFilterParams } from "@/lib/jobs/continuationGate";
import { MAX_OFFSET_PAGE } from "@/lib/jobs/offsetPage";
import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { recommendationTiming } from "@/lib/jobs/recommendationTiming";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import { MIN_RESPONSE_DEADLINE_MS, RECOMMENDED_DEADLINE_ENV, forceDeadlineRequested, resolveResponseDeadlineMs, withResponseDeadline } from "@/lib/api/responseDeadline";
import { withRouteSpan } from "@/lib/monitoring/tracing";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { companyFilterAllowed } from "@/lib/jobs/companyFilterGate";
import { jobHasAnySkill } from "@/lib/jobs/skillKey";
import { applyRequiredYears, parseExcludedSkillParams, excludedSkillsKeysEnabled, EXCLUDED_SKILLS_KEYS_FLAG, parseIndustryParams, industryFilterRpcReady, INDUSTRY_FILTER_RPC, requiredYearsFromParams } from "@/lib/preferences/advancedFilters";
import { applyPreferenceExclusions, parsePreferenceExclusionParams, preferenceExclusionsActive, PREFERENCE_EXCLUSIONS_FLAG } from "@/lib/jobs/preferenceExclusions";
import { applyLocationPoolFilter, filterRowsByLocation, locationAdmitsRow, resolvePlaceCountryCode } from "@/lib/jobs/locationFilter";
import { resolvePreferenceExclusionsForQuery } from "@/lib/jobs/preferenceExclusions.server";
import { isRequiredYearsRangeActive } from "@/lib/jobs/requiredYears";
import { EXPERIENCE_BANDS_FLAG, UNSTATED_YEARS_CLAUSE, YEARS_BANDS_PARAM, experienceBandsEnabled, parseYearsBands, splitYearsBands, yearsBandsOrExpression } from "@/lib/jobs/yearsBands";
import { applyFeedConstraints, companyConstraintsActive, datePostedCutoff, feedConstraintsFromParams } from "@/lib/preferences/feedConstraints";
import { loadDisplayScoreAnswers, sharedDisplayBreakdown, sharedDisplayScore, sharedRawScore } from "@/lib/jobs/displayScore";
import { createScoreShadow, logScoreShadow } from "@/lib/jobs/recommendations";
import { leanProListFields } from "@/lib/jobs/leanList";
import { experienceFact } from "@/lib/jobs/jobFacts";
import { poolSelectColumns } from "@/lib/jobs/poolSelect";
import { JOB_POOL_CITY_ID_SELECT, POOL_CITY_BUDGET_MS, POOL_ID_FETCH_MARGIN, canServeCityReadOnPool, chunkIds, fillJobFunctionFallback, poolCityParamsAllowed, restoreServedOrder } from "@/lib/jobs/jobPoolCityRead";
import { countDegradedAnswer } from "@/lib/jobs/degradedCounter";
import { scoreBasisOf } from "@/lib/jobs/scoreBasis";
import { readSessionCookieToken } from "@/lib/auth/cookieSession";
import { readReaderIdentity } from "@/lib/auth/readerIdentity";
import { ladderConfigVersion } from "@/lib/jobs/rankingShape";
import { scoreDebugEnabled } from "@/lib/jobs/scoreDebugGate";
import { detectRoleCategory } from "@/lib/jobs/highVolumeEnrichment";
import { NextResponse } from "next/server";
import { scoreInputRevision, fnv1aHex, MATCH_SCORE_VERSION, compareByRecommendedRanking } from "@/lib/matcher/scoring";
import { getRedis } from "@/lib/cache/redis";
import { readFeedPrepool, writeFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { scheduleLatePoolCacheWrite } from "@/lib/jobs/latePoolCacheWrite";
import { applyEligibilityFilter } from "@/lib/jobs/eligibility";
import { omitsEligibilityPrefilter } from "@/lib/jobs/poolEligibilityOmission";
import { eligibilityIndexedFilter, eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import { RECOMMENDED_FILTER_PARAMS, unhonouredLevelValue, unknownFilterParam } from "@/lib/jobs/filterParamGuard";
import { applyReaderClauses, readerClausePlan } from "@/lib/jobs/readerClauses";
import {
  buildRankedListKey, decodeRankedListValue, encodeRankedListValue, entryFreshness, filterSignature, valueMatchesKey,
  CONTRACT_VERSION as RANKED_LIST_CONTRACT, type RankedListKeyInput, type RankedRowProvenance,
} from "@/lib/checklist/sharedCacheContract";
import { resolveFeedEntitlement } from "@/lib/jobs/feedEntitlement";
import { prepoolReadBudgetMs } from "@/lib/jobs/readBudget";
import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { salaryForDisplay } from "@/lib/salary/parser";
import { runtimeFlagOn } from "@/lib/flags/flagOverrides";
import { platformPausedResponse } from "@/lib/flags/platformPause";
import { appendServerTiming, middlewareTimingFrom, startTiming } from "@/lib/observability/serverTiming";
import { LOCK_LOCATION_SALARY_FLAG, lockLocationSalaryEnabled, withLockedFields } from "@/lib/jobs/lockedFields";
import { enforceOpenRowCount, openRowIdsForPage } from "@/lib/jobs/openRows";
import { OPEN_ROW_HYDRATE_COLUMNS } from "@/lib/jobs/openRowHydrate";
import { strictCapMs } from "@/lib/jobs/queryBudget";
import { LOCATION_VIEW_REFUSAL, locationFilterNeedsTheTable } from "@/lib/jobs/locationViewGuard";
import { cardKey } from "@/lib/jobs/openingsByCard";
import { cheapDegradedResponse, EXCLUSION_OVERFETCH_ROWS, FALLBACK_ALLOWANCE_MS, FEED_ANSWERS_CACHE_TTL_SECONDS } from "@/lib/jobs/deadlineFallback";
import { VIEWER_HEADER, viewerTierOf, type ViewerTier } from "@/lib/jobs/viewerHeader";
import { SALARY_MIN_NORMALIZED_FLAG, salaryMinNormalizedEnabled, applySalaryMin, salaryMinToUsdYearly, salaryBelowFloor, salaryFloorUnapplied } from "@/lib/salary/minFilter";
import { resolveFloorCurrency } from "@/lib/salary/floorCurrency";
import { feedNoCountEnabled } from "@/lib/jobs/feedNoCount";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { orderByExactCategory } from "@/lib/jobs/exactCategory";
import { parseSourceTypeParam } from "@/lib/jobs/sourceTypeParam";
import { getSupabaseAdminClient, getRuntimeEnv, getClientIpFromRequest, checkRateLimit, warmSupabaseConnection } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit, FEED_RATE_LIMIT, searchRateLimitStore } from "@/lib/api/sharedRateLimit";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { loadTestBypass } from "@/lib/api/loadTestBypass";
import { capJobsPerCompany, capJobsPerCompanyPage, capPageHolding, buildCompanyGroupIdMap, COMPANY_GROUP_SECRET_ENV } from "@/lib/jobs/capping";
import { OnboardingAnswers, rankJobsByRecommendation, hasOnboardingAnswers, hasResumeSignals, buildRelevancePrefilter, rankContinuation } from "@/lib/jobs/recommendations";
import { createLogger } from "@/lib/observability/logger";
import { COUNTRY_EQUALITY_FLAG, countryEqualityOnly, displayCountry, explicitCountryConstraint, explicitCountryExclusion, normalizeUserCountries, savedCountriesCountryExclusion, savedCountriesEligibilityArms, savedCountriesOrClause, savedCountriesSplitArms } from "@/lib/countries";
import { mergePoolArms, poolPlacesLost } from "@/lib/jobs/poolArms";
import { schedulePoolFallback } from "@/lib/jobs/schedulePoolFallback";
import { isExplicitClear } from "@/lib/preferences/savedValueOverride";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { readScoringInputs, leanScoringRow } from "@/lib/jobs/scoringInputs";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import { buildExperienceLevelOrClause, parseExperienceLevels, EARLY_CAREER_OR_CLAUSE, refuseSeniorTitles } from "@/lib/jobs/experienceLevels";
import { jobTypeEqualityValues, jobTypeOrClause, workModelExclusionClause, workModelOrClause } from "@/lib/jobs/jobFilters";
import { combineLevelClause, levelExceptionClause, levelExceptionTerms } from "@/lib/jobs/contradictoryFilters";
import { normalizeUserCountries as normalizeEligibleCountries } from "@/lib/jobs/eligibility";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { continueAcrossTiers, type Relaxation } from "@/lib/checklist/tierContinuation";
import { planRungs, rungLabels, orderRelaxations, RUNG_RELAXATION, belowFloorRequested, BELOW_FLOOR_PARAM, DEGRADED_RELAXATION, SALARY_FLOOR_RELAXATION } from "@/lib/jobs/relaxationLadder";
import { otherCategoryClause } from "@/lib/jobs/otherCategory";
import { negateClause } from "@/lib/jobs/clauseNegation";
import { clausesOf, droppedFilters, markDegradedRows } from "@/lib/jobs/degradedRowMarking";
import { readLadderTail } from "@/lib/jobs/ladderTailRead";
import { strictContinuationCovers, strictContinuationWindow } from "@/lib/jobs/strictContinuation";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";
import {
  JOB_FUNCTION_CATEGORY_PARAM,
  JOB_FUNCTION_FILTER_RPC,
  JOB_FUNCTION_PILL_FILTER_FLAG,
  JOB_FUNCTION_PILL_PARAM,
  JOB_FUNCTION_SECTION_PARAM,
  jobFunctionArgsForReader,
  jobFunctionFilterArgs,
  jobFunctionFilterServable,
  jobFunctionPickResolves,
  jobFunctionConflictDetail,
  jobFunctionPillFilterEnabled,
  pillBackupArgs,
} from "@/lib/jobs/jobFunctionFilterV3";
import { cursorAdvances, FEED_TAIL_BELOW_READ_ROWS, FEED_TAIL_HELD_MAX, lowestServedAnchor, rungAnchorAdvances, type RungAnchor } from "@/lib/pagination/feedTailCursor";
// Signing and verification are server-only: the key never enters the client graph (service.ts, which the feed page
// imports, reads and mints the browser's own local tail cursor with the plain encode/parse helpers only).
import { signFeedTailCursor, readFeedTailCursor, feedCursorSecret, signRankedFeedCursor, readRankedFeedCursor, servedKey, servedNames } from "@/lib/pagination/feedTailCursorSigning";
import { poolFingerprint } from "@/lib/pagination/rankedFeedCursor";
import { runTierFanout } from "@/lib/jobs/tierFanout";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { categoryFilterOrClause, categoryFilterSpec, matchesCategorySpec } from "@/lib/jobs/categoryTitleFallback";
import { expandCategoryFilter } from "@/lib/taxonomy";
import { hydrateProPage } from "@/lib/jobs/proHydrate";
import { orderPageRows } from "@/lib/jobs/pageOrder";
import { guestFeedCountry } from "@/lib/jobs/feedCountry";
import { orderByPrintedScore } from "@/lib/jobs/orderByPrintedScore";
import { feedPoolCacheName, poolParamsSignature } from "@/lib/jobs/poolCacheKey";
import { orderRunsByPrintedNumber } from "@/lib/jobs/printedOrder";
import { routeErrorContext } from "@/lib/observability/routeErrorContext";
import { probeFillsThePage } from "@/lib/jobs/probeChoice";
import { hedgePoolArms } from "@/lib/jobs/poolArmHedge";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { readDeferredDescriptions, readStoredDescriptions, unavailableStoredMap, hydrateScoreInputRow, type DeferredDescriptionReadResult } from "@/lib/jobs/descriptionRead";
import { markProfileSeen } from "@/lib/jobs/profileSeen";

const baseLog = createLogger({ context: { route: "/api/jobs/recommended" } });

/**
 * What the user asked for, in the three shapes a pool reader needs and no reader has to re-derive from an answers
 * object. A timeout fallback has no answers to read a saved role, a saved country or a field from, so those three
 * travel here instead: a fallback may drop what costs time, never what carries meaning.
 */
type PoolIntent = {
  /** Saved-role exception terms for the Level filter, already sanitised by levelExceptionTerms. */
  roleExceptions: string[];
  /** The saved-country superset, so a fallback still narrows to the countries the user saved. */
  savedCountryCodes: string[];
  /** The relevance pre-filter clause, so a fallback still narrows to the user's own field. */
  relevanceOrClause: string | null;
};

export const runtime = "edge";

// SPEC 19: start the connection to the project while the first request in this isolate is still parsing, so its pool
// read is not the one that pays for the handshake. Deliberately not awaited - see warmSupabaseConnection. If it loses
// the race the fallback still answers, still discloses itself in `x-cm-degraded`, and nothing here changes that.
//
// Stated plainly, because the first version of this comment overclaimed it: in production this DOES cause one HEAD
// request from the module body, through the client serviceHandler builds. What keeps this route's standing "no network
// I/O of its own" control meaningful is that the warm issues nothing in a test run (#4090): it did, against the injected
// fake, and every suite importing this route counted an extra read. The control now asserts the route's own reads, and
// the warm is not one of them - in test or otherwise.
void warmSupabaseConnection();

/**
 * How many rows the ranked pool reads for one request.
 *
 * Owner, 19 Dec, via main, from the performance lane's numbers: 1000 -> 500. Warm, the same predicate measures 636ms
 * at 1,000 rows and 317ms at 500, and the ratio of rows walked to rows served is slightly better at 500 because a
 * 25-card page stops wasting the tail of the fetch.
 *
 * Two things this does NOT fix, written here so nobody reads it as a cure:
 * - Cold is 14s at 1,000 and the pool size does not change that. The hedge against a cold reader is a separate patch,
 *   not this constant.
 * - Changing this constant changes the pool cache key (it is part of the key below), so every warm entry is invalidated
 *   once when this deploys. The first requests after the deploy each pay a full pool read - a one-time cliff on a route
 *   that is read constantly, which repopulates within minutes. It is stated here rather than smoothed over with a
 *   dual-size window: two readable sizes forever is a worse debt than one afternoon of cold reads.
 *
 * The pool is a cap, not an ending: a page past it continues on the strict filters by keyset, so a smaller pool moves
 * where that continuation starts, it does not remove rows from the feed.
 */
const RECOMMENDED_POOL_SIZE = 500;
/**
 * The pool's row count for THIS request (21 Dec 2026). The constant above is the default and the ceiling: a deploy with
 * no env set behaves exactly as before, and the env can only ask for fewer rows, never more. Server-side only - there is
 * deliberately no query parameter, because a caller choosing its own pool size is a caller choosing how much of the
 * database to read.
 *
 * Why it exists: a location-filtered cold pool costs ~4s (San Francisco 4,134ms against 667ms with no location, same 500
 * rows), and the rows a reader's city can actually use are a fraction of what the pool fetches - 10.6% for San Francisco
 * measured on the newest 1,000 US rows. Shrinking the pool is the lever; this is the switch that lets it be measured on
 * a real build before it is turned on for anyone.
 */
function poolRowsFromEnv(env: string | undefined): number {
  const raw = Number.parseInt(String(env ?? "").trim(), 10);
  if (!Number.isFinite(raw) || raw <= 0) return RECOMMENDED_POOL_SIZE;
  return Math.max(25, Math.min(RECOMMENDED_POOL_SIZE, raw));
}
// How long a HEALTHY pool stays cached. 45s meant any quiet minute was a cold read: measured on 86bb87f92dd6, a read
// wrote the entry and a read 50 seconds later missed it, while a read 1 second later hit it in 5-9ms. The ads shape
// straddles the 1800ms strict cap, so most of its reads that miss the cap store nothing and the next reader pays the
// whole cold path again. Five minutes turns "cold on every read after a quiet minute" into "cold once every five".
// The cost is freshness: a healthy pool can be up to five minutes old, so a job posted inside that window does not
// appear on this shape until the entry expires. A degraded answer is still never stored.
const POOL_CACHE_TTL_SECONDS = 300;
// The per-company cap the feed serves under (capJobsPerCompany's own default, named once), and how far a cursor page
// may read on to fill itself after the cap has removed rows from the window it was given.
const COMPANY_CAP_PER_PAGE = 3;
const STRICT_CAP_BACKFILL_ROUNDS = 3;

/**
 * The Experience facet as ONE PostgREST tree.
 *
 * One definition, because a relaxed rung has to negate exactly the predicate the strict pool applies: two copies of
 * these branches would drift and the rung would then exclude the wrong rows, which is a list that ends early or repeats.
 * The branches and their terms are the ones the filter has always used.
 */
function experienceStrictTree(raw?: string | null): string | null {
  const exp = (raw || "").trim().toLowerCase();
  if (!exp || exp === "all" || exp === "all experience") return null;
  if (exp.includes("8") || exp.includes("lead") || exp.includes("staff") || exp.includes("principal")) {
    return "or(title.ilike.%staff%,title.ilike.%principal%,title.ilike.%lead%)";
  }
  if (exp.includes("3-5") || exp.includes("3 to 5") || exp.includes("mid")) {
    // Senior and sr. are NOT excluded at mid (owner, 12 Dec): a mid reader still sees senior roles.
    return `and(${["senior", "sr.", "staff", "principal", "lead", "junior", "entry"].map((t) => `title.not.ilike.%${t}%`).join(",")})`;
  }
  if (exp.includes("1-3") || exp.includes("1 to 3") || exp.includes("entry") || exp.includes("junior") || exp.includes("intern")) {
    return `and(or(${EARLY_CAREER_OR_CLAUSE}),${["senior", "sr.", "staff", "principal", "lead"].map((t) => `title.not.ilike.%${t}%`).join(",")})`;
  }
  if (exp.includes("5") || exp.includes("senior") || exp.includes("sr")) {
    return "or(title.ilike.%senior%,title.ilike.%sr.%)";
  }
  return null;
}

/** The internships chip's clause: stored job type, then the title shapes that are internships. One definition. */
const INTERNSHIP_OR_CLAUSE =
  "job_type.eq.internship,title.imatch.\\yinternship\\y,title.imatch.\\yinternships\\y,title.imatch.\\yintern\\y,title.imatch.\\yco-?op\\y";
/** The fresher chip's clause, same rule, plus the senior/director refusal the row's second half needs. */
const FRESHER_OR_CLAUSE = refuseSeniorTitles(
  "title.imatch.\\yjunior\\y,title.imatch.\\yentry\\y,title.imatch.\\yassociate\\y,title.imatch.\\yinternship\\y,title.imatch.\\yintern\\y,job_type.eq.internship",
);

/**
 * The one dimension a relaxed rung gives way on (owner, 16 Dec, via main).
 *
 * A rung's rows are the rows that match the RELAXED filter AND do NOT match the STRICT one. By definition those are rows
 * the reader's own filters never served, so a rung cannot repeat a row and no id list has to be carried in the cursor.
 * Before this, every rung was read below the reader's cursor: once a walk is deep that anchor sits at the oldest edge of
 * the corpus, so each remaining rung read dry and the ladder's end meant "nothing older than the reader" rather than
 * "the ladder is exhausted" - measured live as 1,590 rows served, then hasNextPage false, with place, category and
 * country never relaxed.
 *
 * "place" is NOT here on purpose: it goes through applyLocationPoolFilter, a resolver that expands one typed place into
 * several spellings and columns, so there is no single clause to negate. That rung keeps reading from the reader's own
 * anchor, which is the behaviour it has today and a known limitation rather than a wrong negation - a rung that behaves
 * as before is a shorter list, while a rung with a wrong negation is a list that ends early or repeats.
 */
type StrictDimension = "job_type" | "category" | "seniority" | "date" | "country" | "work_model" | "job_function";



/** Largest possible uuid: the starting anchor for the null-posted segment, so `id.lt` covers every row in it. */
const NULL_SEGMENT_HEAD = "ffffffff-ffff-ffff-ffff-ffffffffffff";

/** Cards a signed-in feed may serve past its matches, the same budget the browser tail used. */
// The tail used to stop after 200 cards past the pool (FEED_TAIL_CARD_BUDGET), so a matched set larger than
// 1,000 hit a wall at 1,200 however far the reader scrolled. Owner, 12 Dec: the list must not finish. The


// How long the deadline path may reuse the answers the main path resolved. A reader's answers change when they edit
// their profile, not between two page loads - which is why this is hours and not the one minute it started as: a minute
// meant a slow spell longer than a minute emptied the cache, and the degraded page then had nothing to score with.
// How long the answers write may hold the response (27 Dec 2026). It is a cache put the page does not read back, so
// the response waits only long enough that a fast write still reports its own cost in `answerswrite`; anything slower
// runs detached and reports `pending`, and its outcome is logged when it lands.
const ANSWERS_WRITE_HEAD_MS = 25;
const ANSWERS_CACHE_TTL_SECONDS = FEED_ANSWERS_CACHE_TTL_SECONDS;
/**
 * What the answers cache write may spend when the handler lost the deadline race (20 Dec).
 *
 * A late handler's own block budget is already spent, so `retryRoom()` is 0 and the write would be skipped - which is
 * the case the write exists for. A cache put is a single platform call, not a database round trip; 400ms is generous
 * for it and it costs the reader nothing, because the response has already gone out.
 */
const ANSWERS_LATE_WRITE_MS = 400;
/**
 * Owner, 10 Dec: tier-continuation queries run at most this many at a time. Eight simultaneous 1,000-row queries
 * per short-pool request is a load shape nobody has measured; three waves still removes two thirds of the wall
 * time the sequential cascade cost.
 */
const TIER_QUERY_CONCURRENCY = 3;
/** Row 73 ranked-list TTL; matches the existing 5-minute in-process pool cache in jobs/service.ts. */
const RANKED_LIST_TTL_SECONDS = 300;
/** Room left under the request ceiling for formatting the page and writing the response. */
const RESPONSE_ASSEMBLY_MARGIN_MS = 300;

function sanitizeSearchQuery(input: string): string {
  if (!input) return "";
  return input
    .replace(/[%_(),"'`;\\$]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * GET /api/jobs/recommended
 *
 * Personalized Recommended Jobs endpoint using onboarding answers, plus the parsed onboarding
 * resume / LinkedIn PDF (soft boost, Step 2 flag on) when the user has one.
 * Enforces server-level Pro gating:
 * - Free users see the recommended list in the masked listing format with salary shown
 *   (owner, 24 Nov): company "Verified Employer", applyUrl "", description "", skills [].
 * - Pro users receive full unmasked job details.
 * - Detail, company, and apply stay Pro only; salary shows for every signed-in user.
 * - Fallback when a user has no answers: latest jobs.
 */
async function getHandler(
  req: Request,
  timing: ReturnType<typeof recommendationTiming>,
  deadlineMs: number,
  // Owner, 14 Dec: the deadline answer has to know what this request already resolved about the reader. Filled in as
  // soon as the entitlement read returns, so a deadline that fires later cannot report a paying reader as Free.
  resolved: { isPro: boolean | null; userId?: string | null; answers?: any; timingReader?: boolean } = { isPro: null },
  // Owner, 14 Dec: set the moment this request's answer has already gone out (the deadline produced a fallback page).
  // A handler that lost that race keeps running - the deadline cannot cancel it - and it must not then write the
  // caches a healthy reader will be served from, or keep doing the work that follows.
  abandoned: { value: boolean } = { value: false },
  // The stage marks live in this handler's scope, but the expiry response is built in the wrapper - so the arrays are
  // created there and filled here. At expiry the handler is still running under `abandoned`, so what the wrapper reads
  // is a snapshot: marks appended afterwards are post-deadline events no reader waited for, which is exactly why the
  // wrapper must read them synchronously and must never wait for or drain them. Waiting would turn a deadline into a
  // slow response, which is the thing this page exists to prevent.
  marks: { server: string[]; stage: string[]; on: boolean; requested?: boolean; reasons?: string[] } = { server: [], stage: [], on: false },
) {
  let responseStatus = 500;
  /** Set when the cheap read ANSWERED with no rows, and read by the zero-row answer below (28 Dec 2026). */
  let cheapAnsweredEmpty = false;
  /**
   * Set when a read this request would have used was refused before it was sent - the budget floor said no, so the query
   * never went out (28 Dec 2026). A refusal is not an answer: the read that was refused might have found rows, so the
   * page cannot say the list is empty. Every such request keeps its 503 and its retry prompt.
   */
  let aReadWasRefused = false;
  // The request's one wall-clock ceiling, from the deadline the wrapper in GET enforces. Every stage below takes
  // whichever deadline is sooner - its own budget or the room left under this ceiling - so the stages cannot add up
  // past the answer the reader waits for. The margin covers formatting and assembling the response.
  const responseDeadline = Date.now() + deadlineMs - RESPONSE_ASSEMBLY_MARGIN_MS;
  // Who this answer is for, published on the response (owner report, 21 Dec). Declared before `respond` because
  // every answer goes through it, including the ones built before the identity is known; "unknown" until the auth
  // block sets it, which is what a rate-limited or malformed answer honestly is.
  let viewer: ViewerTier = "unknown";
  // Three words, nothing about the reader (21 Dec). A resume read that missed its budget and one that found no resume
  // both arrive here as `null`, and `hasResume` then asks the pool for a different column set (`scoring_inputs` instead
  // of `description`) - so two different pool queries for the same account, with nothing in the answer saying which one
  // the caller is holding. `unread` is the read that did not arrive, `none` is a reader who has no resume, `present` is
  // both the read and the profile. The sentinel below is what makes the first two distinguishable at all.
  let resumeHeaderWord: "unread" | "present" | "none" = "none";
  // Hoisted out of the prepool block (21 Dec): the sentinel's verdict has to reach the header assignment below, and
  // carrying it on the answers object meant widening a type the scorer owns for a value the scorer never reads.
  let resumeUnread = false;
  /**
   * A third attempt at the resume profile, started only when the first two missed and collected after the pool.
   *
   * Owner report, 22 Dec 2026: a Pro session on /jobs?category=engineering drew every card as "NOT SCORED YET". Every
   * row's number is computed over answers that carry the reader's resume, and that resume arrives through one budgeted
   * read; when it misses twice the route used to answer 200 with a full page of rows and no numbers on any of them.
   * Starting the third attempt here and collecting it after the pool means the retry overlaps work the request was
   * doing anyway, so a healthy request never pays for it and a missed one usually recovers for free.
   */
  let lateResumeRead: Promise<unknown> | null = null;
  /** True when the pool answered with one arm's rows instead of waiting for both (22 Dec). Declared before respond so every
   * early return sees the default; set where the pool read settles. */
  /**
   * What order the rows in this answer are in, and why (owner, 22 Dec, via main).
   *
   * The feed had two orders and said so nowhere: page 1 is score-descending, a cursor page was recency order with scores
   * attached. The browser re-sorts with compareByRecommendedRanking, so the pixels looked right and the server contract was
   * wrong - any client that is not our own UI got unranked pages with no way to tell. Every answer through here now says
   * which of the two it is, in the body and in a header, so a consumer never has to guess.
   */
  let orderWord: "ranked" | "recency" = "ranked";
  /** Set when this answer's rows are ranked but the walk changes order at the page after it. */
  let orderNextWord: string | null = null;
  let orderReason: string | null = null;
  /** Set when this answer is past the ranked pool's depth: the walk crossed from rank order into the recency tail. */
  let orderDepth: string | null = null;
  let poolArmsPartial = false;
  const respond = (body: any, init?: ResponseInit) => {
    responseStatus = init?.status ?? 200;
    const response = NextResponse.json(body, init);
    response.headers.set("X-CM-Request-ID", timing.requestId);
    response.headers.set("x-cm-order", orderWord);
    // A pool built from one arm is a smaller pool, not a broken one. Said in the header and in the body, so a partial answer
    // can never be mistaken for a complete one - the same rule every degraded marker follows.
    if (poolArmsPartial) response.headers.set("x-cm-pool-arms", "one");
    response.headers.set("x-cm-resume", resumeHeaderWord);
    // This answer is per-reader: it carries their scores and, with the debug flag on, a
    // breakdown of their profile. It had no Cache-Control at all, so a shared cache was free to keep it.
    response.headers.set("Cache-Control", "private, no-store");
    // A guest answer and an unscored signed-in answer are the same pixels; this is the only witness that says which
    // one this was. Absent on nothing: every answer through here carries it.
    response.headers.set(VIEWER_HEADER, viewer);
    return response;
  };
  const log = baseLog.child({ requestId: timing.requestId });
  try {
    const isLegacy =
      process.env.NODE_ENV === "test" &&
      process.env.__CAREERMONKE_LEGACY_RATE_LIMIT === "true";

    // The limiter is STARTED here and awaited after the pool read, not here (23 Dec). It is a Supabase RPC, so it pays
    // the same hop as the query; awaited here it added its whole cost to the critical path - measured 04:38-04:39Z, five
    // guest shapes where the handler span (then called `serialized`) equalled db plus ratelimit exactly (745+798=1543).
    // Overlapped with the pool read it
    // hides behind the query, and a denial still returns 429: the wasted query is cheaper than making every allowed
    // reader pay the limiter serially.
    const limiterStartedAt = Date.now();
    const ipLimitPromise: Promise<Awaited<ReturnType<typeof checkSharedRateLimit>> | null> = isLegacy || loadTestBypass(req)
      ? Promise.resolve(null)
      : checkSharedRateLimit(
          `recommended:ip:${getClientIpFromRequest(req)}`,
          FEED_RATE_LIMIT.maxRequests,
          FEED_RATE_LIMIT.windowSeconds,
          () =>
            checkRateLimit(
              getClientIpFromRequest(req),
              searchRateLimitStore,
              FEED_RATE_LIMIT.maxRequests,
              FEED_RATE_LIMIT.windowSeconds * 1000
            )
        );
    // A promise nothing awaits on a path that returns before the pool must not surface as an unhandled rejection: the
    // handler awaits it on every path that reaches the pool, and this marks it handled on the ones that do not.
    ipLimitPromise.catch(() => {});

    /**
     * A refusal that reached the request before the pool did (23 Dec).
     *
     * The limiter promise is created above and awaited after the query, so its round trip hides behind the read. The
     * price of that overlap is this function: the early returns between here and the await - three 400s for a malformed
     * parameter and six 503s for a read this request could not make - used to answer their own status even when the
     * limiter had already refused the caller. A refused caller gets 429 whatever else went wrong with their request:
     * the refusal is the answer, and it is the one that carries Retry-After.
     *
     * It is awaited ONLY on those paths, so a healthy request still reaches the pool without waiting for the limiter and
     * the overlap is untouched. These answers report `ratelimit-denied;dur` rather than the full split, because the phase
     * marks are collected later in the handler than the earliest of these returns.
     */
    const rateLimitedInstead = async (fallback: () => NextResponse): Promise<NextResponse> => {
      const ipLimit = await ipLimitPromise.catch(() => null);
      if (ipLimit && !ipLimit.allowed) {
        return respond(
          { error: "Rate limit exceeded. Please try again shortly.", retryAfter: ipLimit.retryAfter },
          {
            status: 429,
            headers: {
              "Retry-After": String(ipLimit.retryAfter),
              // Measured from the limiter's own start, and named for what it is: the phase collector is initialised
              // further down than the earliest of these returns, so there is no full split to report here yet.
              "Server-Timing": `ratelimit-denied;dur=${Math.round(Date.now() - limiterStartedAt)}`,
            },
          },
        );
      }
      return fallback();
    };

    const { searchParams } = new URL(req.url);
    // A parameter this route cannot honour is a 400, not an unfiltered page (29 Dec 2026), the same rule search now
    // applies and the same error shape as the existing sourceType refusal.
    const unknownParam = unknownFilterParam(searchParams, RECOMMENDED_FILTER_PARAMS);
    if (unknownParam) {
      return NextResponse.json(
        { error: `Unknown filter parameter: ${unknownParam}`, code: "UNKNOWN_FILTER_PARAM" },
        { status: 400 },
      );
    }
    // A level the route cannot name is a 400 here, once, rather than a clause that quietly does not exist deeper in
    // the pool builder: buildExperienceLevelOrClause returns null for a value that names no level, so `level=mid`
    // used to answer the unfiltered feed under a filter bar that said "Mid".
    const unhonouredLevel = unhonouredLevelValue(searchParams.get("level"));
    if (unhonouredLevel) {
      return NextResponse.json(
        { error: `Unknown level: ${unhonouredLevel}`, code: "UNKNOWN_FILTER_VALUE" },
        { status: 400 },
      );
    }
    const rawPage = parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
    let cfEnv: Record<string, any> | undefined;
    // The Workers ExecutionContext, for the one thing it alone can do: hold the isolate open after the response has
    // gone out. A pool read that misses the deadline can still land, and the cache entry it would fill is the only
    // thing that stops the next load paying the same four seconds (see the late write below).
    let cfCtx: { waitUntil?: (p: Promise<unknown>) => void } | null = null;
    try {
      const ctx = getRequestContext();
      if (ctx?.env) {
        cfEnv = ctx.env as Record<string, any>;
      }
      cfCtx = ((ctx as any)?.ctx as { waitUntil?: (p: Promise<unknown>) => void }) ?? null;
    } catch {}

    // RECOMMENDED_FILTERED_DB_PAGING (default off): with explicit filters the feed is filtered, ordered and paged IN THE
    // DATABASE (newest first among the filters, real total, no relevance gate, no 1000-row pool). The scorer only labels
    // the returned page. Off, or with no explicit filter, the historical ranked pool is untouched.
    const dbPaging = feedDbPaging(
      getRuntimeEnv("RECOMMENDED_FILTERED_DB_PAGING", cfEnv) === "1",
      hasExplicitFilterParams(searchParams),
      searchParams.get("sort"),
    );
    const cursorSecret = feedCursorSecret(cfEnv);
    // The same bound as /api/jobs/search (MAX_OFFSET_PAGE): a page past it that an offset would serve is refused before
    // any read. That is a page with no cursor this request can use: text that is not a signed cursor holds no position,
    // and neither does a ranked cursor on the database-paged feed. A refused caller still gets its 429 first, as on
    // every other early 400 in this route.
    if (
      page > MAX_OFFSET_PAGE &&
      !(await readFeedTailCursor(searchParams.get("cursor"), cursorSecret)) &&
      !(!dbPaging && (await readRankedFeedCursor(searchParams.get("cursor"), cursorSecret)))
    ) {
      return rateLimitedInstead(() => respond(
        {
          error: `page is limited to ${MAX_OFFSET_PAGE}; continue with nextCursor instead of a page number`,
          code: "OFFSET_PAGE_OUT_OF_RANGE",
          reason: "offset-page-out-of-range",
          page: page,
          maxPage: MAX_OFFSET_PAGE,
          howToContinue: "request page 1 and follow nextCursor for deeper pages",
          jobs: [],
          totalCount: null,
          nextCursor: null,
        },
        { status: 400 }
      ));
    }

    // `limit` is the public name for the page size, as on /api/jobs/search. An explicit `pageSize` still wins.
    const rawPageSize = parseInt(searchParams.get("pageSize") || searchParams.get("limit") || "25", 10);
    const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(50, Math.floor(rawPageSize)) : 25;

    // Row 393: a token that is no band was dropped, and with none left the unfiltered feed came back as if it applied.
    // Here and not beside the clause: past the deadline the fallback answers instead, and it drops the token too.
    const [unknownBand] = splitYearsBands(searchParams.get(YEARS_BANDS_PARAM)).rejected;
    if (unknownBand && experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))) {
      return rateLimitedInstead(() => respond({ error: `Unknown years band: ${unknownBand}`, code: "UNKNOWN_YEARS_BAND" }, { status: 400 }));
    }

    // The network round trip per PostgREST call, as a stage mark. The database says it is idle while requests are slow
    // (12 of 120 connections, never more than 2 active under a ten-request burst), so the seconds are spent between
    // asking for a connection and getting one - in front of Postgres, where pg_stat_activity cannot see it. Comparing
    // `netN` with the server's own execution time separates the connection wait from the query.
    //
    // A CALLBACK, not a fetch: this route has a standing negative control asserting it does no network I/O of its own,
    // and that guard is what makes its failure modes knowable. The timed fetch is built in serviceHandler, where the
    // client is built, so the instrument lands in the same place without the route naming one. Guarded by marks.on, so
    // an anonymous read still gets one number.
    let netSeq = 0;
    // The same label the search route carries (28 Dec 2026): a bare `net3;dur=120` says a call happened and nothing
    // about what it read, which is how five unnamed calls survived a whole investigation on the sibling route.
    const onNet = (durationMs: number, label?: string) => {
      if (marks.on) marks.stage.push(`net${++netSeq};dur=${Math.round(durationMs)}${label ? `;desc="${label}"` : ""}`);
    };
    const hasServiceKey = Boolean(
      getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) ||
      getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv)
    );
    const targetTable = hasServiceKey ? "jobs" : "jobs_public";
    /**
     * The source every row-serving read goes through. With a job-function filter active it is the filter RPC, not the
     * table: applying the filter at one read site and not the others would give a filtered page 1 and an unfiltered
     * continuation, which is a worse lie than the unfiltered feed this replaces.
     */
    const feedSource = () =>
      jobFunctionRelation && !backupPick
        ? feedDb().rpc(JOB_FUNCTION_FILTER_RPC, jobFunctionRelation)
        : feedDb().from(targetTable);
    /**
     * Builds a backup read. A pill pick is read from the table by the sections that hold the pills, never from the pill
     * function: a backup that calls the read it stands in for is no backup (row 567).
     */
    let backupPick: typeof jobFunctionBackup = null;
    const asBackupRead = <T,>(build: () => T): T => {
      backupPick = jobFunctionBackup;
      try { return build(); } finally { backupPick = null; }
    };
    // A recorder stands in for the database while droppedByCheapRead() asks what a query says. Nothing awaits meanwhile.
    let recorder: any = null;
    const feedDb = (): any => recorder ?? supabaseAdmin;
    const readClauses = (build: () => unknown) => clausesOf((db) => {
      recorder = db;
      try { build(); } finally { recorder = null; }
    });
    /**
     * The section and category picks, applied as plain column predicates on whatever relation this read is using.
     *
     * Same rule as the search route (search/route.ts:1094-1096): `.in()` rather than an `or=` expression, because that
     * is the form the partial index serves. Called at every read site so a filtered page 1 cannot be followed by an
     * unfiltered continuation - the reason the filter went through one relation in the first place.
     */
    const applyJobFunctionDirect = (q: any) => {
      const pick = backupPick ?? jobFunctionDirect;
      if (!pick) return q;
      let out = q;
      if (pick.p_section?.length) out = out.in("job_function_section", pick.p_section);
      if (pick.p_category?.length) out = out.in("job_function_category", pick.p_category);
      return out;
    };
    // A location filter cannot run against the view (21 Dec): jobs_public.location is a CASE that returns nothing for
    // an unpaid viewer - 0 of 754,399 rows carry it - so the filter could only match nothing and the reader would get
    // an empty page that reads as "no jobs there" instead of a refusal. Only reachable without the service key, which
    // production carries: this is the misconfigured shape, and an honest 503 beats a silent empty list.
    if (locationFilterNeedsTheTable(targetTable, new URL(req.url).searchParams.get("location"))) {
      return rateLimitedInstead(() => respond(
        { error: "A location filter needs the jobs table, and this request did not reach it.", jobs: [], totalCount: null, degraded: LOCATION_VIEW_REFUSAL },
        { status: 503 }
      ));
    }
    const supabaseAdmin = getSupabaseAdminClient(cfEnv, true, { onNet });
    // The relaxation ladder (owner 13 Dec). Read once, here, so every branch below asks the same question: the cache
    // bypass, the tier block and the terminal continuation. src/lib/jobs/relaxationLadder.ts owns the order.
    const tierContinuationOn = ladderEnabled({ TIER_CONTINUATION_ENABLED: getRuntimeEnv("TIER_CONTINUATION_ENABLED", cfEnv) });
    // Owner decision 5 Dec: location and salary withheld from guests and Free (flag OFF = unchanged payloads).
    const lockOn = lockLocationSalaryEnabled(getRuntimeEnv(LOCK_LOCATION_SALARY_FLAG, cfEnv));

    // Check optional Pro entitlement and user preferences via Bearer token
    let isPro = false;
    let entitlementUnknown = false;
    let isSignedIn = false;
    // Owner, 16 Dec: every signed-in Free reader gets one open card, so this route no longer reads the demo-completion
    // marker that used to gate it. See openCardForFreeReader below.
    let signedInUserId: string | null = null;
    let dbAnswers: OnboardingAnswers = {};
    let displayAnswers: OnboardingAnswers | null = null;

    // Every Supabase and Redis client in this route is created with a url and a key and nothing else: no global
    // fetch, no AbortSignal, no db timeout. A read is therefore bounded only by the database's 30s statement
    // timeout, which is the shape of the 29.8s stall measured on 12 Dec. This settles a read within a budget and
    // hands back the caller's fallback when it misses - the same discipline the query stages already use, applied
    // to the reads that run outside them.
    // A distinct value for "the resume read did not arrive", because `settleWithin` answers a timeout and a rejection
    // with the same fallback a successful empty read returns - three cases, one spelling. Entitlement must fail closed,
    // and the preferences row needs its own sentinel for the reason below rather than sharing this one.
    const RESUME_UNREAD = { resumeUnread: true } as const;
    // The preferences read has the same three-cases-one-spelling problem, and here it decides something (26 Dec):
    // `!prefs` is how the prefs-less country bound knows the reader saved nothing, and a budgeted read that missed
    // answers the exact shape a reader with no row does. A reader WITH a row could therefore reach that branch on a
    // slow load and have the bound their own row states overwritten by one derived from their resume. An unknown is
    // not an absent, so this read gets its own sentinel and the derivation waits for a settled answer.
    const PREFS_UNREAD = { prefsUnread: true } as const;
    const settleWithin = async <T>(work: Promise<T> | PromiseLike<T>, ms: number, fallback: T): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Assimilated first: a Supabase builder is a thenable with only .then (no .catch), so calling .catch on the
      // argument directly would throw and reject the whole group - which is how a wrapped read used to fail closed
      // on every request that reached it.
      const settled = Promise.resolve(work);
      try {
        return await Promise.race([
          // A late rejection after the budget won must not surface as an unhandled rejection.
          settled.catch(() => fallback),
          new Promise<T>((resolve) => {
            timer = setTimeout(() => resolve(fallback), ms);
          }),
        ]);
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    // Long enough for a warm read, short enough that a stalled one cannot hold the feed. Decoration reads (display
    // answers, preferences, resume profile) simply arrive empty; entitlement fails closed.
    const PREPOOL_READ_BUDGET_MS = prepoolReadBudgetMs(cfEnv);
    // The retry block's ceilings (20 Dec). The retries below exist because a missed budget is common, and a reader
    // without preferences gets a worse feed - so they stay. What they may not do is run unbounded: they are four
    // sequential reads in front of the pool query, on the signed-in path only, and that is the shape that turns a
    // 750ms guest read into a 6.8s signed-in one. Each retry gets RETRY_READ_BUDGET_MS, the block as a whole gets
    // RETRY_BLOCK_BUDGET_MS, and a miss proceeds with what it has - the same discipline the group above already uses.
    // Both are env-overridable for a measurement, with floors so a misconfigured value cannot make every retry miss.
    const RETRY_READ_BUDGET_MS = Math.max(150, parseInt(getRuntimeEnv("RECOMMENDED_RETRY_BUDGET_MS", cfEnv) || "600", 10) || 600);
    const RETRY_BLOCK_BUDGET_MS = Math.max(300, parseInt(getRuntimeEnv("RECOMMENDED_RETRY_BLOCK_BUDGET_MS", cfEnv) || "1200", 10) || 1200);
    // The Pro hydration read runs after the query budget has been spent, so it needs its own deadline rather than
    // the tier one. It is the only unbudgeted await in this route whose failure becomes a 503.
    const HYDRATE_BUDGET_MS = Math.max(200, parseInt(getRuntimeEnv("RECOMMENDED_HYDRATE_BUDGET_MS", cfEnv) || "2000", 10) || 2000);
    // The company mark gets its own, smaller budget. One indexed select over the page's ids is cheap; it must never be
    // the thing that makes a page late, and it must never be able to take the page down when it misses.
    const LOGO_BUDGET_MS = Math.max(150, parseInt(getRuntimeEnv("RECOMMENDED_LOGO_BUDGET_MS", cfEnv) || "400", 10) || 400);
    // The mark read names its columns once, and it is NOT the open-row hydrate select: that one carries the apply
    // destination and is pinned by its own guard, which is why this literal is kept out of the route source.
    const LOGO_MARK_COLS = "id, companies(logo_url)";
    // How long the late resume read may hold the page while it is collected (22 Dec). Short on purpose: the read has
    // already had the prepool budget, its retry, and the pool's own time by the moment it is collected, so this is a
    // grace period, not a third wait. A page that cannot be scored must still arrive as a page, and the retry block's
    // own ceilings are what keep a slow database from becoming a slow request.
    const LATE_RESUME_COLLECT_MS = Math.max(150, parseInt(getRuntimeEnv("RECOMMENDED_LATE_RESUME_MS", cfEnv) || "400", 10) || 400);
    // One primary-key read for the one open card's company mark. Small enough that a slow database is simply not
    // waited on: the card keeps its letter tile rather than the page arriving late.
    const OPEN_ROW_LOGO_BUDGET_MS = Math.max(100, parseInt(getRuntimeEnv("RECOMMENDED_OPEN_ROW_LOGO_BUDGET_MS", cfEnv) || "400", 10) || 400);

    // Handler entry, before the pre-pool group. Those four reads run before `strictStart` and were therefore
    // invisible in Server-Timing: the header reported ~1.7s while the client waited ~3.4s. Measured, not inferred.
    // Owner, 16 Dec: the pre-pool stage published one span for four things - the token verification and the three
    // per-reader reads it gates. It is the largest fixed cost in a signed-in load (427-548ms on every sample, hit or
    // miss, about 40% of a 1.2s first card) and one span could not say which part of it to attack. Each part is
    // recorded here as it settles and published next to `prepool` below. Durations only, and only for a reader whose
    // identity was resolved: nothing about the reader travels through the header.
    let prepoolAuthMs: number | null = null;
    let prepoolReadsMs: number | null = null;
    let prepoolEntitlementMs: number | null = null;
    let prepoolPrefsMs: number | null = null;
    let prepoolResumeMs: number | null = null;
    // One mark per resume door. `prepoolresume` times the whole function, which reads the same whether the two doors run
    // in sequence or together, so it cannot say which door the reader waited on (owner, 16 Dec). These two can.
    let prepoolDoorAMs: number | null = null;
    let prepoolDoorBMs: number | null = null;
    const handlerStart = Date.now();
    // Filled into the caller's array, so the wrapper's expiry path can see what this request collected before the
    // deadline fired. Nothing else about these arrays changes.
    //
    // Declared HERE, not next to the pool deadlines where it used to live (20 Dec): the signed-in block below pushes a
    // mark, and a `const` declared further down the same function is in its temporal dead zone at that point. A push
    // there threw a ReferenceError that the block's own catch swallowed, so the request answered 200 with a silently
    // degraded page and the mark never appeared - the failure mode this declaration position removes.
    const serverTiming: string[] = marks.server;
    // Marks that name a REASON rather than a phase duration. These are published for every reader, because a guest
    // already receives the same facts in `x-cm-degraded` and `x-cm-degraded-source`; only the phase timings are for a
    // confirmed reader. Aliased here so the code that pushes them does not have to thread the whole collector.
    const timingReasons: string[] = (marks.reasons ||= []);
    // The per-phase Server-Timing marks (strict, windowed, cheapprobe, poolcache) name how this route is built, which
    // is internal. A resolved reader keeps the full split - the perf lane measures through it, walking as the QA
    // account - and anyone else gets one coarse total. Owner, 16 Dec.
    let timingReader = false;
    // The saved eligibility preference, read with the other prefs. Undefined means "never chose", which is on.
    let eligibilityFilterPref: boolean | undefined;
    // The marks decision belongs HERE, before auth and the prepool group, not after the pool work where it used to be.
    // A signed-in request can spend its whole deadline in auth and the prepool reads; a decision taken at the end of
    // the handler is a decision the expiry response never sees, so the deadline answer - the one this instrument was
    // built for - came back with no marks at all. Reading the header up front lets the marks collected before the
    // deadline be the marks the deadline answer carries.
    //
    // The marks used to sit behind RECOMMENDED_STAGE_MARKS as well as this header. That flag's off-branch protected
    // nothing a reader could see - the header was the real gate and a confirmed identity is the other half - so it was
    // graduated into the code on 25 Dec and its ship-on slot freed. The header and the identity are the whole gate.
    //
    // `marks.on` still turns on only when the identity is CONFIRMED, below. An unconfirmed or still-in-flight auth is
    // a guest for this purpose: publishing on "presented a token" would be the hole with extra steps.
    marks.requested = (req.headers.get("x-cm-timing") || "").trim().toLowerCase() === "full";
    // The colo that served this request (27 Dec 2026). A hop cost with no colo next to it is not a number anyone can
    // act on: a probe from Portland measured 200-670ms per PostgREST hop where a reader in India sees hops an order of
    // magnitude shorter, and the marks alone could not tell the two apart - a night's analysis was nearly designed
    // around the probe's own distance. One field, so the next measurement says where it was taken from.
    const servedColo = String((req as any)?.cf?.colo || "").trim();
    const marksRequested = marks.requested;
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    const bearerToken = authHeader && authHeader.startsWith("Bearer ") ? authHeader.replace("Bearer ", "").trim() : "";
    // The reader is the bearer's user OR the user of the session cookie the browser is holding (owner report, 22 Dec
    // 2026). This route knew only the bearer, so a browser request that carried the cookie alone was answered as a
    // guest: isPro false, "Verified Employer", an empty salary, and - because a guest has no resume - no score on any
    // card, all while the page in that same session was signed in as a comped Pro reader. It is the finding
    // /api/jobs/search was fixed for on 20 Dec, fixed there and not here; both now read the session through
    // src/lib/auth/cookieSession.ts so the two cannot disagree. Reading the cookie only makes this route see the person
    // the page already sees; it does not widen who may see what, and a cookie that reads no session stays a guest.
    // The token the request carries, from whichever credential: the bearer when there is one, otherwise the session
    // cookie (unchunked or chunked, base64- or URI-encoded - see src/lib/auth/cookieSession.ts). One identity, one
    // verification call below.
    const readerToken = bearerToken || readSessionCookieToken(req);
    // Set when nobody could say who this token belongs to. That is not a guest: it is a reader we could not place, and a
    // guest's answer carries "isPro: false", which the page reads as a Free plan.
    // Without the service key this route can place nobody, so every signed-in reader is one of those. It used to answer
    // them 200 as guests, with not one line in the log (30 Dec 2026).
    let identityUnread = !hasServiceKey && Boolean(readerToken);
    if (identityUnread && !emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "API /jobs/recommended", cfEnv)) log.error("SUPABASE_SERVICE_ROLE_KEY is missing: /api/jobs/recommended cannot identify a signed-in reader");
    // The one answer for a reader whose plan is not known. Unknown is not Free, whichever read was the one that failed.
    const planUnreadable = () => rateLimitedInstead(() => respond(
      {
        error: "We could not confirm your plan just now. Please try again.",
        jobs: [],
        totalCount: null,
        degraded: "entitlement-unknown",
        entitlementUnknown: true,
      },
      {
        status: 503,
        headers: {
          "x-cm-degraded": "entitlement-unknown",
          "x-cm-relaxed": "none",
          "Retry-After": "2",
        },
      }
    ));
    if (hasServiceKey && readerToken) {
      // Which part of this block was running when something threw. A missed budget and a thrown exception are
      // different events: the reads above already answer a miss with their fallback, so anything that reaches the
      // catch is a bug, and the log line has to say where it happened (20 Dec).
      let signedInStage = "auth";
      try {
        const authStart = Date.now();
        // A cookie-identified request resolves the same user the bearer would, through the same call: only the place
        // the token came from differs.
        const identity = await readReaderIdentity(supabaseAdmin, readerToken);
        const user = identity.user;
        identityUnread = identity.unread;
        prepoolAuthMs = Date.now() - authStart;
        if (user) {
          timingReader = true;
          // GET owns the post-handler marks and the deadline fallback is a different function, so the verdict travels
          // on the object all three already share.
          resolved.timingReader = true;
        }
        if (user) {
          isSignedIn = true;
          // The identity is confirmed, so the marks the request asked for may be collected from here on. Everything
          // after this point - prepool, the rungs, the pool shape - lands in the arrays the expiry path snapshots.
          marks.on = marksRequested;
          signedInUserId = user.id;
          // The deadline answer needs the reader's identity to find the answers it cached (owner, 15 Dec).
          resolved.userId = user.id;
          // The list builder builds for readers whose last read is inside three days, and this is its only writer.
          // Detached on purpose: a dropped write costs one reader one build and the next read writes it again, so it
          // must never hold the response or fail it.
          void markProfileSeen(supabaseAdmin, user.id);
          // Independent per-user reads run together (owner report 6 Dec: personalized feed TTFB
          // 16.9s vs 0.65-1.09s plain). Entitlement, the display-score profile, the onboarding
          // preferences and the flag-gated resume profile used to be 3-5 sequential round trips
          // before the pool query could even start.
          // None of the clients in this route carries a client-side timeout, so every read here is bounded only
          // by the database's 30s statement timeout - and this group runs before the query budget is even set,
          // which is why a signed-in load can spend seconds here with nothing else in flight. Each read gets the
          // same deadline; a read that misses it falls back to its decoration-free value and the feed proceeds.
          // The preferences row and the resume profile are read ONCE here, and the display answers are built from
          // those two reads instead of being read again inside the builder. The builder used to fetch this same row
          // (plus preferred_skills in a second read, plus the resume profile) inside its own promise, so a signed-in
          // request paid up to four sequential queries inside this 1500ms budget - measured live 14 Dec: prepool
          // 1619-1806ms, i.e. the budget expiring on every request before the pool could start. Same answers, one
          // source: nothing about what they mean changes, only where they come from.
          signedInStage = "prepool";
          const readsStart = Date.now();
          // Each read's own settle time, measured from the group's start. The three run together, so the group's wall
          // time is the slowest of them - this says which one that is. Recorded in memory, published as durations.
          const settleMarks: { ent?: number; prefs?: number; resume?: number } = {};
          const marked = <T>(work: Promise<T> | PromiseLike<T>, key: "ent" | "prefs" | "resume"): Promise<T> =>
            Promise.resolve(work).then(
              (value) => { settleMarks[key] = Date.now() - readsStart; return value; },
              (error) => { settleMarks[key] = Date.now() - readsStart; throw error; }
            );
          // Set when the resume read did not arrive; it is the only difference the answer reports about that read.
          // The four reads below are cached together or not at all (23 Dec): they run in parallel, so the group's wall
          // time is the slowest of them, and caching two of the three would save nothing at all - the uncached one
          // still sets the wall. Both entries are read here, before the group, and written back below only when the
          // read that produced them was a real answer.
          const prepoolRedis = getRedis({ url: getRuntimeEnv("UPSTASH_REDIS_REST_URL", cfEnv), token: getRuntimeEnv("UPSTASH_REDIS_REST_TOKEN", cfEnv) });
          // Which adapter the factory actually handed back, before anything is read or written. `noop` means no Redis is
          // configured for this deployment: every read is a miss and every write is discarded, silently and by design,
          // so a cache that looks inert in the timings and one that is broken look identical from outside. This mark is
          // the difference, and it is one line rather than an inference from a latency that did not move.
          let prepoolStore = "noop";
          try {
            prepoolStore = prepoolRedis.isEnabled() ? "upstash" : "noop";
          } catch {
            prepoolStore = "noop";
          }
          serverTiming.push(`prepoolstore;desc="${prepoolStore}"`);
          const prepoolCacheStart = Date.now();
          const [cachedEntitlement, cachedProfile] = await Promise.all([
            settleWithin(readFeedPrepool<any>("entitlement", user.id, prepoolRedis), PREPOOL_READ_BUDGET_MS, null),
            settleWithin(readFeedPrepool<any>("profile", user.id, prepoolRedis), PREPOOL_READ_BUDGET_MS, null),
          ]);
          // `hit` only when BOTH entries came back: the group is four parallel reads whose wall time is the slowest of
          // them, so a half-hit still pays a database round trip and reporting it as a hit would hide that. A cache
          // nobody can see the state of cannot be tuned, and a hit that does not collapse the group is the one failure
          // this mark exists to make visible.
          serverTiming.push(`prepoolcache;dur=${Date.now() - prepoolCacheStart};desc="${cachedEntitlement !== null && cachedProfile !== null ? "hit" : "miss"}"`);
          let [entitlement, prefsResult, resumeProfile] = await Promise.all([
            // One answer, not two: /api/jobs/pro waits for this same read with no budget, so a budgeted Free fallback
            // here made the two routes disagree about one user in the same second (owner, 12 Dec - a Free feed with a
            // Pro score painted over it). A miss is retried unbudgeted; null means unknown, handled below.
            marked(cachedEntitlement !== null
              ? Promise.resolve(cachedEntitlement)
              : resolveFeedEntitlement(() => getServerEntitlementOrNull(user.id), { budgetMs: PREPOOL_READ_BUDGET_MS }), "ent"),
            marked(cachedProfile && "prefs" in cachedProfile
              ? Promise.resolve({ data: cachedProfile.prefs ?? null, error: null } as { data: any; error: any })
              : settleWithin(
              supabaseAdmin
                .from("user_preferences")
                // preferred_skills rides along: the builder reads it off this row instead of issuing its own read.
                .select("roles, experience_level, remote_preference, locations, employment_types, categories, min_salary, salary_currency, eligibility_filter, preferred_skills")
                .eq("user_id", user.id)
                .maybeSingle(),
              PREPOOL_READ_BUDGET_MS,
              PREFS_UNREAD as any
            ), "prefs"),
            isOnboardingStep2EnabledServer(cfEnv)
              ? marked(cachedProfile && "resumeProfile" in cachedProfile
                ? Promise.resolve(cachedProfile.resumeProfile ?? null)
                : settleWithin(
                  loadResumeProfileForRanking(supabaseAdmin, user.id, (door, ms) => {
                    if (door === "onboarding") prepoolDoorAMs = ms; else prepoolDoorBMs = ms;
                  }),
                  PREPOOL_READ_BUDGET_MS,
                  RESUME_UNREAD as any
                ), "resume")
              : Promise.resolve(null),
          ]);
          resumeUnread = resumeProfile === (RESUME_UNREAD as any);
          if (resumeUnread) resumeProfile = null;
          // Same unwrap for preferences. Only a real answer - a row, or an empty read that came back - may be read as
          // "this reader saved nothing"; the sentinel means we did not hear back, and that stays unknown below.
          let prefsSettled = prefsResult !== (PREFS_UNREAD as any);
          if (!prefsSettled) prefsResult = { data: null, error: null };
          prepoolReadsMs = Date.now() - readsStart;
          prepoolEntitlementMs = settleMarks.ent ?? null;
          prepoolPrefsMs = settleMarks.prefs ?? null;
          prepoolResumeMs = settleMarks.resume ?? null;
          // Write back only real answers. `null` from resolveFeedEntitlement means the read failed, not that the reader
          // is Free, and a budgeted read that missed returns the same shape as "no row" - caching either would turn a
          // one-off failure into five minutes of the wrong answer.
          // Awaited, not fired and forgotten. On the Workers runtime an unawaited promise can be terminated when the
          // response ends, so the first version of this stored nothing on any request that did store it - the cache
          // read as a permanent miss with no error anywhere. The write only runs on a miss, so the round trip it adds
          // is paid by a request that was already going to the database.
          if (cachedEntitlement === null && entitlement !== null) {
            await writeFeedPrepool("entitlement", user.id, entitlement, prepoolRedis).catch(() => false);
          }
          const prefsSettledInTime = prepoolPrefsMs !== null && prepoolPrefsMs < PREPOOL_READ_BUDGET_MS;
          if (cachedProfile === null && prefsSettledInTime && !resumeUnread) {
            await writeFeedPrepool("profile", user.id, { prefs: prefsResult?.data ?? null, resumeProfile }, prepoolRedis).catch(() => false);
          }
          // Owner, 15 Dec: the pool's budget is not the reader's answers' budget. A budgeted read that missed is
          // retried unbudgeted, exactly as the entitlement read above already is, because scoring a row needs nothing
          // from the pool: a slow pool must cost latency, not the reader's scores. Measured live on a degraded load:
          // the response came back personalized:false with 0 of 10 rows scored, while four other loads in the same
          // minute had personalized:true and 10 of 10 scored at the same value - the only difference was this read
          // missing its budget, and nothing retried it. A reader who is already waiting on a slow pool must not also
          // lose the answers that give their cards a number.
          // The block's clock starts here, not at the request's start: the group above has already spent its own
          // budget, and this is what the retries and the answers read may spend on top of it.
          signedInStage = "answers";
          const retryBlockStart = Date.now();
          const retryBlockDeadline = retryBlockStart + RETRY_BLOCK_BUDGET_MS;
          const retryRoom = () => Math.max(0, Math.min(RETRY_READ_BUDGET_MS, retryBlockDeadline - Date.now()));
          if (!prefsResult.data) {
            const retriedPrefs = await settleWithin<{ data: any; error: any } | typeof PREFS_UNREAD>(
              supabaseAdmin
                .from("user_preferences")
                .select("roles, experience_level, remote_preference, locations, employment_types, categories, min_salary, salary_currency, eligibility_filter, preferred_skills")
                .eq("user_id", user.id)
                .maybeSingle(),
              retryRoom(),
              PREFS_UNREAD
            );
            // A retry that answered settles the question either way, row or no row; one that missed its budget
            // leaves it exactly as open as the group read did. `in` rather than `!==`: the sentinel is an object, so
            // identity narrowing is not something the type system does for a union of two object shapes.
            if (!("prefsUnread" in retriedPrefs)) {
              prefsSettled = true;
              if (retriedPrefs.data) prefsResult = retriedPrefs;
            }
          }
          // An unread preferences row is not a reader with no preferences, and until now nothing said which one this
          // request got (30 Dec 2026). The fail-open below is deliberate - an unknown does not derive a bound - but the
          // consequence is silent: the reader's saved locations and country are simply not applied, and the only trace
          // was a Server-Timing mark nobody reads. An error nobody can see is the defect, so it is logged with the
          // numbers that say how late it was.
          if (!prefsSettled) {
            log.warn("Preferences read did not answer; saved locations and country are not applied to this pool", {
              prepoolPrefsMs,
              retryBlockMs: Date.now() - retryBlockStart,
              budgetMs: PREPOOL_READ_BUDGET_MS,
              retryBudgetMs: RETRY_READ_BUDGET_MS,
            });
          }
          // The sentinel is why this condition is written the long way: a missed budget must still be retried, and
          // `!resumeProfile` alone would be false for a sentinel that had not been unwrapped yet.
          if ((resumeUnread || !resumeProfile) && isOnboardingStep2EnabledServer(cfEnv)) {
            resumeProfile = await settleWithin(
              loadResumeProfileForRanking(supabaseAdmin, user.id),
              retryRoom(),
              null
            );
            // The retry is the second chance: a profile that arrived clears the verdict, and one that did not leaves it
            // standing, because a null from here is again "did not arrive" as far as this request can tell.
            if (resumeProfile) resumeUnread = false;
          }
          // Still missing after the retry, and the number on every card depends on it: start the third attempt now and
          // collect it after the pool (see the late-collect block below). Never started on the healthy path, so a
          // request whose reads answered pays nothing for it.
          if (resumeUnread && isOnboardingStep2EnabledServer(cfEnv)) {
            lateResumeRead = Promise.resolve(loadResumeProfileForRanking(supabaseAdmin, user.id)).catch(() => null);
          }
          // No reads left in here: the row and the resume profile are in hand. A missing row is "no answers", which
          // is what the builder answered before when its own read failed.
          // Named, because it sits between the group and the pool and nothing measured it (21 Dec). `prepool 838` on
          // build 69609d368ef3 was made of prepoolauth 220 plus a per-user group whose slowest member was resume 611 -
          // and this call, which runs AFTER the group and BEFORE the pool, had no mark at all. If it reads anything,
          // that read is on the critical path of every signed-in feed load and no phase accounted for it.
          const displayAnswersStart = Date.now();
          const loadedDisplayAnswers = prefsResult.data
            ? await settleWithin(
                loadDisplayScoreAnswers(supabaseAdmin, user.id, cfEnv, { row: prefsResult.data, resumeProfile }),
                retryRoom(),
                null
              )
            : null;
          serverTiming.push(`prepooldisplay;dur=${Date.now() - displayAnswersStart}`);

          // Unknown is not Free. When both reads failed the page keeps its own entitlement answer (the client already
          // resolved one) and the rows stay unscored, rather than being reported as a Free verdict.
          entitlementUnknown = entitlement === null;
          isPro = entitlement ? Boolean(entitlement.isPro) : false;
          resolved.isPro = entitlement ? Boolean(entitlement.isPro) : null;
          // Decided 16 Dec (same defect family as "a failure renders as emptiness"): a signed-in reader whose plan
          // cannot be read is not served the masked set. The masked branch below invents content for that reader -
          // every row reads the placeholder company and, with no answers behind the page, one identical score - which
          // is fabricated content presented as their feed, and nothing about it looks broken. A retryable answer is
          // the honest one, and the client already retries a 503 once before it shows its Retry card. Guests are
          // untouched: they have no plan to read, and the masked set is what a guest is supposed to see.
          if (entitlementUnknown) {
            return planUnreadable();
          }
          displayAnswers = loadedDisplayAnswers;
          // Owner, 15 Dec: the deadline path must be able to score a page without paying for a read, so the answers this
          // request resolved are published to it two ways - in memory for a deadline that fires later in THIS request,
          // and in a one-minute cache for the next request, whose own reads may be the thing that ran out of time. A
          // reader's answers change when they edit their profile, not between two page loads.
          resolved.answers = loadedDisplayAnswers;
          if (loadedDisplayAnswers) {
            // The answers cache is the ONE write a handler that lost the deadline race must still make (20 Dec). Every
            // other cache on this route is gated on `!abandoned` because a late handler must not write a page a healthy
            // reader will be served from - but this entry is not a page. It is the reader's own scoring input, nobody
            // else is ever served it, and it is the only source the deadline fallback can score from: where the
            // fallback runs, this handler's answers were cut off, so a write gated on `!abandoned` is exactly the case
            // that never warms it. Measured live: 0 of 25 rows scored on a cold degraded read while the same reader
            // scored 25 of 25 on a read whose entry was warm.
            // `retryRoom()` is spent by the time a late handler arrives here, so a late write gets its own ceiling.
            const writeBudgetMs = abandoned.value ? ANSWERS_LATE_WRITE_MS : retryRoom();
            // 27 Dec 2026: awaited, this write was ~500ms of every signed-in feed load. Measured warm on the live feed:
            // prepool 974 = auth 232 + the cached reads 236 + this block 506, with `prepooldisplay` at 0, so the write
            // was the only I/O left in that block and the whole of its cost. This request never reads it back - it
            // exists so the NEXT request's deadline fallback can score without a read - so it is started here, given a
            // short head so a fast write still reports its true cost, and the rest runs detached.
            const answersWriteStart = Date.now();
            let answersWriteDesc = "pending";
            const answersWrite = writeEdgePayload(
              edgeCacheKey(req.url, `feedanswers:v1:${user.id}`), loadedDisplayAnswers, ANSWERS_CACHE_TTL_SECONDS,
            ).then((ok) => {
              // The write returns false instead of throwing, so a dropped write has no other witness. A silently
              // dropped write is a deadline fallback that quietly stops scoring - the failure shape this route has
              // already been burned by twice - so it is logged with how long it took to fail.
              // `false` also means "no edge cache in this runtime" (tests, Node), which is not a dropped write and must
              // not be logged as one - only a cache that was there and refused the put is a failure worth a warning. The
              // check is inline rather than a new export so nothing that already mocks this module has to change.
              const edgeCachePresent = Boolean((globalThis as { caches?: { default?: { put?: unknown } } }).caches?.default?.put);
              if (!ok && edgeCachePresent) log.warn("[feed-answers] answers write did not land; the deadline fallback will re-read for this reader", { ms: Date.now() - answersWriteStart });
              return ok;
            }).catch((error) => {
              log.warn("[feed-answers] answers write threw; the deadline fallback will re-read for this reader", { ms: Date.now() - answersWriteStart, error: (error as any)?.message || String(error) });
              return false;
            });
            const trackedWrite = answersWrite.then((ok) => { answersWriteDesc = ok ? "ok" : "failed"; });
            await Promise.race([
              trackedWrite,
              new Promise<void>((resolve) => { setTimeout(resolve, Math.max(0, Math.min(ANSWERS_WRITE_HEAD_MS, writeBudgetMs))); }),
            ]);
            serverTiming.push(`answerswrite;dur=${Date.now() - answersWriteStart};desc="${answersWriteDesc}"`);
          }
          // What the answers cost: from the block's start to the last read that builds them. `prepoolreads` covers the
          // group above; nothing covered the retries and the display answers, which is the span the 20 Dec budget work
          // is about. It starts at `retryBlockStart`, the same instant the block's own ceiling is measured from.
          serverTiming.push(`answers;dur=${Date.now() - retryBlockStart}`);
          const prefs = prefsResult.data;
          // Owner, 13 Dec: the eligibility filter is the reader's to turn off, and /api/jobs/search already honours
          // that preference (eligibility_filter, plus the eligibility=on|off param). The recommended feed used to
          // apply the rule unconditionally, so a reader who had turned it off in search still had it applied here.
          eligibilityFilterPref = (prefs as any)?.eligibility_filter;
          if (prefs) {
            dbAnswers = {
              roles: Array.isArray(prefs.roles) ? prefs.roles : [],
              experienceLevel: prefs.experience_level || null,
              remotePreference: prefs.remote_preference || null,
              locations: Array.isArray(prefs.locations) ? prefs.locations : [],
              employmentTypes: Array.isArray(prefs.employment_types) ? prefs.employment_types : [],
              categories: Array.isArray(prefs.categories) ? prefs.categories : [],
              minSalary: prefs.min_salary != null ? Number(prefs.min_salary) : null,
              salaryCurrency: prefs.salary_currency || null,
              country: (prefs as any).country || (Array.isArray(prefs.locations) && prefs.locations.length > 0 ? normalizeUserCountries(prefs.locations).names[0] : null) || null,
              countryCode: (prefs as any).country_code || (Array.isArray(prefs.locations) && prefs.locations.length > 0 ? normalizeUserCountries(prefs.locations).codes[0] : null) || null,
            };
          }

          // A reader with a resume and NO user_preferences row (owner's account, 26 Dec 2026) reached the pool with no
          // country bound at all, so the read was the newest RECOMMENDED_POOL_SIZE rows corpus-wide and almost none of
          // the rows that match them could be inside that window: three cards, every one floored at 35. The profile's
          // own location is a bound the reader DID state, so derive it from there - and derive only that. Roles and
          // categories stay unconstrained when there is no prefs row, because a wrong bound is worse than a wide one,
          // and nothing the reader never expressed is invented.
          //
          // `prefsSettled` is the whole safety of it (26 Dec). The first version keyed on `!prefs`, and that was true of
          // the code and false of the clock: the preferences read is budgeted, and a read that missed its budget answers
          // the same null a reader with no row does - so a reader WITH preferences could reach this branch on a slow
          // load and have the bound their own row stated overwritten by one derived from their resume. The branch now
          // needs a settled answer, which is the same fail-open rule the onboarding evaluator already uses: an unknown
          // does not block, and here it does not derive.
          if (!prefs && prefsSettled) {
            const profileLocation = (resumeProfile as any)?.location;
            if (typeof profileLocation === "string" && profileLocation.trim()) {
              const derived = normalizeUserCountries([profileLocation]);
              if (derived.codes.length > 0) {
                dbAnswers.country = derived.names[0] ?? null;
                dbAnswers.countryCode = derived.codes[0];
                serverTiming.push(`profilebound;desc="${derived.codes[0]}"`);
              }
            }
          }

          // Parsed onboarding resume / LinkedIn PDF: soft ranking boost, behind the Step 2 flag.
          // Read server-side for this user only (loaded above with the other per-user reads);
          // null on any error, so ranking never breaks.
          if (isOnboardingStep2EnabledServer(cfEnv)) {
            dbAnswers.resumeProfile = resumeProfile;
          }
          // Preferred skills: ranking only. ONE read per request (the display answers above), reused for ordering so a
          // transient second-read failure cannot split rank from display. Free: skills are a paid scoring input, so
          // no boost (and nothing derived from hidden skills reorders the feed).
          dbAnswers.preferredSkills = isPro ? (displayAnswers?.preferredSkills ?? []) : [];
        }
      } catch (signedInErr) {
        // This catch used to say "Auth check failed" whatever had failed, and log the error as `{ error: err }` -
        // which the logger's context walk serialises to `{}` for an Error, because `message` and `stack` are not
        // enumerable (row 245). A thrown bug therefore produced a 200, a differently ordered page, and a log line
        // naming a stage that had not failed. Name the stage that was running and the error's own fields, so the next
        // silent degradation leaves a trace that can be read.
        const thrown = signedInErr instanceof Error
          ? {
              name: signedInErr.name,
              message: signedInErr.message,
              stack: (signedInErr.stack || "").split("\n").slice(1).map((line) => line.trim()).filter(Boolean).slice(0, 3).join(" | "),
            }
          : { name: typeof signedInErr, message: String(signedInErr) };
        log.warn("Signed-in block threw in /api/jobs/recommended", { stage: signedInStage, error: thrown });
        // The throw may have cost the plan along with whatever threw. The page can do without preferences or a resume;
        // it cannot do without knowing who paid, so the plan is asked for once more on its own.
        if (signedInUserId && resolved.isPro === null) {
          const entitlement = await resolveFeedEntitlement(() => getServerEntitlementOrNull(signedInUserId!), { budgetMs: PREPOOL_READ_BUDGET_MS }).catch(() => null);
          if (entitlement) {
            isPro = Boolean(entitlement.isPro);
            resolved.isPro = isPro;
          }
        }
      }
    }
    if (identityUnread || (isSignedIn && resolved.isPro === null)) return planUnreadable();
    // Decided here, once: a guest is a guest, a signed-in reader is free or pro when the plan read answered, and
    // "unknown" when a bearer arrived and the plan could not be read. Every answer below - degraded, empty, healthy -
    // is stamped from this one value.
    viewer = isSignedIn ? viewerTierOf({ signedIn: true, isPro: resolved.isPro }) : "guest";

    // Owner, 13 Dec 15:04: "login jaroori he" is enforced on the /jobs page (middleware PROTECTED_ROUTES). This route
    // keeps its guest-capable preview branch, so the paid-gating matrix and the privacy identity matrix keep the
    // coverage they were written for; a 401 here would make every guest branch below unreachable.

    // Allow query params to supply or override onboarding answers (useful for guest preview and tests)
    const queryRoles = searchParams.get("roles") || searchParams.get("role") || "";
    // A multi-level Level filter (e.g. "entry,senior") is a feed filter only; it never replaces the
    // single stored experienceLevel used for scoring. A legacy single-level value keeps its old role.
    const levelForScoring = parseExperienceLevels(searchParams.get("level")).length === 1 ? searchParams.get("level") : "";
    const queryExperience = searchParams.get("experienceLevel") || searchParams.get("experience") || levelForScoring || "";
    const queryRemote = searchParams.get("remotePreference") || searchParams.get("workModel") || "";
    // The query applies the reader's own pick. The ranker drops every remote row for a saved "onsite", so a pick of
    // Remote was answered with on-site jobs: a saved "onsite" gives way to any other pick, a clear included.
    const pickedWorkModel = (searchParams.get("remoteOnly") === "true" ? "remote" : searchParams.get("workModel") || "").trim().toLowerCase();
    const savedRemote = queryRemote.trim() || dbAnswers.remotePreference || null;
    const queryLocations = searchParams.get("locations") || searchParams.get("location") || "";
    const queryEmployment = searchParams.get("employmentTypes") || searchParams.get("jobType") || "";
    const queryMinSalary = searchParams.get("minSalary") || searchParams.get("salaryMin") || searchParams.get("salary_min") || "";
    const querySalaryCurrency = searchParams.get("salaryCurrency") || searchParams.get("salary_currency") || "";
    // The floor's currency, resolved once for the whole request. The page reaches this route as `salaryMinCurrency`
    // (the builder in service.ts puts that name on the wire), older callers and the search route as `salaryCurrency`,
    // and a reader who never touched the control falls back to their saved preference. Order is deliberate: an
    // explicit request param beats a saved preference, and the alias IS an explicit param, so it goes before the
    // saved value. Two sites below used to resolve this differently - the hard filter ignored the alias and the
    // below-floor marking read nothing but the alias - so one request could apply two different floors.
    // What the request said, then what the profile saved, then the profile's COUNTRY, then USD - the order
    // resolveFloorCurrency already uses on the search route. The country step is the one that matters here: the page
    // sends salaryMinCurrency only when the profile has a currency, so a profile with a floor and no currency sends
    // neither name, and reading that floor as dollars is the #1477 failure arriving through its own door (an INR
    // reader's 20,00,000 becoming a two-million-dollar floor). One resolver on both routes, not two that agree
    // sometimes.
    const floorCurrencyOf = (): string | null =>
      resolveFloorCurrency({
        requested: querySalaryCurrency || searchParams.get("salaryMinCurrency"),
        saved: dbAnswers.salaryCurrency,
        country: dbAnswers.country,
        countryCode: dbAnswers.countryCode,
      }) ?? null;
    const queryCountry = searchParams.get("country") || "";
    const queryCountryCode = searchParams.get("countryCode") || searchParams.get("country_code") || "";

    // A signed-out request that names no place runs under the feed's own default country, as the page does (owner,
    // 19 Dec). It is a scope, never an answer: it stays out of `answers`, so the page is not personalized and no score
    // claims it. The eligibility report does name it, because it is the rule that dropped the rows counted there. "" for
    // every signed-in reader.
    const guestCountry = isSignedIn ? "" : guestFeedCountry(searchParams);

    // An explicit clear ("all"/"any", what the filter bar sends when a saved chip is removed) beats the saved
    // row: without this the saved country or job type came straight back and the chip could not be dismissed.
    const countryCleared = isExplicitClear(queryCountryCode);
    // A country the request names (present, not all/any). It owns the eligibility scope for this request, the same rule
    // the client and the search route follow.
    const countryNamed = Boolean(queryCountryCode && queryCountryCode.trim()) && !countryCleared;
    const employmentCleared = isExplicitClear(queryEmployment);
    const answers: OnboardingAnswers = {
      roles: queryRoles ? queryRoles.split(",").map((s) => s.trim()).filter(Boolean) : (dbAnswers.roles || []),
      experienceLevel: queryExperience ? queryExperience.trim() : (dbAnswers.experienceLevel || null),
      remotePreference: savedRemote === "onsite" && pickedWorkModel && pickedWorkModel !== "onsite" ? pickedWorkModel : savedRemote,
      // A country the request names beats the saved locations, the same rule the client now follows: sending
      // countryCode=US and no locations used to fall back to the saved India here, so the pool stayed India-scoped
      // under a bar that said Country: US and the answer was an empty list. The saved row is untouched - it comes back
      // the moment the reader clears the country - it is just not the scope of a request that names one.
      locations: countryCleared ? []
        : queryLocations ? queryLocations.split(",").map((s) => s.trim()).filter(Boolean)
        : (queryCountryCode ? [] : (dbAnswers.locations || [])),
      employmentTypes: employmentCleared ? [] : (queryEmployment ? queryEmployment.split(",").map((s) => s.trim()).filter(Boolean) : (dbAnswers.employmentTypes || [])),
      categories: dbAnswers.categories || [],
      minSalary: queryMinSalary ? Number(queryMinSalary) : (dbAnswers.minSalary ?? null),
      salaryCurrency: floorCurrencyOf() ?? "USD",
      // The saved country NAME is derived from the saved locations (see the prefs read above), so a request that
      // names a country must not inherit it: with `countryCode=US` and saved locations India this line answered
      // "India", eligibilityCountries became ["India","US"], and isJobEligible is an ANY-match - so a Country: US
      // reader was scoped to the union and Indian jobs still came through. The saved row is untouched; it comes back
      // with the clear.
      country: countryCleared ? null : (queryCountry || (countryNamed ? null : (dbAnswers.country || null))),
      countryCode: countryCleared ? null : (queryCountryCode || dbAnswers.countryCode || null),
      resumeProfile: dbAnswers.resumeProfile ?? null,
      preferredSkills: dbAnswers.preferredSkills ?? [],
    };
    // The reader's location eligibility, computed once and used by both the query predicate and the JS authority.
    const eligibilityCountries = [answers.country, answers.countryCode, ...(answers.locations || []), guestCountry].filter(Boolean) as string[];
    // Same precedence as search: an explicit eligibility=on|off on the request beats the saved preference, and the
    // saved preference beats the default. Off means the rule does not run at all, so nothing is filtered and the
    // response does not claim an eligibility report.
    const eligibilityParam = searchParams.get("eligibility");
    const isEligibilityActive = eligibilityParam === "off" ? false : eligibilityParam === "on" ? true : eligibilityFilterPref !== false;
    const eligibilityNormalized = normalizeUserCountries(eligibilityCountries);
    const eligibilityCodes = eligibilityNormalized.codes;
    const eligibilityNames = eligibilityNormalized.names;

    const isPersonalized = hasOnboardingAnswers(answers);

    // Read EXPLICIT feed filter parameters to apply as HARD filters before ranking. Saved onboarding
    // preferences (experienceLevel, remotePreference, countryCode, locations) arrive under their own
    // names and only rank; they never activate a hard filter.
    const categoryParam = searchParams.get("category") || "";
    // The UI sends slugified DISPLAY names ("marketing-and-growth" for "Marketing & Growth"); the taxonomy slug is
    // "marketing". Resolve by slug, name and alias before any query is built, and answer an unrecognised value with an
    // explicit 400 instead of a wildcard ILIKE that quietly returns nothing (owner, 11 Dec).
    const categoryResolution = resolveCategoryParam(sanitizeSearchQuery(categoryParam));
    if (categoryResolution.kind === "unknown") {
      return rateLimitedInstead(() => respond({ error: "Unknown category", code: "UNKNOWN_CATEGORY", category: categoryResolution.raw, jobs: [], totalCount: null }, { status: 400 }));
    }
    // Industry include/exclude, read HERE rather than beside the excluded-skill check below, because whether an
    // industry filter is active is an input to the job-function gate: `buildPoolQuery` prefers the industry relation
    // over the feed source, so the two cannot both be applied by choosing one. Until 24 Dec this gate was asked with a
    // hardcoded `industryActive: false`, so a pill plus a saved industry filter passed it, the pool read then took the
    // industry relation, and the reader was served another category's jobs with nothing saying why (measured live 24
    // Dec: `jobFunctionPill=Sales Manager&industriesInclude=["cybersecurity"]` answered 4 rows, none of them Sales).
    // /api/jobs/search already refuses this pair; this route now refuses it the same way instead of serving rows the
    // reader did not ask for. The real fix is a pool read that carries both predicates, and that is not this change.
    // Industry include/exclude: real companies.category ids, decided in the database by jobs_matching_industry_filter
    // BEFORE paging. This route used to ignore the params the client already sends for the For-you tab, so the saved
    // industry filter was silently decorative on the tab most readers land on (owner report, 12 Dec). Same contract as
    // /api/jobs/search: a malformed param is a 400, and an unready flag ignores the filter rather than failing the feed.
    const industryParse = parseIndustryParams(searchParams);
    if (!industryParse.ok) {
      return rateLimitedInstead(() => respond({ error: "Invalid industries", jobs: [], totalCount: 0 }, { status: 400 }));
    }
    const industryReady = hasServiceKey && industryFilterRpcReady(getRuntimeEnv("CM_INDUSTRY_FILTER_RPC", cfEnv));
    const industryInclude = industryReady ? industryParse.include : [];
    const industryExclude = industryReady ? industryParse.exclude : [];
    const industryActive = industryInclude.length > 0 || industryExclude.length > 0;

    // Job function section/pill filter (the taxonomy tree), resolved once here so every read below can ask the same
    // question. Live, 22 Dec: the feed ignored these three params entirely, so the sheet's section and pill levels
    // rendered, the client sent the pick, and the reader was shown the unfiltered feed with no signal - worse than the
    // dark state it replaced. The args a reader may actually use are gated the same way the search route gates them.
    const jobFunctionArgs = jobFunctionFilterArgs({
      category: searchParams.get(JOB_FUNCTION_CATEGORY_PARAM),
      section: searchParams.get(JOB_FUNCTION_SECTION_PARAM),
      pill: searchParams.get(JOB_FUNCTION_PILL_PARAM),
    });
    const jobFunctionFlagOn = jobFunctionPillFilterEnabled(getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, cfEnv));
    const jobFunctionArgsForQuery = jobFunctionArgsForReader({ args: jobFunctionArgs, hasServiceKey });
    const jobFunctionServable = jobFunctionFilterServable({
      flagOn: jobFunctionFlagOn,
      hasServiceKey,
      args: jobFunctionArgsForQuery,
      // The real value, not a literal: this is the line that let a pill and an industry filter both look servable. Only a
      // pill conflicts, because only a pill needs the relation the industry RPC replaces. A category or section pick is a
      // column predicate that applies on top of that RPC, so the pair is served, as /api/jobs/search serves it.
      industryActive: industryActive && Boolean(jobFunctionArgsForQuery?.p_pill?.length),
    });
    // The relation function is for the PILL and nothing else (mirrors search/route.ts:886-891, main 24 Dec). A section or
    // category pick is a plain equality on a column that already carries a partial index whose key order is this route's
    // order - jobs_active_section_feed_idx (job_function_section, posted_at DESC NULLS LAST, id DESC) and its category
    // twin - so the table query itself can answer it, with PostgREST ordering and limiting against the index.
    //
    // Through the relation it could not be: the function returns SETOF public.jobs, every column including the body, and
    // because it carries `SET search_path TO ''` Postgres cannot inline it, so the ORDER BY and LIMIT this route applies
    // are evaluated on the function's whole result. Measured live 24 Dec on the Pro account: ?jobFunctionCategory=Healthcare
    // answered 503 pool-timeout-empty at 5.8s (Software, Sales and Product too) and deadline-empty at 8.8s for Healthcare
    // with country=IN, while the same pick on /api/jobs/search answered 200. The search route was fixed this way on 23 Dec
    // and this route kept the whole-set read; one filter, two implementations, and the correct one already existed.
    const jobFunctionPillOnly = Boolean(jobFunctionArgsForQuery?.p_pill?.length);
    const jobFunctionDirect =
      jobFunctionServable.servable && jobFunctionArgsForQuery && !jobFunctionPillOnly ? jobFunctionArgsForQuery : null;
    const jobFunctionRelation =
      jobFunctionServable.servable && jobFunctionArgsForQuery && jobFunctionPillOnly ? jobFunctionArgsForQuery : null;
    const jobFunctionBackup = pillBackupArgs(jobFunctionRelation);
    if (jobFunctionArgs && !jobFunctionServable.servable && jobFunctionServable.reason !== "no-filter") {
      // A filter the route cannot serve is not the unfiltered feed: saying so is the whole point of this change.
      return rateLimitedInstead(() => respond(
        {
          error: "Job function filter is unavailable",
          code: "JOB_FUNCTION_FILTER_UNAVAILABLE",
          // Which pair was refused, so the card can name both filters instead of calling this a temporary fault
          // (25 Dec: the page said "a temporary issue querying the jobs directory" and advised changing the country
          // filter, while the two filters that actually conflicted were never named).
          conflict: jobFunctionConflictDetail(jobFunctionArgsForQuery),
          jobs: [],
          totalCount: null,
        },
        { status: 503 },
      ));
    }

    const remoteOnly = searchParams.get("remoteOnly") === "true";
    const countryCodeParam = searchParams.get("country_code") || guestCountry;
    const locationParam = searchParams.get("location") || "";
    const jobTypeParam = searchParams.get("jobType") || "";
    const levelParam = searchParams.get("level") || "";
    const workModelParam = searchParams.get("workModel") || "";
    const dateParam = searchParams.get("datePosted") || searchParams.get("date") || "";
    const experienceParam = searchParams.get("experience") || searchParams.get("exp") || "";
    const salaryMinParam = searchParams.get("salaryMin") || searchParams.get("salary_min") || "";
    const sourceTypeParam = searchParams.get("sourceType") || searchParams.get("source_type") || "";
    const companyParam = searchParams.get("company") || "";
    const searchParam = searchParams.get("q") || searchParams.get("search") || "";
    /**
     * A non-empty trimmed search term is the reader stating what they want, and it must relax the profile gate in BOTH
     * places that apply one: the SQL relevance prefilter and the ranker's isRelevantToProfile. Defined here, at the
     * scope both of those read from - inside the pool closure it was undefined where the ranker needed it (24 Dec).
     */
    const hasSearchTerm = Boolean(searchParam && searchParam.trim());

    // Candidate columns: only what ranking, capping and the Free card read. status/is_active/last_seen_at are
    // filtered in SQL, never read here. Pro-only payload columns are hydrated for the returned page only.
    const hasResume = hasResumeSignals(answers.resumeProfile);
    resumeHeaderWord = resumeUnread ? "unread" : hasResume ? "present" : "none";
    // Owner, 16 Dec: description is the expensive column and it rides in the pool only for a reader with a resume,
    // because the score needs it to extract the skills a posting evidences. Those inputs are derived once per job at
    // ingest (scoring_inputs), so the pool can carry the small jsonb instead of the text. Flag off by default: the
    // backfill is still filling the column, and the per-row fallback below is what makes a partial corpus safe.
    const leanScoringInputsOn = /^(1|true|on|yes)$/i.test((getRuntimeEnv("RECOMMENDED_LEAN_SCORING_INPUTS", cfEnv) || "").trim());
    const PRO_HYDRATE_COLS = "id, apply_url, description, skills, logo_url, companies(logo_url, domain)";

    // No count: nothing reads it, and an exact count over the filtered table is extra DB work on every request.
    // Excluded skills: filtered on the rows this route has already fetched. The owner readiness flag decides only
    // whether the database RPC may run in front of that; with it off the filter still runs in memory and the route
    // never answers a 503 for a saved preference. (Owner 9 Dec, corrected 14 Dec.)
    const excludedParse = parseExcludedSkillParams(searchParams);
    if (!excludedParse.ok) {
      return rateLimitedInstead(() => respond({ error: "Invalid excluded skills", jobs: [], totalCount: 0 }, { status: 400 }));
    }
    // Owner 14 Dec: the readiness flag gates the RPC, not the filter. Exclusions are applied to rows this route has
    // already fetched, so the keys apply whenever the param is present - gating them on the flag made the filter
    // silently inert the moment it was switched off (measured: excluding ["Python"] returned the same 25 ids as no
    // exclusion, three of them carrying Python). The service key stays in the condition: the skills column is only
    // selected on the table it can read.
    //
    // Reversed 27 Dec 2026: that reading is what made the filter live in production. This route read the keys with no
    // flag call at all, so an excluded-skills param filtered the feed for every reader whenever a service key existed,
    // whatever the variable said - a guest passing excludedSkills=["python"] lost 5 of 25 rows and the page refilled,
    // and a reader with saved excluded skills had a smaller feed than the day before with nobody having decided it. The
    // flag now gates the keys here exactly as it does on the search route (search/route.ts:840), so the two routes
    // cannot disagree about what the variable means.
    const excludedSkillKeys = hasServiceKey && excludedSkillsKeysEnabled(getRuntimeEnv(EXCLUDED_SKILLS_KEYS_FLAG, cfEnv))
      ? excludedParse.keys
      : [];
    // An active exclusion filters the pool in memory (see the post-filter below), so the pool has to carry the skill
    // list it is filtered on. Measured free: a 300-row select costs the same with skills as without. (The readiness
    // flag does not gate this: with it off the filter still runs, and never answers a 503 - owner, 14 Dec.)
    const needsSkillsForExclusion = excludedSkillKeys.length > 0;
    const selectCols = poolSelectColumns({
      hasServiceKey,
      hasResume,
      leanScoringInputsOn,
      isPro,
      hasPreferredSkills: (answers.preferredSkills?.length ?? 0) > 0,
      needsSkillsForExclusion,
      // A category or section pick is a column predicate on the table, so the row can carry the taxonomy it was
      // selected by and the card can print that instead of the old classifier.
      jobFunctionActive: Boolean(jobFunctionDirect),
    });
    // Two relation RPCs cannot be combined: industry together with excluded skills fails closed (retryable).
    if (industryActive && excludedSkillKeys.length > 0) {
      return rateLimitedInstead(() => respond({ error: "Filters unavailable", jobs: [], totalCount: null, degraded: true }, { status: 503 }));
    }
    // Owner 9 Dec preference exclusions: same contract as search (SQL filters before paging, unknown/unclear rows stay
    // visible, flag OFF ignores the params, service key required since jobs_public lacks the columns).
    const prefExclusionsRaw =
      getRuntimeEnv(PREFERENCE_EXCLUSIONS_FLAG, cfEnv) === "true" && hasServiceKey
        ? parsePreferenceExclusionParams(searchParams)
        : {};
    // Clearance/citizen read jobs.work_authorization_requirements (20261204e, owner-applied). While the column is
    // missing those two exclusions degrade to no-ops - never an error (QA2 r397). Title/staffing are unaffected.
    const prefExclusions = await resolvePreferenceExclusionsForQuery(supabaseAdmin, prefExclusionsRaw);
    // FEED_NO_COUNT: no count is requested at all, and totalCount is answered as null rather than 0.
    const feedNoCount = feedNoCountEnabled();
    const pageFrom = (page - 1) * pageSize;
    // Owner, 11 Dec: a deep page must not walk everything above it. With a cursor the db-paged feed reads the rows
    // after that anchor instead of OFFSETting into the list: same (posted_at DESC, id DESC) order, same rows, but the
    // cost stops growing with depth. The page param stays for a first request and for any caller without a cursor.
    // The cursor is signed (owner, 15 Dec, via main): an edited rung, an edited anchor, a truncated signature and a cursor
    // minted before this change all read as "no cursor", which is the strict batch. Nothing in the response says which of
    // them it was. The secret is read once, above, before any of the cursors is read.
    // The ranked walk's own cursor (22 Dec). Read before the tail cursors because it decides what this request IS: the
    // next window of the ranked pool, not a position in the corpus.
    const rankedCursor = !dbPaging ? await readRankedFeedCursor(searchParams.get("cursor"), cursorSecret) : null;
    const dbCursor = dbPaging ? await readFeedTailCursor(searchParams.get("cursor"), cursorSecret) : null;
    // Unfiltered For You with the same flag: the ranked pool (top ~RECOMMENDED_POOL_SIZE newest relevant rows) stays,
    // then the list continues with DB-paged newest-first rows older than the pool, so it ends with inventory, not the pool.
    // Owner, 11 Dec: a signed-in reader keeps a tail past the ranked pool, filtered or not, because that is what the
    // browser path served them before it is retired - the feed must not start ending early as a side effect of a
    // latency fix. Guests are untouched: they already come through this route and a tail would change their results.
    // Owner, 11 Dec (answer B): when the strict matches run out the feed continues with rows that relaxed one filter -
    // the ladder - and says nothing about it. So the corpus tail stays behind its flag: the continuation for a
    // signed-in reader is the ladder, which is on by default, not a newest-first block of unrelated jobs.
    const dbTail = getRuntimeEnv("RECOMMENDED_FILTERED_DB_PAGING", cfEnv) === "1" && !hasExplicitFilterParams(searchParams)
      && excludedSkillKeys.length === 0;
    const tailOn = dbTail;
    // Two shapes, named rather than inferred: numbered (the client sends `page`; the tail is walked by OFFSET inside
    // itself from the pool's last row) and cursor (the client sends the anchor the previous page handed back, so the
    // cost stops growing with depth - measured on jobs_public: 40th page 1,274 ms by OFFSET, 45 ms by cursor,
    // against 24 ms for the first page either way). A cursor request has no meaningful page, so from/to must not slice.
    const tailCursor = tailOn ? await readFeedTailCursor(searchParams.get("cursor"), cursorSecret) : null;
    // A cursor from the feed page's own load-more, on the paths that are not db-paged or tail-paged. The client has
    // always sent it (src/app/jobs/page.tsx stores nextCursor and hands it back); this route ignored it on the ranked
    // path and answered by page number instead, which is how pages 3..7 of a personalized feed came back as the same
    // window: the composed list is rebuilt per request, and a page number is not an anchor in it. Measured live on
    // 2ed60974 with his saved roles: page 3, 4, 5, 6 and 7 were one window, hasNextPage true throughout.
    // `let`: a ranked walk whose pool is spent continues as this same walk, below the pool (see the ranked position below).
    let feedCursor = !dbPaging && !tailOn ? await readFeedTailCursor(searchParams.get("cursor"), cursorSecret) : null;
    // Owner, 15 Dec, via main, the rule that replaces the cascade: one relaxed rung per batch, in order, never skipping,
    // and a page that underfills ends short rather than borrowing the next rung. The rung lives server-side and ONLY in
    // the cursor: no cursor means the strict batch, and there is no rung a client can send back (a rung the
    // client could send would serve rows outside the reader's filters to anyone who can edit a query string). A short
    // page is normal on this feed, so page length is never what steps the ladder - the rung in the cursor is.
    // A cursor written before 16 Dec names the category rung "role"; the relaxation is now called "category". Mapping
    // it on read keeps a live walk resumable instead of sending it back to the top of the ladder.
    const cursorRung = feedCursor?.rung === "role" ? "category" : (feedCursor?.rung ?? null);
    // Where the rung being walked stands, in its own list. Separate from `at`/`id` above on purpose: those are the
    // reader's place in the READER'S filters, and a relaxed batch is not a step in that walk.
    const cursorRungAnchor: RungAnchor | null = feedCursor?.rungAnchor ?? null;
    // Set when this batch walks a rung rather than the strict pool, and the rung it starts from (null = the first rung).
    let rungWalk = false;
    // Whether this batch may fill a short page from more than one rung. Only an empty page one sets it (25 Dec 2026).
    let shortPageFill = false;
    let rungWalkStart: Relaxation | null = null;
    // The rung the next request must walk, when this batch decided it (undefined = the page's own length decides).
    let rungWalkNext: Relaxation | null | undefined = undefined;
    // The rung's own position for the next request, when this batch stayed on a rung that has more rows.
    let rungNextAnchor: RungAnchor | null = null;
    // "Does this rung have a row it can serve?" - assigned where the ladder plan lives, asked where the cursor is
    // minted. A short page hands on the next rung only if that rung actually has something: otherwise the reader gets an
    // empty page in the middle of the feed, which reads as a broken list rather than an end.
    //
    // It takes NO anchor (owner, 16 Dec, via main): the rung it asks about has not been entered yet, and a rung is
    // entered at its own top - its rows are the ones the strict filters never served, so there is nothing above them to
    // step past. Probing below the reader's anchor was the same mistake as reading a rung there, and it is what would
    // still have ended the feed with rows in the corpus.
    let rungProbe: ((rung: Relaxation) => Promise<boolean>) | null = null;
    // Whether the probe ran at all on this page (28 Dec 2026, row 543): a page that came up short and minted a rung
    // without asking about it is the state the row cannot see today, so it is named where the guard is skipped.
    let rungProbeRan = false;
    let mintedEnd = false;
    // Set only where the dated walk hands over to the null-posted segment: the one place this change adds a promise.
    let handedNullHead = false;
    // A cursor was handed on that carries the next rung: the promise and the cursor are one decision (owner, 15 Dec).
    let cursorCarriesRung = false;
    // Which rung that cursor carries, so page one can state the rung it is about to walk (row 546, 1 Jan 2027).
    // `cursorCarriesRung` says a rung was promised; this says which one, because a header that only says "something
    // gave way later" is the same silence the row was filed against.
    let continuationRung: Relaxation | null = null;
    // A rung read that did not answer: the page is degraded, and the walk stays on that rung rather than stepping past
    // rows nobody has seen.
    let rungReadFailed = false;
    // Which rungs actually answered on this page, whatever they returned (27 Dec 2026). `ladderRungs` below is what the
    // ladder PLANNED; this is what ran. An empty page may only claim the ladder was walked when this list is non-empty,
    // and a page whose rung read failed is not a ladder walked to its end.
    const ladderRungsWalked: Relaxation[] = [];
    // Set when this page came up short but the strict read was FULL, so the shortfall is rows filtered out after the
    // read rather than the end of the reader's filters. The walk then stays strict (owner, 16 Dec, via main).
    let strictWalkContinues = false;
    const tailPageByCursor = Boolean(tailCursor);
    // 9b checks (Preferences sheet) run before the pool query is built; the query itself applies them in step 9b.
    // Company constraints need the jobs.company column: without it, fail rather than silently broaden.
    const feedConstraints = feedConstraintsFromParams(searchParams);
    // Owner, 6 Dec: include-company (like the company filter) unmasks a locked employer, so it is paid-only.
    // COMPANY_FILTER_REQUIRES_PRO is ON, so a Free account's include-company list is dropped here and the client
    // shows the lock: one gate both routes and both clients read, not dead code.
    if (!companyFilterAllowed(isPro)) feedConstraints.includedCompanies = [];
    if (companyConstraintsActive(feedConstraints) && !hasServiceKey) {
      return rateLimitedInstead(() => respond({ error: "Company preferences unavailable", jobs: [], totalCount: null }, { status: 503 }));
    }
    // Required years: needs the jobs min/max_experience_years columns (not on jobs_public): fail rather than broaden.
    const requiredYears = requiredYearsFromParams(searchParams);
    if (isRequiredYearsRangeActive(requiredYears) && !hasServiceKey) {
      return rateLimitedInstead(() => respond({ error: "Experience-years preferences unavailable", jobs: [], totalCount: null }, { status: 503 }));
    }

    // The explicit filter-bar choices as one strict set. Row 71 continuation (owner 9 Dec, reading B) relaxes ONE
    // entry per tier via the `filters` argument below; everything else stays strict.
    // A saved role that names a level the Level facet excludes can never be returned ("Senior Software Engineer"
    // saved with Level = Entry Level). The level filter keeps running; the saved role is admitted as an exception
    // inside the level clause (step 6), so the saved search returns the job it is named after without widening the
    // feed to everything the level excludes.
    const strictFilters = {
      category: categoryParam, remoteOnly, countryCode: countryCodeParam, location: locationParam, jobType: jobTypeParam,
      level: levelParam, experience: experienceParam, workModel: workModelParam,
      date: dateParam, salaryMin: salaryMinParam,
    };
    // The salary floor is hard (owner, 13 Dec): it is not a rung, and no widened query drops it. The only way past it
    // is the reader asking, `belowFloor=1`, and the rows that answer that ask are marked like any other widened row.
    const salaryFloorActive = Boolean(salaryMinParam && parseInt(salaryMinParam, 10) > 0);
    const belowFloor = salaryFloorActive && belowFloorRequested(searchParams.get(BELOW_FLOOR_PARAM));
    if (belowFloor) strictFilters.salaryMin = "";

    // The candidate pool query. tierAnswers is `answers` for the strict pool; row 71 continuation passes relaxed
    // copies plus a `filters` set with exactly one entry cleared (its own tier's filter). worldwideOnly is the T7
    // other-countries guarantee: worldwide/open remote rows only, never restricted-region or on-site.
    // Owner, 11 Dec: an explicit category is the reader's own relevance statement. Everything downstream of the SQL
    // (the pool pre-filter and the profile's role/field gate) must not narrow it.
    const explicitCategory = Boolean(strictFilters.category && strictFilters.category !== "all");
    // The same statement in the other vocabulary (25 Dec 2026). Since 24 Dec the bar sends the pick as jobFunctionCategory,
    // Section or Pill and no longer sends `category`, so the rule above stopped seeing it and the profile gate narrowed
    // the reader's own pick: a Product pick for a reader with software roles served one card.
    // Read from the filter this request really applies (jobFunctionDirect / jobFunctionRelation), not from the raw
    // params, so a pick that never reached the query cannot switch the profile gate off.
    // Kept apart from explicitCategory because that one also plans the ladder's category rung, which clears and
    // complements the legacy `category` filter. A job-function pick has no such filter for the rung to give way on.
    const explicitField = explicitCategory || Boolean(jobFunctionDirect || jobFunctionRelation);

    // Computed once, above the budget check, and handed to every pool reader including the timeout fallbacks.
    // The plain fallback used to rebuild the pool from `{} as OnboardingAnswers`, which dropped the saved-role
    // exceptions, the saved countries and the relevance pre-filter together - so a slow request served a feed
    // that was not the user's (live, 13 Dec: level=entry with a saved "Senior Software Developer" answered
    // degraded pool-timeout with zero senior titles, the exact defect the exception exists to fix).
    // With an exclusion active the paged read over-fetches by this many rows so that dropping excluded rows cannot
    // hand the reader a short page: the filter runs after the fetch, and a page of 25 has to stay 25.
    const exclusionOverfetch = excludedSkillKeys.length > 0 ? EXCLUSION_OVERFETCH_ROWS : 0;
    // Main, 19 Dec: how many extra rows the strict pool asks for when the eligibility prefilter is left out of the
    // query because a location filter is on. The JS authority drops the ineligible ones, so the window has to be wide
    // enough that a full page survives it. 4x the page is the same order as the search route's own in-memory scan
    // (max(pageSize, 100)); the exact rate is measured after this ships, and a short page still degrades honestly.
    const ELIGIBILITY_OVERFETCH_ROWS = pageSize * 4;
    const poolIntent: PoolIntent = {
      roleExceptions: levelExceptionTerms(levelParam, answers.roles || []),
      savedCountryCodes: normalizeEligibleCountries(
        [...(answers.locations || []), answers.country || "", answers.countryCode || ""].filter(Boolean)
      ).codes,
      relevanceOrClause: buildRelevancePrefilter(answers)?.orClause ?? null,
    };

    // Which relaxation names to put on a terminal row: the filters this request actually set, in ladder vocabulary.
    // The terminal read drops the reader's SAVED country and places as well as every request filter (the cursor
    // terminal reads clear `locations`/`country`/`countryCode` before they read). Those are filters too, so rows that
    // came back because they gave way have to say so. Without this the app's own request shape - which carries no
    // filter params at all, only a cursor - served terminal rows from outside the reader's country with
    // `x-cm-relaxed: none`, i.e. silently widened, which is the one thing the marking exists to prevent.
    // --- The strict predicate for the dimension a rung gives way on, and its complement (owner, 16 Dec, via main) -----
    // Each builder below mirrors the strict clause this same request applies above, from the same helpers, so the
    // complement is the complement of THIS reader's filter rather than of a filter in general.
    const strictCategoryClause = (): string | null => {
      const value = strictFilters.category;
      if (!value || value === "all") return null;
      const c = resolveCategoryParam(sanitizeSearchQuery(value)).key;
      const spec = categoryFilterSpec(c);
      if (spec) return spec.terms.length ? categoryFilterOrClause(spec) : `category.in.(${spec.categories.join(",")})`;
      if (c === "internships") return INTERNSHIP_OR_CLAUSE;
      if (c === "remote") return "remote.eq.true";
      if (c === "fresher") return FRESHER_OR_CLAUSE;
      if (c === "other") return "category.eq.other";
      return categoryResolution.kind === "resolved"
        ? `category.in.(${categoryResolution.values.join(",")})`
        : `category.ilike.%${c}%,title.ilike.%${c}%`;
    };

    /** Level and Experience are one seniority filter, so their complement is the complement of both, AND-ed. */
    const strictSeniorityClause = (): string | null => {
      const levelClause = buildExperienceLevelOrClause(strictFilters.level);
      const exceptions = levelExceptionClause(levelExceptionTerms(strictFilters.level, answers.roles || []));
      const level = levelClause ? `or(${exceptions ? `${levelClause},${exceptions}` : levelClause})` : null;
      const experience = experienceStrictTree(strictFilters.experience);
      if (level && experience) return `and(${level},${experience})`;
      return level ?? experience;
    };

    /**
     * The job-function pick as a logic tree, so the rung that gives the reader's own subject away can exclude it.
     *
     * A job-function pick is not `strictFilters.category`. It is a pair of column predicates that every read applies
     * through `applyJobFunctionDirect`, and until 25 Dec 2026 the ladder knew only the legacy column: for a pick made
     * from the sheet, the category rung cleared a filter the reader had never set, so its query came out identical to
     * the strict one - which the ladder's own header says is not a rung - and `planRungs` was not even asked for it.
     * Measured on the feed 25 Dec 2026: `jobFunctionCategory=Product&countryCode=IN&datePosted=24h` answered an empty
     * page over 10,126 active Product jobs with `relaxed: null`, so the page could neither fall back nor say why.
     *
     * Values are double-quoted because a taxonomy name is a name, not a token: a section can carry a comma and a pill a
     * slash, and PostgREST reads an unquoted comma as the next item of the list.
     */
    const quoteLogicValue = (value: string) => `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    const strictJobFunctionClause = (): string | null => {
      if (!jobFunctionDirect) return null;
      const parts: string[] = [];
      if (jobFunctionDirect.p_category?.length) {
        parts.push(`job_function_category.in.(${jobFunctionDirect.p_category.map(quoteLogicValue).join(",")})`);
      }
      if (jobFunctionDirect.p_section?.length) {
        parts.push(`job_function_section.in.(${jobFunctionDirect.p_section.map(quoteLogicValue).join(",")})`);
      }
      if (!parts.length) return null;
      return parts.length === 1 ? parts[0] : `and(${parts.join(",")})`;
    };

    const strictDimensionClause = (dimension: StrictDimension): string | null => {
      if (dimension === "job_type") return jobTypeOrClause(strictFilters.jobType);
      if (dimension === "category") return strictCategoryClause();
      if (dimension === "job_function") return strictJobFunctionClause();
      if (dimension === "seniority") return strictSeniorityClause();
      return null;
    };

    /**
     * The country arm of the strict country predicate, as the complement the other-countries rung needs.
     *
     * Both spellings live in countries.ts, beside the positive clauses they negate (owner, 16 Dec, via main): this route
     * is not allowed to spell a country clause, and the guard in countryClauseScan.test.ts is right to say so - country
     * spelling has drifted into several shapes before, and every one of them was a filter that looked right and matched
     * the wrong rows. The negation and its positive twin now sit in one file and cannot disagree.
     *
     * Deliberately NOT the complement of the whole saved-countries clause: that clause admits worldwide-remote rows
     * through `remote.eq.true`, and the rung's own scope REQUIRES remote, so negating all of it would answer nothing at
     * all. Leaving the country means leaving the country arm.
     */
    const countryExclusionClause = (): string | null => {
      const equalityOnly = countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) });
      const raw = (strictFilters.countryCode || "").trim();
      if (raw && raw.toLowerCase() !== "all") {
        const clean = sanitizeSearchQuery(raw).trim();
        return explicitCountryExclusion(normalizeEligibleCountries([clean]).codes, clean, equalityOnly);
      }
      return savedCountriesCountryExclusion(poolIntent.savedCountryCodes, equalityOnly);
    };

    /** ANDs the complement of one strict dimension onto a rung's read. A dimension with no complement leaves it alone. */
    const applyStrictExclusion = (query: any, dimension: StrictDimension): any => {
      if (dimension === "country") {
        const exclusion = countryExclusionClause();
        return exclusion ? query.or(exclusion) : query;
      }
      if (dimension === "work_model") {
        // The work model is the one dimension whose strict predicate is an AND of two separately-applied clauses -
        // `remote.eq.true` when the reader asked for remote only, and the work-model or-list - so its complement is an
        // OR of their negations and the generic single-clause negation below cannot express it. The clause lives in
        // jobFilters beside the positive one, so the two cannot drift.
        const exclusion = workModelExclusionClause(strictFilters.remoteOnly, strictFilters.workModel);
        return exclusion ? query.or(exclusion) : query;
      }
      if (dimension === "date") {
        // A cutoff is not a clause, so its complement is its own predicate: older than the cutoff, plus the rows with no
        // date at all - the strict window never admits those either, so they are rows the reader has not been shown.
        const cutoff = datePostedCutoff(strictFilters.date);
        return cutoff ? query.or(`posted_at.lt."${cutoff}",posted_at.is.null`) : query;
      }
      const clause = strictDimensionClause(dimension);
      // Every column the generic dimensions touch can be NULL: the migrations add job_type, category, experience and the
      // job_function columns without NOT NULL, and the category clause bridges on title. A NULL in any of them was a row
      // the strict read excluded and the bare `not` excluded again, so it was in neither the strict set nor this rung -
      // served to nobody, in every rung at once (main, 27 Dec). The arm is inert on a column that cannot be NULL
      // (`x.is.null` simply never matches), so this does not depend on a schema read that could drift.
      const negated = clause ? negateClause(clause, () => true) : null;
      if (!negated) {
        log.warn("No complement for a strict dimension; the rung reads as it did before", { dimension });
        return query;
      }
      return query.or(negated);
    };

    const buildPoolQuery = (tierAnswers: OnboardingAnswers, skipRelevance = false, withDescription = false, tail?: { cursor: { postedAt: string | null; id: string }; from: number; to: number; keyset?: boolean }, filters: typeof strictFilters = strictFilters, worldwideOnly = false, postedAfter?: string, countryArm?: "country" | "remote" | "countryCodes" | "countrySentinel", intent?: PoolIntent, exceptionOnly = false, rung?: { excludeStrict?: StrictDimension; limit?: number; dropJobFunction?: boolean; dropYearsBands?: boolean }, eligibilitySubset = false, omitEligibility = false, overfetchRows = 0) => {
    // Excluded skills are applied to the fetched pool in memory (below), never by swapping the base relation for
    // the excluded-skills RPC. Owner report 13 Dec, measured from the route's own Server-Timing on a bare request
    // with no profile filters: the same pool query costs 288-404 ms on the table and 2,149-5,500 ms through the
    // RPC, i.e. one query at ten times the cost, and it sometimes runs to its budget ceiling instead of finishing.
    const relationRpc = industryActive || Boolean(jobFunctionRelation);
    let query = (industryActive
      ? feedDb().rpc(INDUSTRY_FILTER_RPC, { p_include: industryInclude, p_exclude: industryExclude }, dbPaging && !feedNoCount ? { count: "estimated" } : undefined)
      : feedSource())
      .select(selectCols, dbPaging && !relationRpc && !feedNoCount ? { count: "estimated" } : undefined).or(VISIBLE_SOURCE_FILTER)
      .eq("status", "active");
    // A section or category pick is a column predicate, so it rides on the table read and the count still works.
    // The category rung gives the pick away, so that one read asks for the rows OUTSIDE it (`dropJobFunction`, plus the
    // rung's own exclusion); every other read site still applies the pick.
    query = rung?.dropJobFunction ? query : applyJobFunctionDirect(query);

    if (hasServiceKey) {
      query = query.eq("is_active", true);
    }
    if (preferenceExclusionsActive(prefExclusions)) query = applyPreferenceExclusions(query, prefExclusions);

    // Apply HARD filters before ranking:
    // 1. Category hard filter
    if (filters.category && filters.category !== "all") {
      const c = resolveCategoryParam(sanitizeSearchQuery(filters.category)).key;
      const categorySpec = categoryFilterSpec(c);
      if (categorySpec) {
        // One definition, shared with the catalog that counts this chip (categoryTitleFallback.categoryFilterSpec):
        // the stored category values it selects, then the whole-word title terms that also belong to it. The count
        // and the page cannot drift, because neither has a list of its own.
        query = categorySpec.terms.length
          ? query.or(categoryFilterOrClause(categorySpec))
          : query.in("category", categorySpec.categories);
      } else if (c === "internships") {
        query = query.or(INTERNSHIP_OR_CLAUSE);
      } else if (c === "remote") {
        query = query.eq("remote", true);
      } else if (c === "fresher") {
        query = query.or(FRESHER_OR_CLAUSE);
      } else if (c === "other") {
        // The same definition search uses (30 Dec 2026): Other is a row with NO category, or a category the picker does
        // not represent - not only the literal string. The feed required the literal while search did not, so the same
        // chip meant two different things on two surfaces, and the feed silently dropped every null-category row.
        // A title ilike '%other%' is still not the answer: it would match 'Mother'/'Brother'.
        const otherClause = otherCategoryClause(null);
        query = otherClause ? query.or(otherClause) : query.eq("category", "other");
      } else {
        // Resolved category: exact values only. The wildcard ILIKE on category was the accidental match (a location
        // "Mobile, AL" for the mobile chip, "Production" for product) and the reason the plan walked 98% of the rows it
        // read. Title bridges stay where a category deliberately declares one, above.
        query = categoryResolution.kind === "resolved"
          ? query.in("category", categoryResolution.values)
          : query.or(`category.ilike.%${c}%,title.ilike.%${c}%`);
      }
    }

    // 2. Remote only hard filter
    if (filters.remoteOnly) {
      query = query.eq("remote", true);
    }

    // 3. The reader's own eligibility rule, in the query. The feed used to serve rows this rule rejects, and the
    // scorer's all-zero rejection is exactly where the 50% cards came from (eligibility.ts:713 and the seniority
    // gates). The predicate is proven never to drop a row isJobEligible admits (eligibilityPredicate.test.ts); the JS
    // filter after the query stays the authority for the two branches SQL cannot express.
    // Owner, 18 Dec: a read that may not finish (the degraded window rungs below) asks for the INDEXED subset of this
    // predicate instead of the whole of it. Every clause of eligibilityIndexedFilter is one of eligibilityOrFilter's own
    // clauses - same generators, same country codes and names - and both are OR-joins over the same rows, so a rung can
    // admit only rows the full predicate admits. It cannot admit an ineligible row, and the JS authority after the
    // query (applyEligibilityFilter) still decides. Proven by eligibilitySubset.test.ts, which evaluates both filters
    // over the real corpus sample rather than trusting the argument.
    //
    // Main, 19 Dec: with a location filter in the query this OR is what makes the pool unaffordable. Measured live:
    // country + full-time answers healthy in 0.9-1.5s, and adding location=San Francisco takes the same page to
    // 5.0-7.2s and a degraded flag on every sample. The location clause is served by the GIN trigram index on
    // location; this OR carries `remote_eligibility.eq.worldwide`, which no index serves, so the planner cannot use
    // that index for the whole predicate and walks the table instead.
    //
    // Omitting it never serves an ineligible row: the predicate never drops a row isJobEligible admits (proven row for
    // row over 550 real rows in eligibilityPredicate.test.ts), and applyEligibilityFilter runs on the pool rows
    // afterwards either way - it is the authority, this is only a prefilter. It does cost places in the pool: the read
    // stops at a row count, so each ineligible row it returns keeps an eligible one out. The caller asks for a wider
    // window (overfetchRows), and when that is not enough the answer says so (appliedEligibility.poolShortBy).
    // The codes arm of the split country read carries no prefilter: on that subset the OR is a tautology (see the
    // country-arm branch above), so asking for it would only re-add the unindexable disjunction to a read that does
    // not need it.
    if (isEligibilityActive && eligibilityCodes.length > 0 && !omitEligibility && countryArm !== "countryCodes") {
      query = query.or(eligibilitySubset
        ? eligibilityIndexedFilter(eligibilityCodes, eligibilityNames)
        : eligibilityOrFilter(eligibilityCodes, eligibilityNames));
    }

    // T7 (owner 9 Dec): the other-countries tier holds worldwide/open remote rows only - never a
    // restricted-region or on-site job.
    if (worldwideOnly) {
      query = query.eq("remote", true).or("remote_scope.eq.worldwide,remote_eligibility.eq.worldwide");
    }

    // 3. Country code hard filter
    if (filters.countryCode && filters.countryCode.trim() && filters.countryCode.toLowerCase() !== "all") {
      const rawCountry = sanitizeSearchQuery(filters.countryCode).trim();
      if (rawCountry) {
        // Accept both ISO codes ("IN") and full names ("India") - the UI has sent both (owner P0, 6 Dec).
        const resolvedCodes = normalizeEligibleCountries([rawCountry]).codes;
        const picked = explicitCountryConstraint(
          resolvedCodes,
          rawCountry,
          countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) })
        );
        if (picked.kind === "or") {
          // Country rule on: country_code in the picked codes, OR no country at all (a job with no country is
          // remote with no country and shows for every country). No location text. Off: the historical clause.
          query = query.or(picked.expr);
        } else {
          query = query.eq("country_code", picked.code);
        }
      }
    } else {
      // Saved countries are a preference, not a country-only restriction: pre-select the eligible superset
      // (those countries + remote/worldwide roles). isJobEligible in ranking then drops remote roles
      // restricted to other countries, so restricted jobs are never widened in.
      const savedCodes = intent?.savedCountryCodes ?? normalizeEligibleCountries(
        [...(tierAnswers.locations || []), tierAnswers.country || "", tierAnswers.countryCode || ""].filter(Boolean)
      ).codes;
      const equalityOnly = countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) });
      // The strict pool reads this superset as two arms, each served by an index, and merges them (see the
      // strict pool read below). Every other caller - a tier, the tail, the paged read - passes no arm and
      // keeps the single or(), which the planner answers with a seq scan.
      const splitArms = countryArm ? savedCountriesSplitArms(savedCodes, equalityOnly) : null;
      if (splitArms) {
        // 27 Dec 2026: the country arm can be read as two equality halves instead of one, so the eligibility prefilter
        // is only asked for where it is not a tautology. The halves and the argument live in countries.ts beside the
        // clause they split (savedCountriesEligibilityArms), because this route is not allowed to spell a country
        // clause; here the arms are just what that helper hands back.
        const eligibilityArms = countryArm === "countryCodes" || countryArm === "countrySentinel"
          ? savedCountriesEligibilityArms(savedCodes, eligibilityCodes, equalityOnly)
          : null;
        if (countryArm === "countryCodes" && eligibilityArms) {
          query = query.in("country_code", eligibilityArms.codes);
        } else if (countryArm === "countrySentinel" && eligibilityArms) {
          query = query.in("country_code", eligibilityArms.sentinels);
        } else {
          query = countryArm === "country" || countryArm === "countryCodes" || countryArm === "countrySentinel"
            ? query.in("country_code", splitArms.countryCodes)
            : query.or(splitArms.remoteClause);
        }
      } else {
        const savedClause = savedCountriesOrClause(savedCodes, equalityOnly);
        if (savedClause) query = query.or(savedClause);
      }
    }

    // 4. Location hard filter
    if (filters.location && filters.location.trim() && filters.location.toLowerCase() !== "all") {
      // Pool query through the shared resolver: a bare ilike on the typed term kept the other spellings out of the
      // pool entirely, so "Gurgaon" could not return "Gurugram" rows however the filter below resolved them.
      query = applyLocationPoolFilter(query, filters.location);
    }

    // 5. Job type hard filter
    // Equality-only selections use `.in(...)` so the planner can use job_type as an index condition;
    // a selection that needs a substring match still takes the `.or()` form (see jobTypeEqualityValues).
    const jobTypeValues = jobTypeEqualityValues(filters.jobType);
    if (jobTypeValues) query = query.in("job_type", jobTypeValues);
    else {
      const jobTypeClause = jobTypeOrClause(filters.jobType);
      if (jobTypeClause) query = query.or(jobTypeClause);
    }

    // 6. Level hard filter, with the saved roles the level would exclude admitted as exceptions
    if (filters.level && filters.level.trim() && filters.level.toLowerCase() !== "all") {
      // The exception terms come from the intent when the caller carries one - a fallback has no answers object to
      // read a saved role from - and from this tier's answers otherwise. levelExceptionTerms is idempotent over
      // terms it already produced, so both shapes take the one path, and a tier that drops the level gets [].
      const exceptionTerms = intent?.roleExceptions
        ?? ((typeof tierAnswers !== "undefined" ? tierAnswers : answers).roles || []);
      const exceptionClause = levelExceptionClause(levelExceptionTerms(filters.level, exceptionTerms));
      const levelClause = exceptionOnly
        ? exceptionClause
        : combineLevelClause(buildExperienceLevelOrClause(filters.level), exceptionClause);
      if (levelClause) query = query.or(levelClause);
    }

    // 7. Experience hard filter. One tree (experienceStrictTree), so a relaxed rung can negate exactly this predicate.
    const experienceTree = experienceStrictTree(filters.experience);
    if (experienceTree) query = query.or(experienceTree);

    // 8. Work model hard filter
    const workModelClause = workModelOrClause(filters.workModel);
    if (workModelClause) query = query.or(workModelClause);

    // 9. Date posted hard filter
    // 24h / 3d / 7d / 30d. A NULL posted_at (unknown source date) never passes an active window.
    const postedCutoff = datePostedCutoff(filters.date);
    if (postedCutoff) query = query.gte("posted_at", postedCutoff);

    // 9b. Saved feed constraints (Preferences sheet), AND-ed with everything else, before the pool range.
    // Availability was checked above, before the query was built.
    query = applyFeedConstraints(query, feedConstraints);
    query = applyRequiredYears(query, requiredYears);

    // Experience bands (24 Dec 2026): the same years-overlap predicate the search route applies, behind the same flag.
    // Until this existed the recommended feed answered the Experience control with `experienceStrictTree` (title words)
    // and the browser re-filtered the page again, so a band the reader picked was decided twice and neither decision
    // read the years the row states. Flag OFF: the parameter is ignored and nothing below runs.
    const yearsBandsExpr = experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))
      ? yearsBandsOrExpression(parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)))
      : null;
    // Applied on EVERY read this function builds, including each rung's - so a rung cannot add a clause alongside it and
    // expect rows: band AND unstated asks for rows that state years and rows that state none at once, and reads nothing.
    // The experience rung therefore SUBSTITUTES the unstated clause below rather than adding to the band (25 Dec 2026).
    if (yearsBandsExpr) {
      if (!hasServiceKey) {
        // jobs_public carries neither experience column, so the predicate cannot be applied on it. A filter that
        // silently does nothing is worse than an honest refusal: say so rather than answering an unfiltered page.
        return respond(
          { error: "The experience filter needs the jobs table, and this request did not reach it.", jobs: [], totalCount: null, degraded: "experience-bands-unavailable" },
          { status: 503 },
        );
      }
      // The experience rung's read is the one that serves the rows the band cannot see: the rows that state no years at
      // all (25 Dec 2026). The band is applied here on every read, so it has to give way on this one - applying both
      // would ask for rows that state years and rows that state none at the same time, and read nothing.
      query = query.or(rung?.dropYearsBands ? UNSTATED_YEARS_CLAUSE : yearsBandsExpr);
    }

    // 10. Company hard filter (server-side, jobs table only). Paid-only (owner, 6 Dec): COMPANY_FILTER_REQUIRES_PRO
    // is ON, so a Free account's company param is dropped here. Matched on `company`, the column `jobs` actually has:
    // the old clause also asked for `company_slug`, which only exists on job_postings, and PostgREST
    // rejected the whole request as an unknown column (the search route carried the same bug).
    if (companyFilterAllowed(isPro) && companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") {
      if (hasServiceKey) {
        const cleanComp = sanitizeSearchQuery(companyParam).trim();
        if (cleanComp) {
          query = query.ilike("company", `%${cleanComp}%`);
        }
      }
    }

    // 11. Salary min hard filter (server-side, jobs table only)
    //
    // Owner, 15 Dec: the number carries the currency the reader entered it in, and this route was comparing it as if it
    // were USD. A reader whose target is INR 20,00,000 sent 2000000, the query asked for salary_min >= 2000000 in every
    // row's own currency, and only rows with no salary at all came back - so the floor looked like it did nothing. The
    // search route has converted since the INR fix; this one never did. Both now read the currency the page sends and
    // convert to USD-yearly before the predicate. The name on the wire is `salaryMinCurrency` - read through
    // floorCurrencyOf above, which accepts both names and the saved preference, so the filter and the below-floor
    // marking below cannot disagree about which currency the floor was typed in.
    if (filters.salaryMin) {
      if (hasServiceKey) {
        const minVal = parseInt(filters.salaryMin, 10);
        if (!isNaN(minVal) && minVal > 0) {
          const minUsdYearly = salaryMinToUsdYearly(minVal, floorCurrencyOf());
          query = applySalaryMin(query, minUsdYearly, salaryMinNormalizedEnabled(getRuntimeEnv(SALARY_MIN_NORMALIZED_FLAG, cfEnv)));
        }
      }
    }

    // 12. Source type hard filter (server-side, jobs table only)
    const sourceTypeParse = parseSourceTypeParam(sourceTypeParam);
    if (sourceTypeParse.kind === "unknown") {
      // A value outside the three the UI offers is a caller's mistake, not a search: answer it, do not return an
      // empty list that reads as "nothing matches".
      return respond({ error: `Unknown source type: ${sourceTypeParse.raw}`, code: "UNKNOWN_SOURCE_TYPE" }, { status: 400 });
    }
    if (sourceTypeParse.kind === "ok" && hasServiceKey) {
      const st = sourceTypeParse.value;
      if (st === "ats") {
        query = query.or("source_type.eq.ats,source.ilike.%board%,source.ilike.%greenhouse%,source.ilike.%lever%,source.ilike.%ashby%");
      } else if (st === "direct") {
        query = query.or("source_type.eq.direct,source_type.eq.ats");
      } else {
        query = query.or("source_type.eq.aggregator,source_type.eq.feed,source_type.eq.api");
      }
    }

    // 13. Search query hard filter
    if (searchParam && searchParam.trim()) {
      const cleanSearch = sanitizeSearchQuery(searchParam).trim();
      if (cleanSearch) {
        if (hasServiceKey) {
          // Owner, 6 Dec: company matching in free-text search is paid-only (it unmasks a
          // locked employer). QA, 6 Dec: description is also masked for non-Pro, so matching
          // on it is the same oracle class (privacyIdentityMatrix F2) - non-Pro matches title
          // only, consistent with /api/jobs/search.
          // Pro: title + company first (fast). Description is a bounded second query (withDescription) that only
          // runs when the first one cannot fill a page: an unindexed description ilike timed out on rare terms.
          query = query.or(isPro
            ? (withDescription
              ? `title.ilike.%${cleanSearch}%,company.ilike.%${cleanSearch}%,description.ilike.%${cleanSearch}%`
              : `title.ilike.%${cleanSearch}%,company.ilike.%${cleanSearch}%`)
            : `title.ilike.%${cleanSearch}%`);
        } else {
          query = query.ilike("title", `%${cleanSearch}%`);
        }
      }
    }

    // 13b. Last-resort posted_at floor. Only the windowed fallback below sets it: it narrows the range so the plan
    // walks a bounded recent slice instead of the whole matching set. Every other filter still applies.
    if (postedAfter) query = query.gte("posted_at", postedAfter);

    // 14. Relevance pre-filter: only jobs whose title (or trusted category) can match the user's target role,
    // field or skills enter the pool, so the pool is the latest RECOMMENDED_POOL_SIZE *relevant* jobs rather
    // than the latest jobs overall. The relevance gate in the shared scorer then decides per job.
    // Owner, 11 Dec: this narrows on the account's saved roles, resume titles, fields and skills - none of which the
    // reader filtered - and ANDs that with the filter they DID set. With an explicit category the reader has already
    // said what they want, so the pre-filter is off: that AND is what turned a category with hundreds of rows into a
    // page of 19 for a paying account whose profile is about something else. Ranking still scores the full profile.
    const prefilterClause = intent ? intent.relevanceOrClause : buildRelevancePrefilter(tierAnswers)?.orClause ?? null;
    // A SEARCH TERM IS THE READER SAYING WHAT THEY WANT, so it turns the prefilter off - the same rule this line
    // already applies to an explicit category, and for the same reason (24 Dec 2026).
    //
    // Measured live on the Pro session: the feed's search box returned 0 rows for every query. The term reached the
    // query (step 13 above) and then this ANDed it with the reader's profile - so "Nurse" for a reader whose saved
    // roles say AI training matched titles and was then filtered to nothing. The comment above states the rule and the
    // category was the only case it knew; a search term is the stronger statement of the two.
    //
    // Guarded on a NON-EMPTY trimmed term: a blank `search=` must leave For You personalised. `searchParam` is declared
    // at :1088 from `q` or `search`, which is the name the client sends (service.ts:941).
    const relevancePrefilter = skipRelevance || explicitField || hasSearchTerm || !prefilterClause ? null : prefilterClause;
    if (relevancePrefilter) {
      query = query.or(relevancePrefilter);
    }

    // Use a fixed candidate set per request (fixed pool size, not growing with page)
    // with deterministic tie-breaks (score desc, posted_at desc, id).
    // Bounded candidate pool ensures zero duplicates and zero skips between adjacent pages.
    // dbPaging: one page plus one probe row (hasNextPage without a count), same deterministic order.
    // dbTail: keyset continuation after the ranked pool (rows strictly older than the pool's last row, same order).
    if (tail && tail.keyset) {
      // The two-segment walk the paged read uses. A dated anchor still offers the null-posted segment, which sorts
      // last; a null anchor walks inside that segment by id. Without the second form the nulls would be offered from
      // their top on every request, which is a repeat, not a page.
      query = query.or(tail.cursor.postedAt
        ? `posted_at.lt."${tail.cursor.postedAt}",and(posted_at.eq."${tail.cursor.postedAt}",id.lt.${tail.cursor.id}),posted_at.is.null`
        : `and(posted_at.is.null,id.lt.${tail.cursor.id})`);
    } else if (tail) {
      // Quoted timestamp (colons, a +offset). Rows with no posted_at sort last (nullsFirst false), so they belong to the tail too.
      query = query.or(`posted_at.lt."${tail.cursor.postedAt}",and(posted_at.eq."${tail.cursor.postedAt}",id.lt.${tail.cursor.id}),posted_at.is.null`);
    } else if (dbCursor) {
      // Strictly after the anchor in the list's own order (posted_at DESC NULLS LAST, id DESC). The null-posted rows
      // are a separate terminal segment: a dated anchor never includes them, so they cannot be re-served page after
      // page, and a null anchor walks only within them.
      query = query.or(
        dbCursor.at
          ? `posted_at.lt."${dbCursor.at}",and(posted_at.eq."${dbCursor.at}",id.lt.${dbCursor.id})`
          : `and(posted_at.is.null,id.lt.${dbCursor.id})`
      );
    }
    // A rung's rows are the rows that match the relaxed filter and NOT the strict one (owner, 16 Dec, via main). Applied
    // last, so it is AND-ed with every filter the rung kept - the rung relaxes exactly one dimension, and this is the
    // other half of that one relaxation.
    if (rung?.excludeStrict) query = applyStrictExclusion(query, rung.excludeStrict);
    return query
      .order("posted_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false })
      .range(
        tail ? tail.from : dbPaging ? (dbCursor ? 0 : pageFrom) : 0,
        (tail
          ? tail.to
          : dbPaging
            ? (dbCursor ? pageSize + exclusionOverfetch : pageFrom + pageSize + exclusionOverfetch)
            : rung?.limit
              ? Math.min(rung.limit, poolRowCount) - 1
              : poolRowCount - 1) + Math.max(0, overfetchRows)
      );
    };

    // Owner, 13 Dec: exact matches first, broader matches after - and a card never prints a number that did not
    // decide its position. Those two rules together, not either one alone.
    //
    // Before this the page was ordered by the relaxed ranker's raw score (recommendations.ts sets matchScore =
    // s.score) and printed with a second, stricter score over the display answers (sharedDisplayScore ->
    // remapMatchScore(scoreJobRecommendation(row, displayAnswers))). Two functions over two different inputs, so a
    // row could sort high and print 50: measured on the route harness as 50, 81.21, 50, 50, 81.21, and live on a
    // clean category=engineering answer as a 50 above a 96.08.
    //
    // The shape:
    // - Tier 0 (the strict pool) sorts by the score it prints, so order and number agree, and a row the display
    //   scorer puts at raw 0 is dropped: a raw 0 prints the zero rule (35), so keeping it prints a number that says nothing
    //   and outranks a row that prints 81. A row admitted deliberately (a saved role the Level facet excludes) is
    //   never dropped: no display score overrules a designed admission.
    // - Relaxed tiers keep his ordering rule (they come after the strict rows) and sort by score within the tier, and
    //   they print that score: a card never prints a number the sort did not use, and within a tier the sort uses
    //   exactly this number. Across tiers the tier wins, which is what the card's "Broader match" pill explains.
    // - A degraded answer keeps every row its read returned - nothing here was admitted by a score, so no score may
    //   drop one - and the page is ordered by the number each row prints (owner, 13 Dec: har time har job ke liye
    //   score). A row the scorer cannot see at all keeps its read order at the end instead of disappearing.
    // The answers a row's number is computed over. A row the reader's own saved role admits past the Level filter is
    // ranked with the level requirement dropped (rankJobsByRecommendation's exception path), so it has to print the
    // score it was ranked with: the level-applied score is 0 for exactly those rows (measured on the saved Senior
    // Frontend Developer row: raw 0 under Level = Entry, raw 75 with the level dropped).
    const baseDisplayAnswers = displayAnswers || (isPersonalized || hasResumeSignals(answers.resumeProfile) ? answers : null);
    const exceptionTerms = levelExceptionTerms(strictFilters.level, answers.roles || []).map((t) => t.toLowerCase());
    const admittedByException = (row: any) => {
      if (exceptionTerms.length === 0) return false;
      const title = String(row.title ?? "").toLowerCase();
      return exceptionTerms.some((t) => title.includes(t));
    };
    const displayAnswersFor = (row: any) => {
      if (!baseDisplayAnswers) return null;
      return admittedByException(row) ? { ...baseDisplayAnswers, experienceLevel: null } : baseDisplayAnswers;
    };

    const displayOrdered = (rows: any[]): any[] => {
      if (rows.length === 0) return rows;
      if (relaxedFallbackPool) {
        // The degraded pool is the newest rows corpus-wide, never selected with the reader's filters, so the order it
        // arrived in is the read's order, not a relevance order. Score the page rows the same way the wire formatter
        // does and order by that number, so the list agrees with the numbers on its cards. An unscorable row (null)
        // sorts last and keeps its read order rather than vanishing.
        // The version-pair shadow: up to 40 rows of this page, evenly spread, scored by the version this one replaces
        // as well, and summarised in one line. Bounded so the feed does not pay a second scorer per row.
        const shadow = createScoreShadow(rows.length);
        const withRaw = rows.map((row, index) => ({ row, index, raw: sharedRawScore(row, displayAnswersFor(row), isPro, scoredAt, { shadow, index }) }));
        logScoreShadow(shadow.summary(), "recommended-degraded");
        withRaw.sort((a, b) => {
          if (a.raw !== b.raw) return (b.raw ?? -1) - (a.raw ?? -1);
          if (a.raw === null) return a.index - b.index; // no score: keep the saved-role order that rankPool gave
          const ap = a.row.posted_at ?? "";
          const bp = b.row.posted_at ?? "";
          if (ap !== bp) return ap < bp ? 1 : -1;
          return a.index - b.index;
        });
        return withRaw.map((entry) => entry.row);
      }
      // One ordering rule, extracted to src/lib/jobs/pageOrder.ts so it can be tested on its own: tier first, then the
      // number the row prints, then recency. No row is dropped here for its score (owner, 13 Dec) - a row that scores
      // exactly 0 stays on the page, prints 0, and sorts last inside its tier.
      // No profile to score with is not a reason to stop applying the page's rule: exact matches still come before
      // broader ones (owner, 13 Dec, "first design ka hi ana chyiye"), and inside a tier the rows keep the order the
      // pool gave them because there is no number to sort by. Only the score needs a profile.
      const shadow = createScoreShadow(rows.length);
      let shadowIndex = 0;
      const ordered = orderPageRows(rows, {
        rawScoreOf: (row) => (baseDisplayAnswers ? sharedRawScore(row, displayAnswersFor(row), isPro, scoredAt, { shadow, index: shadowIndex++ }) : null),
        // Provenance when the ladder ran; otherwise a row outside the strict pool was admitted deliberately (a
        // continuation refill, a tail page) and is the broader tier.
        tierOf: (row) => tierProvenance?.get(row.id)?.tier ?? (strictPoolIds.has(row.id) ? 0 : 1),
        pageTo: to,
        pageSize,
      }).map((entry) => entry.row);
      logScoreShadow(shadow.summary(), "recommended-page");
      return ordered;
    };

    // A ranked cursor names its own window (22 Dec): the offset is the position, and the `page` beside it is only ever
    // the same number. `let`, because a ranked walk that has run out of pool hands this request to the tail.
    let from = rankedCursor ? rankedCursor.off : (page - 1) * pageSize;
    let to = from + pageSize - 1;
    /** True while this request serves the next window of the reader's ranked pool, and only that. */
    let rankedWalk = Boolean(rankedCursor);
    /** The names of the rows this ranked walk has shown before this page. */
    let rankedNamesBefore: string[] = [];

    let paginatedJobs: any[] = [];
    /** The reader's ranked pool in the reader's order, when this request serves from it. */
    let rankedOrder: any[] | null = null;
    // Set when a degraded fallback fetched the requested window itself (`range(from, to + 1)`), so the page
    // assembly below takes that window as-is instead of slicing `from..to + 1` out of it a second time.
    let poolWindowServed = false;
    // The rows the eligibility-narrowed probe already returned. Kept because when the probe is short but not empty,
    // those rows are exactly the admissible ones the cheap fallback needs - re-reading them would be a second query
    // for an answer already in hand.
    let probedRows: any[] = [];
    // The rows the cheap read put in hand: the only rows that name the filters it dropped.
    let cheapReadRows: any[] = [];
    let totalCount = 0;

    // Row 73 shared ranked-list cache (#978 contract), behind SHARED_RANKING_CACHE_ENABLED (default off). Also needs
    // a signed-in user and RANKING_POOL_VERSION (absent by default = no cache). Without Upstash credentials getRedis()
    // is the no-op adapter.
    // Owner, 14 Dec: the value now carries each id's tier and relaxations, so tier continuation no longer bypasses this
    // cache - the stored page can be replayed tier for tier instead of collapsing every row to the broader tier. The key
    // also carries cfg-{ladderConfigVersion}, so a change to the rungs, their order, their labels, the pill, the
    // salary-floor wording or the score revision misses every entry rather than serving a page marked by rules that no
    // longer exist.
    let cacheKeyInput: RankedListKeyInput | null = null;
    let cachedIds: string[] | null = null;
    let cachedProvenance: RankedRowProvenance[] | null = null;
    const rankingPoolVersion = getRuntimeEnv("RANKING_POOL_VERSION", cfEnv);
    // The tier-provenance bypass STAYS, and the reason is measured rather than assumed. Dropping it was tried on 14 Dec
    // with the value carrying each row's tier: with the ladder on, a hit served 3 rows where the computed page served 5,
    // with a different nextCursor, a `relaxed` line the computed page did not carry, and a totalCount of 4 against 5
    // (flagMatrix M6). The stored id list cannot reproduce the ladder's page composition - how many rows it widened to,
    // and which terminal rows it continued with - so a hit is a different page, not a slower copy of the same one.
    // What this PR does instead: it makes the stored value complete (per-id tier and relaxations) and the key honest
    // (cfg-{ladderConfigVersion}), so the bypass can be lifted later by a change that also replays the composition.
    // A bypassed cache is a slow feed; a cache that serves a different page is a lying one.
    if (!dbPaging && !dbTail && getRuntimeEnv("SHARED_RANKING_CACHE_ENABLED", cfEnv) === "true" && signedInUserId && rankingPoolVersion
      && !tierContinuationOn
      && getRuntimeEnv("CONTINUATION_POOL_ENABLED", cfEnv) !== "true") {
      const filters: Record<string, string | string[]> = {};
      for (const k of Array.from(new Set(Array.from(searchParams.keys())))) {
        if (k === "page" || k === "pageSize") continue;
        const all = searchParams.getAll(k);
        filters[k] = all.length > 1 ? all : all[0];
      }
      try {
        cacheKeyInput = {
          userId: signedInUserId, profileVersion: fnv1aHex(JSON.stringify(answers)), filters, poolVersion: rankingPoolVersion,
          scoreRevision: `${MATCH_SCORE_VERSION}.${isPro ? "p" : "f"}`, salaryAudience: isPro ? "pro" : "free",
          ladderConfigVersion: ladderConfigVersion(),
        };
        // Bounded by the request ceiling too: a Redis read with no timeout is the same class of stall as a query
        // with no timeout, and this one runs before the pool, so nothing else would cut it off.
        const cachedRaw = await settleWithin(
          getRedis({ url: getRuntimeEnv("UPSTASH_REDIS_REST_URL", cfEnv), token: getRuntimeEnv("UPSTASH_REDIS_REST_TOKEN", cfEnv) }).get(buildRankedListKey(cacheKeyInput)),
          Math.max(200, responseDeadline - Date.now()),
          null
        );
        const decoded = decodeRankedListValue(cachedRaw);
        // A stored EMPTY list is a miss, not a hit. An empty array passes the contract's shape checks (`[].every(str)` is
        // true), so an entry written before the write-side guard existed - or by any path that still stores zero rows -
        // would otherwise short-circuit the pool for its whole life and answer "no jobs" to a key that has rows.
        if (decoded.state === "present" && valueMatchesKey(cacheKeyInput, decoded.value!).state === "present"
          && decoded.value!.jobIds.length > 0
          && entryFreshness({ computedAt: decoded.value!.scoredAt, ttlSeconds: decoded.value!.ttlSeconds }, new Date().toISOString()).state === "present") {
          cachedIds = decoded.value!.jobIds;
          cachedProvenance = decoded.value!.provenance;
        }
      } catch (cacheErr: any) {
        // An unusable key part (e.g. a pool version with ':') means no cache for this request, never an error.
        log.warn("Ranked-list cache skipped", { error: cacheErr?.message || cacheErr });
        cacheKeyInput = null;
      }
    }
    // Guest continuation-page fix (owner report 6 Dec): without this, every guest page re-ran the full
    // 1000-row pool query plus the full ranking and cap, then sliced one page out. Guests have no
    // requester-dependent ranking inputs, so the composed id order is cacheable per filter signature.
    // Tier/continuation pools compose beyond the ranked list, so those flags bypass this cache.
    // Test runs keep the historical per-request path unless a test opts the cache in explicitly
    // (same pattern as __CAREERMONKE_LEGACY_JOBS_SERVICE in jobs/service.ts).
    // Hit: fetch only this page's rows by id, under the same visibility/active filters, in the cached order.
    const fetchCachedPage = async (ids: string[]) => {
      if (ids.length === 0) return { data: [] as any[], error: null };
      let q = feedSource().select(selectCols).or(VISIBLE_SOURCE_FILTER).eq("status", "active");
      q = applyJobFunctionDirect(q);
      if (hasServiceKey) q = q.eq("is_active", true);
      const { data, error: pageError } = await q.in("id", ids);
      const byId = new Map<string, any>((data || []).map((r: any) => [r.id, r]));
      return { data: ids.filter((id) => byId.has(id)).map((id) => byId.get(id)), error: pageError };
    };

    timing.begin("db");
    // Pool-query watchdog (owner report 6 Dec): the personalized pool (relevance pre-filter plus
    // saved-country superset) can run far past any usable wait, and a request that never resolves
    // leaves the feed on skeletons. Over budget, fail loud as a retryable degraded (503) - the
    // client already maps that to its error state with Retry. The underlying query is left to
    // finish server-side; only the response stops waiting.
    // One shared query deadline for the strict pool AND every continuation re-query (QA, owner P0 6 Dec):
    // the tier/continuation widening queries ran unbudgeted, so a slow profile paid the pool cost 2-3
    // times in series and the client aborted at ~14-20s. Every pool query (strict included) gets only
    // the time left in this budget; on expiry we serve what was fetched, or the plain pool, with
    // x-cm-degraded: pool-timeout - never a 5xx for a slow query.
    // The clamp (21 Dec). This was a typed 8,000 against a 6,500 deadline, so the query timer could never fire before
    // the wrapper answered for it: measured on build 7eb675f77fb2, a Free read spent 6,092ms of a 6,500 deadline and
    // fell back to the deadline answer holding rows it had already found. The budget is now the request's own deadline
    // minus the assembly margin this handler already reserves (300ms, line 223), so it expires while there is still
    // time to answer with what it has, and an override of the deadline moves it with it. A configured
    // RECOMMENDED_QUERY_BUDGET_MS is clamped DOWN to that ceiling rather than honoured: an override that outlives the
    // deadline is the same defect from a different origin. Tests that set it lower than the ceiling are unaffected -
    // that is how the timeout paths are reached.
    // Env override is for tests (slow-mock budget assertions); prod never sets it.
    const QUERY_BUDGET_CEILING_MS = Math.max(500, deadlineMs - RESPONSE_ASSEMBLY_MARGIN_MS);
    const TOTAL_QUERY_BUDGET_MS = Math.max(500, Math.min(
      parseInt(getRuntimeEnv("RECOMMENDED_QUERY_BUDGET_MS", cfEnv) || "8000", 10) || 8000,
      QUERY_BUDGET_CEILING_MS,
    ));
    // Reserve the tail of the budget for the windowed last resort. Without it the tiers can spend the whole budget
    // and the request ends as 200-with-nothing (measured 10 Dec: 8.7s and 9.1s, {"jobs":[],"degraded":"pool-timeout"})
    // when one cheap recent-slice query would have filled the page.
    const FALLBACK_RESERVE_MS = Math.min(2500, Math.floor(TOTAL_QUERY_BUDGET_MS / 3));
    // The degraded fallback's posted_at ladder, narrowest last. Every rung carries the full strict filter set; only
    // the window moves, so a degraded page can never show a row that contradicts the chips. Narrowing the window is a
    // real plan change rather than a clause the planner ignores: the pool orders by posted_at DESC and
    // idx_jobs_active_posted_at_desc indexes exactly that (posted_at DESC WHERE is_active), so a rung is an index
    // range scan that stops as soon as it has its rows. Measured on the same table and filters: country=US +
    // jobType=full-time went 8163ms with no floor to 1696ms at a 3-day floor, and level=intern,entry + full-time
    // 16533ms to 1685ms. A day holds roughly 50 and 40 rows for those two combinations.
    const ADAPTIVE_FALLBACK_WINDOW_DAYS = [7, 2, 1] as const;
    const TIER_BUDGET_MS = TOTAL_QUERY_BUDGET_MS - FALLBACK_RESERVE_MS;
    // One rung's own ceiling. A wave of three can then cost at most this much, so a hanging rung leaves the strict
    // page, the response deadline and the fallback reserve intact (owner, 13 Dec: a widened row is a bonus, never a
    // reason to lose the rows already in hand).
    const TIER_QUERY_CAP_MS = Math.min(2500, Math.max(600, Math.floor(TIER_BUDGET_MS / 2)));
    // The floor a rung read is never given less than (owner, 17 Dec, via main). It used to be 400ms, which bought a
    // guaranteed failure: a rung read is `category NOT IN (...) AND posted_at < <deep anchor> ORDER BY posted_at DESC`,
    // its cost is set by how rare the complement is under the ordering, and at 5,400 rows deep the live walk's rung read
    // could not answer inside the tier deadline - so the 400ms floor fired, the page served nothing, and the reader got
    // "Couldn't load more jobs" 5,500 rows in. The floor scales with the request budget like every other stage's.
    const RUNG_READ_FLOOR_MS = Math.min(1500, Math.floor(TOTAL_QUERY_BUDGET_MS / 4));
    // How far a page may walk once a rung has already served something (25 Dec 2026). Two extra rungs, and a wall-clock
    // gate well inside the response budget: the walk stops on whichever comes first. Worst case is two extra PostgREST
    // round trips and at most this many milliseconds of extra wait, for the readers whose first serving rung returned
    // fewer rows than a page - narrow roles plus a wide band is the case that found it. A page the strict read fills
    // never enters the walk at all.
    const SHORT_PAGE_EXTRA_RUNGS = 2;
    const SHORT_PAGE_WALK_BUDGET_MS = 900;
    const CONTINUATION_QUERY_FLOOR_MS = Math.min(1500, Math.floor(TOTAL_QUERY_BUDGET_MS / 4)); // scales with the test override
    // The posting-body hydrate (row 334): a primary-key lookup per page, but supabase-js carries no timeout, so it is
    // bounded like the reads around it. The floor keeps a spent budget from skipping the read outright on a page that
    // is still being served; the cap keeps a stalled table from spending the page's whole allowance.
    const DESCRIPTION_READ_FLOOR_MS = 250;
    const DESCRIPTION_READ_CAP_MS = Math.min(1200, Math.floor(TOTAL_QUERY_BUDGET_MS / 4));
    // Strict pool stops waiting at 4s (QA: a plain call is ~3.6s) so the plain-pool fallback still has
    // budget left; a strict pool at/over this also skips tier widening entirely.
    const DESCRIPTION_SEARCH_BUDGET_MS = 3500;
    // The strict cap (21 Dec). It now applies to EVERY strict read, the filtered-db-paging path included: that path
    // used to be raced against nothing at all (`dbPaging ? undefined : STRICT_SLOW_MS`), so a filtered request - the
    // class a reader produces the moment they touch the filter bar - was bounded only by the 6,500ms deadline. Measured
    // on a reader's SF query: 3 of 12 reads carried no `pool` and no `poolcache` mark at all, which can only mean the
    // pool was still in flight when the deadline fired; the nine that answered settled at 3.4s. Every read either has
    // a bound or is the bound.
    // The strict cap (21 Dec). It was 1,800, chosen on 15 Dec when the arms ran 758-1,262ms; on 21 Dec the same arms
    // run 2,570-3,345ms and a filtered read on this table completes at up to 3,400ms, so 1,800 was abandoning reads
    // that were about to answer, and the ladder then paid the arms plus a second full read - four to five seconds of
    // work to avoid waiting two. Measured the same minute: one four-filter request settled at pool 921-1,388ms in
    // three reads and capped in four others, so the cap sat inside the read's own variance.
    //
    // A CEILING, not a subtraction (21 Dec, live regression). The cap was derived as "what is left of the tier budget
    // after the continuation floor", on the reasoning that a cap equal to the tier budget would starve the continuation
    // read that fills a short fallback page. That reasoning double-counted the reserve: the continuation read is paid
    // from FALLBACK_RESERVE_MS, which is already OUTSIDE the tier budget, so subtracting the floor again took it from
    // the pool instead. With the clamp in place the arithmetic went:
    //
    //     budget 6,200 -> reserve 2,066 -> tier 4,134 -> floor 1,500 -> cap min(3,500, 4,134, 4,134 - 1,500) = 2,634
    //
    // so the 3,500 ceiling never applied, and a filtered reader read that measures 2,638-2,640ms against a 2,634ms cap
    // capped on time and just under what the query needs: twelve reads of one live page came back
    // continuation-timeout with ONE row where the same twelve had served 25 rows before the clamp. The cap fired below
    // the pool it was raised to clear.
    //
    // The invariant the numbers have to satisfy, which this derivation now satisfies and the subtraction did not:
    //   cap <= tier budget            (a read cannot outlive the tier it belongs to)
    //   cap + reserve <= budget       (the fallback answer is always affordable: 3,500 + 2,066 = 5,566 <= 6,200)
    //   cap >= the pool class needs   (3,500 >= the 3,400ms measured for a filtered read on this table)
    // The continuation floor needs no term here: it is spent from the reserve, which is the money left over after the
    // cap has already been paid.
    // The ceiling IS the tier budget (21 Dec, second live measurement). A typed 3,500 sat exactly on the line: the SF
    // query needs 3,430-3,505ms, so the cap fired inside its own variance and 7 of 12 reads came back with no rows.
    // Nothing above the tier budget is allowed - cap + reserve must stay inside the request budget, and with the tier
    // budget as the cap that sum is exactly 4,134 + 2,066 = 6,200. An explicit RECOMMENDED_STRICT_CAP_MS still clamps
    // down for tests; it can no longer raise the cap above the tier.
    const STRICT_CAP_CEILING_MS = Math.max(400, parseInt(getRuntimeEnv("RECOMMENDED_STRICT_CAP_MS", cfEnv) || String(TIER_BUDGET_MS), 10) || TIER_BUDGET_MS);
    const STRICT_SLOW_MS = strictCapMs({ ceilingMs: STRICT_CAP_CEILING_MS, tierBudgetMs: TIER_BUDGET_MS });
    /**
     * How long the pool's two arms wait for each other once one of them has answered (22 Dec).
     *
     * Long enough that a pool whose second arm is merely a little slower is still complete, short enough to leave room under
     * the 4,134ms cap to compose and send the page. Measured the same minute: the guest read of New York is 936ms and of San
     * Francisco 1,099ms; the Pro read of the same two is 3,962ms and 4,134ms - the cap - ending in a 503 with zero rows.
     */
    const ARM_HEDGE_MS = 1500;
    // The last resort before an empty page gets its own small budget: the pool budget is already spent by the time
    // it runs, so it cannot borrow from a deadline that has passed.
    const CHEAP_FALLBACK_BUDGET_MS = Math.min(2500, Math.max(800, Math.floor(TOTAL_QUERY_BUDGET_MS / 4)));
    // The last resort runs after three reads have already failed, so its slice is deliberately smaller: a last resort
    // that misses the response deadline is the 503 it was meant to prevent.
    const LAST_RESORT_BUDGET_MS = Math.min(CHEAP_FALLBACK_BUDGET_MS, 900);
    // Owner, 18 Dec (via main): the indexed probe gets a budget of its own, and it is only started when the request can
    // pay for it. It used to be CHEAP_FALLBACK_BUDGET_MS through cappedBy, and cappedBy refuses to shorten a stage when
    // less than CONTINUATION_QUERY_FLOOR_MS of room is left - so on a loaded machine the probe kept a 2,000ms budget the
    // request did not have, ran past the response deadline, and the wrapper answered with the deadline page while the
    // probe's rows were thrown away. Work already done and already paid for, discarded.
    //
    // The number is chosen from the read's shape, not measured: no probe sample exists. The probe asks for
    // pageSize + 2 rows (26 by default) through indexes - the partial btree on remote_scope, the partial btree on
    // country_code, the GIN trigram on location - ordered by posted_at DESC, which idx_jobs_active_posted_at_desc
    // serves. The route's rung reads, which carry the FULL eligibility predicate and a date floor, measured
    // 1,696-1,685ms; the subset probe asks for far less. 1,200ms sits above the 800ms floor CHEAP_FALLBACK_BUDGET_MS
    // can shrink to and below the 2,000ms it gets by default, so a normal request gives the probe its own budget
    // instead of a share of the total. The clamp is for the test override, where TOTAL_QUERY_BUDGET_MS is deliberately
    // smaller than any real request; it is not a derivation from the total.
    const PROBE_BUDGET_MS = Math.min(1200, Math.max(600, Math.floor(TOTAL_QUERY_BUDGET_MS / 4)));
    // The cheap read's one retry after an ERROR (25 Dec 2026). It is not a second budget: the retry stops
    // CHEAP_RETRY_SEND_RESERVE_MS short of the request ceiling, so it can never turn the answer into a deadline page,
    // and it is skipped when less than CHEAP_RETRY_MIN_MS is left to ask in. 400 is the same floor the tier uses as its
    // absolute minimum, and it is deliberately not the 1,500ms continuation floor - by the time this runs the request
    // has already spent its budget, which is exactly why the larger floor would refuse it.
    const CHEAP_RETRY_SEND_RESERVE_MS = 300;
    const CHEAP_RETRY_MIN_MS = 400;
    // What a full pool still costs once it is in hand (row 187): 630-730ms measured. The send margin is already outside.
    const LATE_POOL_COMPOSE_MS = 750;
    // A ceiling only ever shortens a stage that still has room to run. When less than a stage's own floor is left,
    // the stage keeps its own budget: the wrapper's expiry path answers that request, and turning the wait into an
    // instant timeout would race it to a 503 instead of the page of real cards it serves.
    const cappedBy = (ownDeadline: number, reserveMs = 0) => {
      const ceiling = responseDeadline - reserveMs;
      return ceiling - Date.now() >= CONTINUATION_QUERY_FLOOR_MS ? Math.min(ownDeadline, ceiling) : ownDeadline;
    };
    // Both pool deadlines are capped by the request ceiling as well as by their own budget. Whichever is sooner wins,
    // so a stage cannot spend time the reader's deadline has already used up - and the cheap read keeps its slice
    // under the ceiling instead of being starved by a pool that used all of it.
    const queryDeadline = cappedBy(Date.now() + TOTAL_QUERY_BUDGET_MS, CHEAP_FALLBACK_BUDGET_MS);
    // Tiers stop here; the remainder belongs to the windowed last resort, then to the cheap read.
    const tierDeadline = cappedBy(Date.now() + TIER_BUDGET_MS);
    /**
     * The header value: the full split for a resolved reader, one coarse number for anyone else.
     *
     * The span this closes is the BUILDER, not the request: it starts at `strictStart`, after the pre-pool group,
     * and ends when the response has been built. It used to be published as `total`, which read as the request's
     * own cost and was quoted that way - a cached answer showed `total 300ms` while the request took 720ms. A
     * resolved reader now gets `builder`, and the nesting is stated once in lib/observability/serverTiming.ts.
     * The unresolved-identity path keeps the single `total` mark, because for that reader it is the whole handler
     * and other things already read it.
     */
    //
    // 18 Dec (owner): stage marks for the DEGRADED shape, which is an anonymous request - exactly the reader the
    // resolved-reader gate above excludes. Every value is a real elapsed time measured with Date.now() at the two
    // ends; none is derived.
    //
    // AND the caller asks for them. Owner, 18 Dec, through main: an anonymous reader gets one number, so the marks
    // are not on by default for anyone - they are on for a caller that sends `x-cm-timing: full`. A header rather than
    // a query param because it does not land in logs or in a shared link, and a measuring client already controls its
    // headers. It reveals phase names and durations to whoever sends it, which is what a resolved reader already sees
    // and nothing more. Absent, this route behaves exactly as it did before the marks existed.
    // Decided up front (see marksRequested above the auth block) and switched on only once the identity is confirmed.
    // A guest keeps the one coarse total, and so does a request whose auth has not answered yet.
    const stageMarksOn = marks.on;
    // Recorded on the collector as well: the wrapper builds the expiry response and needs the same decision, and
    // recomputing it there would mean passing the request and the CF env into a function that should not have them.
    const stageMarks: string[] = marks.stage;
    // An explicit counter, not a count of the marks already pushed. Each rung emits two marks - its duration and its
    // settled/abandoned marker - so counting them made the header read rung1, rung3, rung5, which looks like rungs were
    // skipped in the one place a reader goes to find out whether any were.
    let rungsSeen = 0;
    const markStage = (name: string, fromMs: number) => {
      if (stageMarksOn) stageMarks.push(`${name};dur=${Math.round(Date.now() - fromMs)}`);
    };
    /**
     * What a pool read brought back, on the mark for that read (20 Dec, main: "what is the strict pool read actually
     * waiting on, if not the query?"). The SQL is 44-115ms and the phase costs 1,800ms; nothing in the response said how
     * many rows or bytes the read moved, so transfer against JS was an inference wearing a number.
     *
     * Cost when the header is absent: nothing. The whole body is behind stageMarksOn, which is false unless the caller
     * sent `x-cm-timing: full` AND the flag is on, so a reader's request does not even allocate the string. When it IS
     * on, the stringify is timed and published as the mark's own dur, so the instrument's cost is visible in the same
     * header it is measuring and can be subtracted rather than assumed small.
     */
    const markPoolShape = (name: string, outcome: { kind: string; result?: any }) => {
      if (!stageMarksOn) return;
      const data = Array.isArray(outcome?.result?.data) ? outcome.result.data : null;
      const rows = data ? data.length : 0;
      const shapeStart = Date.now();
      let bytes = 0;
      if (data) { try { bytes = JSON.stringify(data).length; } catch { bytes = -1; } }
      stageMarks.push(`${name}shape;dur=${Date.now() - shapeStart};desc="rows=${rows},bytes=${bytes},kind=${outcome?.kind ?? "unknown"}"`);
    };
    // From the handler's first line to the builder: everything the request spent before the pool work starts, which
    // is where a session read and any client construction live. Real elapsed, measured at both ends.
    markStage("prebuilder", handlerStart);
    const timingHeaderValue = (builderMs: number) =>
      timingReader
        // A resolved reader got server timing and the builder and nothing else, so the stage marks - and the pool shape
        // with them - never reached the path they were built to measure: a signed-in request that asked for
        // `x-cm-timing: full` was answered without a `poolshape` mark. The marks stay opt-in (header and flag, the same
        // gate as everywhere else), and a reader that does not send the header sees exactly what it saw before.
        ? [...serverTiming, `builder;dur=${Math.round(builderMs)}`, ...(stageMarksOn ? stageMarks : []), ...(stageMarksOn && servedColo ? [`colo;desc="${servedColo}"`] : []), ...timingReasons].join(", ")
        : stageMarksOn
          ? [`total;dur=${Math.round(builderMs)}`, ...serverTiming, ...stageMarks, ...(servedColo ? [`colo;desc="${servedColo}"`] : []), ...timingReasons].join(", ")
          : [`total;dur=${Math.round(builderMs)}`, ...timingReasons].join(", ");
    // Every site below reads this one value, so no site can disagree with another about how big the pool is.
    const poolRowCount = poolRowsFromEnv(getRuntimeEnv("RECOMMENDED_POOL_ROWS", cfEnv));
    let poolDegraded = false;
    // Whether this request's degradation happened here or was inherited from a cached degraded pool (owner, 17 Dec).
    // A cached serve runs no query: it reads the entry an earlier request wrote after it really timed out, so the
    // reason is that request's. The answer states which, in a header of its own rather than in Server-Timing, because
    // Server-Timing is coarse for a reader whose session did not resolve and the report has to work for that reader
    // too. `fresh` is the default for any reason this request decided, so only the cached serve sets anything.
    let degradedSource: "cache" | "fresh" | null = null;
    // Owner, 11 Dec: which path served the rows, or null for a healthy answer. This is the value the response
    // repeats in `degraded` and in x-cm-degraded, so how often each fallback runs is measurable from logs.
    let degradedReason: string | null = null;
    // Owner, 11 Dec: a request that lost the pool race still has to put cards on the page. This is the cheapest
    // query this route can make: the same visibility/active predicate, the category's own rows (never a title
    // ILIKE, which is what runs long), newest first, one page, no fan-out, no ranking inputs. It is a plain
    // recent-jobs read on purpose - a degraded page of real jobs beats an empty page that reads as "no jobs".
    const cheapCategoryValues = (() => {
      const slug = sanitizeSearchQuery(categoryParam).toLowerCase().trim();
      return slug && slug !== "all" ? expandCategoryFilter([slug]).filter((c) => /^[a-z0-9-]+$/.test(c)) : [];
    })();
    let cheapCarries: string[] = [];
    const buildCheapRecentQuery = (withCategory: boolean, eligibilityFilter?: string) => {
      // The plan, not a list of ifs: which of the reader's filters this read carries, and in what order, is decided
      // in readerClauses.ts and recorded there (cheap: seniority, work model and date are dropped and named). The
      // clauses themselves still come from the shared builders, so the assembled query is unchanged.
      const cheapPlan = readerClausePlan("cheap", {
        eligibility: eligibilityFilter ? (q: any) => q.or(eligibilityFilter) : undefined,
        category: withCategory && cheapCategoryValues.length > 0 ? (q: any) => q.in("category", cheapCategoryValues) : undefined,
        salary: hasServiceKey && parseInt(strictFilters.salaryMin || "", 10) > 0
          ? (q: any) => applySalaryMin(q, salaryMinToUsdYearly(parseInt(strictFilters.salaryMin || "0", 10), floorCurrencyOf()), salaryMinNormalizedEnabled(getRuntimeEnv(SALARY_MIN_NORMALIZED_FLAG, cfEnv)))
          : undefined,
        job_type: jobTypeOrClause(strictFilters.jobType) ? (q: any) => q.or(jobTypeOrClause(strictFilters.jobType) as string) : undefined,
        location: strictFilters.location ? (q: any) => applyLocationPoolFilter(q, strictFilters.location) : undefined,
      });
      cheapCarries = cheapPlan.steps.map((step) => (step.filter === "location" ? "place" : step.filter));
      let query = asBackupRead(() => applyJobFunctionDirect(feedSource().select(selectCols).or(VISIBLE_SOURCE_FILTER).eq("status", "active")));
      // is_active is not a reader filter, and it must NOT ride in a reader clause slot (25 Dec 2026): it used to be
      // inserted before the category step, and `applyReaderClauses` only runs an insert when its step is in the plan - so
      // a reader with no category pick silently lost the predicate. Without it, every posted_at-ordered index is
      // unusable (they are all partial on is_active) and this read becomes a seq scan: measured live, 752,168 rows,
      // 281,855 buffers, 15.3s, against an index scan at total cost 253.48 where the scan costs 312,849.05.
      if (hasServiceKey) query = query.eq("is_active", true);
      query = applyReaderClauses(query, cheapPlan);
      // The reader's own country, on the read that stands in for the pool (28 Dec 2026). The pool bounds to the country
      // the request names (:1662-1682); this read carried the reader's SAVED eligibility and never the request's
      // country, so a country-named request served by the fallback returned other countries' rows with nothing on the
      // page saying the country had not been honoured. The clause is built by the same two functions the pool uses, so
      // the two reads cannot drift apart again.
      // The country the REQUEST names, not `strictFilters.countryCode`: the client sends `countryCode`
      // (service.ts:935/938) and `strictFilters.countryCode` is built from `country_code` alone (:1213 -> :1396), so
      // keying on it made this clause correct for a form no client sends and dead for the one they do. `queryCountryCode`
      // (:1082) is the request's own value; `answers.countryCode` would also carry the reader's SAVED country, and
      // bounding a fallback read by a saved preference is a different change from honouring a filter they set.
      const cheapCountry = queryCountryCode || guestCountry;
      if (cheapCountry && cheapCountry.trim() && cheapCountry.toLowerCase() !== "all" && !isExplicitClear(cheapCountry)) {
        const rawCountry = sanitizeSearchQuery(cheapCountry).trim();
        if (rawCountry) {
          const resolvedCodes = normalizeEligibleCountries([rawCountry]).codes;
          const picked = explicitCountryConstraint(
            resolvedCodes,
            rawCountry,
            countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) })
          );
          query = picked.kind === "or" ? query.or(picked.expr) : query.eq("country_code", picked.code);
        }
      }
      // The years band is CARRIED here (25 Dec 2026). This read is the one the reader actually hits: a pool timeout sets
      // degradedReason = "pool-timeout-fallback" from these rows, not from cheapDegradedResponse, which only runs when the
      // whole handler expires. Its plan carries category, salary, job type and location, and the band was not in it - so a
      // 0-1 request answered with 6+ and 5+ rows marked only `slow_search`, whose meaning is "no filter gave way". The
      // band is a clause this read can carry, so it carries it, and the page names it if the rows come back short.
      const cheapYearsBands = experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))
        ? yearsBandsOrExpression(parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)))
        : null;
      if (cheapYearsBands) query = query.or(cheapYearsBands);
      // The reader's location, applied to the QUERY, exactly as the deadline fallback applies it to its own read
      // (deadlineFallback.ts:355). Without it this read returns the newest rows in the corpus, the JS location filter
      // then removes every one of them, and the "a degraded answer with no rows is a failure" check at the response
      // assembly answers 503 - the "Couldn't load jobs" panel. Measured live on build 1145c67a5, twelve cold San
      // Francisco reads: eleven served 25 rows, one answered 503 pool-timeout-empty, and which one you got depended only
      // on whether the pool budget or the request deadline expired first. The deadline fallback filters in the query;
      // this read filtered at the far end of the pipe, where the rows it had already paid for were all thrown away.
      // NOT the eligibility predicate. It was added here on 13 Dec to stop a degraded page being emptied by the
      // in-memory filter, and it made the cheapest read in the route a scan: eligibilityOrFilter is a set of
      // leading-wildcard ILIKE clauses that no btree index can serve, so a timed-out Pro request paid a second
      // multi-second query on top of the first. Measured on 41e8b59a: Pro p50 8681ms, 7 of 8 concurrent at the
      // deadline, guest unchanged at 860ms. The empty page is answered honestly by the 503 at the response assembly
      // instead; this read stays the indexed newest-rows query it was.
      // The window the reader asked for, plus one probe row. This used to be `.limit(pageSize)` from the start of
      // the table, and the page assembly then sliced `from..to + 1` out of those rows: every degraded request past
      // the first page sliced an empty range and answered 200 with no jobs and `hasNextPage: false` while the
      // corpus sat behind it (issue #2148, measured live 13 Dec).
      return query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).range(from, to + 1);
    };

    /**
     * The filters the reader set and the cheap read dropped, from the two queries themselves: what the strict pool asks
     * for and the cheap read does not. Nothing is sent. The eligibility rule and the saved countries are left out: they
     * are applied to the returned rows, so they do not give way.
     */
    const droppedByCheapRead = (): Relaxation[] | null => {
      try {
        const strictClauses = (filters: typeof strictFilters) => readClauses(() => buildPoolQuery(
          answers, true, false, undefined, filters, false, undefined, undefined, { ...poolIntent, savedCountryCodes: [], relevanceOrClause: null },
          false, undefined, false, true,
        ));
        const strict = strictClauses(strictFilters);
        const without = (off: Partial<typeof strictFilters>) => {
          const rest = strictClauses({ ...strictFilters, ...off });
          return strict.filter((clause) => !rest.includes(clause));
        };
        const noList = { ...feedConstraints, excludedTitles: [], includedCompanies: [], excludedCompanies: [] };
        return droppedFilters(strict, readClauses(() => buildCheapRecentQuery(true)), cheapCarries, {
          // First: its cutoff is a clock time, so each list below can hold it too.
          date: without({ date: "" }),
          category: without({ category: "" }),
          job_type: without({ jobType: "" }),
          seniority: without({ level: "", experience: "" }),
          place: without({ location: "" }),
          work_model: without({ workModel: "", remoteOnly: false }),
          other_countries: without({ countryCode: "" }),
          salary: without({ salaryMin: "" }),
          required_years: clausesOf((db) => applyRequiredYears(db, requiredYears)),
          search: strict.filter((clause) => /^i?(or|like)\(\["title[.i"]/.test(clause)),
          excluded_titles: clausesOf((db) => applyFeedConstraints(db, { ...noList, excludedTitles: feedConstraints.excludedTitles })),
          included_companies: clausesOf((db) => applyFeedConstraints(db, { ...noList, includedCompanies: feedConstraints.includedCompanies })),
          excluded_companies: clausesOf((db) => applyFeedConstraints(db, { ...noList, excludedCompanies: feedConstraints.excludedCompanies })),
          job_function: jobFunctionBackup ? strict.filter((clause) => clause.startsWith("rpc(")) : [],
          industry: industryActive ? strict.filter((clause) => clause.startsWith("rpc(")) : [],
          job_exclusions: preferenceExclusionsActive(prefExclusions) ? clausesOf((db) => applyPreferenceExclusions(db, prefExclusions)) : [],
        }) as Relaxation[];
      } catch (err) {
        // The page is worth more than its labels. Null says "not known", so the rows are still never strict.
        log.error("Could not name the filters the cheap read dropped", { error: err });
        return null;
      }
    };

    /**
     * The last read this route has: the newest rows in the reader's own country, with every other filter dropped.
     *
     * Owner, 21 Dec 2026, via main: "a reader must never get an error page on the feed." It keeps the two things that
     * cannot give way - the visibility rule and the reader's country - and gives up category, level, work model,
     * salary, posted date and the eligibility predicate, which is the widening the ladder already performs. It exists
     * because the cheap read is corpus-wide: for a reader whose newest rows are all outside their own country, the
     * cheap read answers, the JS filters remove every row, and the page composes to zero - measured live in New York,
     * build ff4de768, `cheap;dur=1550` with `poolshape;desc="rows=0,bytes=0,kind=timeout"`.
     */
    const readCountryBoundedNewest = async () => {
      let q = asBackupRead(() => applyJobFunctionDirect(feedSource().select(selectCols).or(VISIBLE_SOURCE_FILTER).eq("status", "active")));
      if (hasServiceKey) q = q.eq("is_active", true);
      if (eligibilityCodes.length > 0) q = q.in("country_code", eligibilityCodes);
      // The category stays. A page headed "Engineering & Software" filled with another category's rows is the same
      // lie as US rows for an India reader, and worse, because the category is a heading the page asserts (main,
      // 21 Dec, on cell 2). Everything else the reader set gives way; the country and the category do not.
      if (cheapCategoryValues.length > 0) q = q.in("category", cheapCategoryValues);
      return withQueryBudget(
        q.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).range(0, pageSize),
        LAST_RESORT_BUDGET_MS,
        cappedBy(Date.now() + LAST_RESORT_BUDGET_MS),
        undefined,
        // Its own floor: the default 1,500ms floor is above this read's 900ms, so the read was refused before it started.
        CHEAP_RETRY_MIN_MS,
      );
    };
    /** The reader's own filters that the read above drops, by name. A read that widens names what it widened. */
    const droppedByCountryRead = (servedRows: readonly any[] = []): Relaxation[] => {
      const rawCountry = (strictFilters.countryCode || "").trim();
      const requestedCodes = rawCountry && rawCountry.toLowerCase() !== "all"
        ? normalizeEligibleCountries([sanitizeSearchQuery(rawCountry).trim()]).codes.map((c) => c.toUpperCase())
        : [];
      const outsideRequestedCountry = requestedCodes.length > 0 && servedRows.some((row) => {
        const code = typeof row?.country_code === "string" ? row.country_code.trim().toUpperCase() : "";
        return !code || !requestedCodes.includes(code);
      });
      return Object.entries({
        job_type: jobTypeOrClause(strictFilters.jobType),
        experience: experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv)) && parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)).length > 0,
        seniority: buildExperienceLevelOrClause(strictFilters.level) || experienceStrictTree(strictFilters.experience),
        place: strictFilters.location.trim() && strictFilters.location.toLowerCase() !== "all",
        work_model: strictFilters.remoteOnly || workModelOrClause(strictFilters.workModel),
        other_countries: outsideRequestedCountry,
        salary: salaryFloorActive,
        date: datePostedCutoff(strictFilters.date),
        required_years: isRequiredYearsRangeActive(requiredYears),
        search: sanitizeSearchQuery(searchParam).trim(),
        source_type: parseSourceTypeParam(sourceTypeParam).kind === "ok",
        company: companyFilterAllowed(isPro) && companyParam.toLowerCase() !== "all" && sanitizeSearchQuery(companyParam).trim(),
        included_companies: feedConstraints.includedCompanies.length,
        excluded_companies: feedConstraints.excludedCompanies.length,
        excluded_titles: feedConstraints.excludedTitles.length,
        job_function: jobFunctionBackup,
        industry: industryActive,
        job_exclusions: preferenceExclusionsActive(prefExclusions),
      }).filter(([, set]) => Boolean(set)).map(([name]) => name as Relaxation);
    };
    let fallbackWindowDays: number | null = null;
    // The budget timer, behind a seam that only a test can reach. A request cannot inject it - it is a symbol on
    // globalThis, set by the test harness before it calls the handler and removed after - so production behaviour is
    // unchanged when nothing is injected. It exists because a test that raced this timer against a loaded CI shard
    // measured the shard: three PRs (#2334, #2335, #2345) went red at 4.05s on the same assertion that passed at
    // 4.02s locally. With the seam the test decides when a budget expires, so it asserts which path ran, not a
    // duration.
    // The budget race, with its timer acquired and released in this one function - which is what the repo's
    // lifecycle-cleanup policy requires to see the pairing, and what a handle stored for a `finally` in the caller does
    // not give it. The test seam replaces the whole race rather than the timer, so no production code path is shaped
    // around a test: a harness installs the symbol before calling the handler and removes it afterwards, and with it
    // absent this runs the real setTimeout/clearTimeout.
    const QUERY_BUDGET_RACE = Symbol.for("careermonke.queryBudgetRace");
    const raceWithBudget = async <T>(work: Promise<T>, ms: number, onTimeout: T): Promise<T> => {
      const hook = (globalThis as any)[QUERY_BUDGET_RACE];
      if (typeof hook === "function") return hook(work, ms, onTimeout) as Promise<T>;
      let fire: () => void = () => {};
      const timeout = new Promise<T>((resolve) => { fire = () => resolve(onTimeout); });
      const handle = setTimeout(fire, ms);
      try {
        return await Promise.race([work, timeout]);
      } finally {
        clearTimeout(handle);
      }
    };
    // The floor a read is refused under, per call site (25 Dec 2026). The default is the continuation floor, which is
    // what every ordinary stage uses. A LAST-DITCH read is the exception: the cheap read's retry exists for the case
    // where the cheap read itself ERRORED, and at that point the request has already spent its budget, so the room left
    // is by definition under the 1,500ms continuation floor. Applying that floor there did not make the retry safe, it
    // made it impossible: the guard returned timeout without issuing the query, so the retry could never run in the one
    // case it was written for. A caller that has nowhere else to go passes its own smaller floor.
    const withQueryBudget = async (q: any, capMs?: number, deadline = tierDeadline, outerSignal?: AbortSignal, floorMs = CONTINUATION_QUERY_FLOOR_MS): Promise<{ kind: "ok"; result: any } | { kind: "timeout"; refused?: boolean }> => {
      const remaining = deadline - Date.now();
      if (remaining < floorMs) {
        // The read is refused, not attempted: nothing was consulted about the corpus, so no answer below may claim the
        // corpus is empty on the strength of the reads that did run (28 Dec 2026).
        aReadWasRefused = true;
        // Named on the way out (28 Dec 2026, row 543): a caller that marks what a read did cannot tell "issued and cut
        // off" from "never issued" otherwise, and they are different facts about the corpus.
        return { kind: "timeout", refused: true };
      }
      const budget = capMs !== undefined ? Math.min(remaining, capMs) : remaining;
      const askedAt = Date.now();
      // Owner, 19 Dec 2026, on the feed that took 3.5-6.2s while the database answered in 130ms: a read the budget
      // gives up on used to keep running. The retry that follows then competed with it for the same connection pool,
      // so a timeout cost MORE than the read it abandoned - the opposite of what a budget is for. The read is now
      // aborted when the budget wins: supabase-js carries the signal on the builder, so the request is cancelled at
      // the server rather than left to finish into a result nobody reads.
      const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
      // A caller that brings its own signal (the plain-pool hedge, which the strict winner has to cancel) needs it to
      // reach the request too, and the builder keeps only the last signal it is handed. So the two are combined here:
      // either abort cancels the read, and the caller's listener is removed when this call returns.
      const forwardAbort = outerSignal && controller ? () => controller.abort() : null;
      if (forwardAbort && outerSignal) {
        if (outerSignal.aborted) controller?.abort();
        else outerSignal.addEventListener("abort", forwardAbort, { once: true });
      }
      try {
        const withAbort = controller && typeof (q as any)?.abortSignal === "function" ? (q as any).abortSignal(controller.signal) : q;
        const query = Promise.resolve(withAbort);
        query.catch(() => undefined); // a late rejection after the budget wins must not surface unhandled
        const outcome: { kind: "ok"; result: any } | { kind: "timeout" } = await raceWithBudget<{ kind: "ok"; result: any } | { kind: "timeout" }>(
          // A rejection, or no answer object at all, is an error result: every caller reads `result.error` and moves on.
          query.then(
            (result: any) => ({ kind: "ok" as const, result: result ?? { data: null, error: { message: "no answer" } } }),
            (error: any) => ({ kind: "ok" as const, result: { data: null, error } }),
          ),
          budget,
          { kind: "timeout" } as const,
        );
        if (outcome.kind === "timeout") {
          try { controller?.abort(); } catch { /* an abort that throws has nothing left to cancel */ }
        }
        // One pair per rung, named by the order it ran. `abandoned` is stated rather than inferred: a read the budget
        // gave up on and a read that answered slowly look identical in a duration, and they are different bugs.
        if (stageMarksOn) {
          const rungNo = ++rungsSeen;
          stageMarks.push(`rung${rungNo};dur=${Date.now() - askedAt}`);
          stageMarks.push(`rung${rungNo}${outcome.kind === "timeout" ? "abandoned" : "settled"};dur=0`);
        }
        return outcome;
      } finally {
        if (forwardAbort && outerSignal) outerSignal.removeEventListener("abort", forwardAbort);
      }
    };
    // The read that decides whether the list goes on, behind the same seam as the page-number tail (ladderTailRead),
    // so a test can make exactly this read not answer. A rejection is a read that did not answer - never a 500 and
    // never an end of list: the caller has to treat both the same way, because to the reader they are the same thing.
    // `refused` travels through this seam (28 Dec 2026, row 543): a read the budget floor refused was never issued, and
    // a caller that marks what a read did has to be able to tell that from a read that was sent and lost its race.
    type TerminalOutcome = { kind: "ok"; result: any } | { kind: "timeout"; refused?: boolean };
    const readTerminalRead = async (run: () => Promise<TerminalOutcome>): Promise<TerminalOutcome> => {
      try {
        return await readLadderTail(run);
      } catch {
        return { kind: "timeout" };
      }
    };
    // buildPoolQuery returns a raw PostgrestBuilder: a thenable with ONLY .then (no .catch/.finally).
    // Promise.resolve assimilates it into a real promise so the watchdog paths below are safe.
    const strictStart = Date.now();
    serverTiming.push(`prepool;dur=${strictStart - handlerStart}`);
    // The split of the span above (owner, 16 Dec). Every value is null for a request that resolved no reader, and the
    // header is already narrowed to one coarse total for an anonymous request (timingHeaderValue), so these ride the
    // same resolved-reader gate as every other phase name rather than a second one of their own.
    // `prepoolauth` is the token verification; `prepoolreads` is the group's wall time, and the three entries under it
    // are each read's own round trip inside that group. Whatever is left over - the unbudgeted retries and the display
    // answers - is `prepool` minus these, which is the point of publishing them.
    if (prepoolAuthMs !== null) serverTiming.push(`prepoolauth;dur=${prepoolAuthMs}`);
    if (prepoolReadsMs !== null) serverTiming.push(`prepoolreads;dur=${prepoolReadsMs}`);
    if (prepoolEntitlementMs !== null) serverTiming.push(`prepoolent;dur=${prepoolEntitlementMs}`);
    if (prepoolPrefsMs !== null) serverTiming.push(`prepoolprefs;dur=${prepoolPrefsMs}`);
    if (prepoolResumeMs !== null) serverTiming.push(`prepoolresume;dur=${prepoolResumeMs}`);
    if (prepoolDoorAMs !== null) serverTiming.push(`prepooldoorA;dur=${prepoolDoorAMs}`);
    if (prepoolDoorBMs !== null) serverTiming.push(`prepooldoorB;dur=${prepoolDoorBMs}`);
    // Saved-country superset, read as two ordered arms when the equality rule is on. The country arm is
    // served by jobs_active_country_type_posted_idx in list order and the remote arm by the covering index;
    // the single or() over the same superset has no index for either half and seq-scans the visible table
    // (measured on jobs_public 12 Dec: 873-1613 ms, 642,459 rows removed, for this 1,000-row pool, against
    // 75 ms for the two arms). The arms overlap - a remote job with a saved country code satisfies both -
    // so the merge dedupes by id before it cuts to the pool size. The paged read keeps the or(): its range
    // is one page, not the pool.
    const strictPoolArms = !dbPaging
      ? savedCountriesSplitArms(
          poolIntent.savedCountryCodes,
          countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) })
        )
      : null;
    // withDescription: the non-lean select, used only by the lean-inputs error path to re-read the pool exactly as the
    // flag-off path reads it. Everywhere else it is false, which is what the steady state has always used.
    // Main, 19 Dec: a location filter makes the pool query unaffordable (measured live: 5.0-7.2s and degraded on every
    // sample, against 0.9-1.5s for the same page without it). The eligibility OR is dropped from the query for exactly
    // that read and the window is widened to compensate, so the page still fills after the JS authority filters the
    // rows it was going to filter anyway. Nothing else about the read changes.
    const eligibilityOmitted = omitsEligibilityPrefilter({
      location: strictFilters.location,
      eligibilityActive: isEligibilityActive,
      eligibilityCodeCount: eligibilityCodes.length,
    });
    const eligibilityOverfetch = eligibilityOmitted ? ELIGIBILITY_OVERFETCH_ROWS : 0;
    // How many raw rows the strict pool read asks for. Every cut of those rows uses this one number: a cut at
    // `poolRowCount` threw the overfetch away BEFORE the JS authority ran, so the rows it paid for never stood in for
    // the ineligible ones (1 Jan 2027, live on ded65e382: location=Remote in India, 260 ineligible rows in a pool of at
    // most 500).
    const poolReadRows = poolRowCount + eligibilityOverfetch;
    const startStrictPool = (withDescription = false) => {
      if (!strictPoolArms) {
        const soloStart = Date.now();
        // A read cut off by the strict budget never reaches the .then, so before this a timed-out pool left no trace
        // of which arm was running (measured 14 Dec: seven cut-offs at strict;dur=2754ms and no arm entry at all,
        // which is why the natural cost of the signed-in pool could not be attributed).
        serverTiming.push(`soloArmStart;dur=${soloStart - strictStart}`);
        if (eligibilityOmitted) serverTiming.push(`eligOmitted;overfetch=${eligibilityOverfetch}`);
        return Promise.resolve(buildPoolQuery(answers, dbPaging, withDescription, undefined, strictFilters, false, undefined, undefined, poolIntent, false, undefined, false, eligibilityOmitted, eligibilityOverfetch))
          .then((res: any) => {
            serverTiming.push(`soloArm;dur=${Date.now() - soloStart}`);
            return res;
          });
      }
      // The two-arm path is the shape production actually serves, and it was the one path that dropped the eligibility
      // prefilter without saying so: a live header (27 Dec) carried countryArmStart, remoteArmStart and
      // countryArm;dur=1825 and no eligOmitted at all, while the solo branch below pushed the mark. The mark is the only
      // way anyone proves from outside the process that the prefilter was dropped, so a producer that cannot produce the
      // state makes every claim about it rest on a test. Pushed once at path entry, the same as the solo arm, so a read
      // the strict cap cuts off still says the omission happened.
      if (eligibilityOmitted) serverTiming.push(`eligOmitted;overfetch=${eligibilityOverfetch}`);
      const readArm = (arm: "country" | "remote", postedAfter?: string) => {
        const armStart = Date.now();
        serverTiming.push(`${arm}ArmStart;dur=${armStart - strictStart}`);
        return Promise.resolve(buildPoolQuery(answers, false, withDescription, undefined, strictFilters, false, postedAfter, arm, poolIntent, false, undefined, false, eligibilityOmitted, eligibilityOverfetch))
          .then((res: any) => {
            // One entry per arm: a serial second call shows as two entries instead of hiding inside one total.
            serverTiming.push(`${arm}Arm;dur=${Date.now() - armStart}`);
            return res;
          });
      };
      const armHedgeMs = Number.isFinite(STRICT_SLOW_MS) ? Math.max(400, Math.min(ARM_HEDGE_MS, STRICT_SLOW_MS - 600)) : ARM_HEDGE_MS;
      // The two arms still start together, so a thin market pays exactly what it paid before. What changed (23 Dec) is what
      // the page WAITS for: the pool is cut in list order (posted_at DESC, id DESC), so once the country arm has returned a
      // full pool the remote arm can only contribute rows NEWER than the country arm's oldest row. Reading that bounded arm
      // returns every row that can still enter the pool, and the reader stops paying 1.5s for an unbounded arm whose rows
      // would be cut anyway. Measured cost of the wait: the hedge fires at 1,500ms and the page still spends 2.6-3.3s.
      // 27 Dec 2026, the split country read. Measured live on the production corpus: the country arm with the
      // eligibility prefilter answers in 586ms but the same shape unbounded answered HTTP 500 after 15.3s, because
      // `remote_eligibility.eq.worldwide` (and the country/location ILIKEs beside it) have no index, so the planner
      // cannot drive the read from the country index and walks the table. The prefilter cannot simply be dropped -
      // it is a filter BEFORE the limit, so dropping it fills the window with ineligible rows and evicts eligible
      // ones (measured: 1000 eligible in a 1000-row window with it, 808 without, 192 ids each way). It can be split:
      // on the saved codes the prefilter is a tautology, so those rows are read with no prefilter at all, and only
      // the sentinel codes keep it. Same rows, by construction, and the big half is index-served.
      // The halves come from countries.ts, which returns null when the split would not be a partition (an empty half,
      // or the equality rule off), and the single arm is used then.
      const countrySplit = strictPoolArms && !eligibilityOmitted && isEligibilityActive && eligibilityCodes.length > 0
        ? savedCountriesEligibilityArms(
            poolIntent.savedCountryCodes,
            eligibilityCodes,
            countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) }),
          )
        : null;
      const readCountryArm = (postedAfter?: string) => {
        if (!countrySplit) return readArm("country", postedAfter);
        const armStart = Date.now();
        serverTiming.push(`countryArmStart;dur=${armStart - strictStart}`);
        serverTiming.push(`countrySplit;desc="codes=${countrySplit.codes.join("+")},sentinels=${countrySplit.sentinels.join("+")}"`);
        const readHalf = (arm: "countryCodes" | "countrySentinel") =>
          Promise.resolve(buildPoolQuery(answers, false, withDescription, undefined, strictFilters, false, postedAfter, arm, poolIntent, false, undefined, false, false, 0))
            .catch((err: any) => ({ data: null, error: err }));
        // Both halves are needed: a half that fails would silently drop its rows, which is the one thing this change
        // must not do. The error travels out and the route degrades the way it already does for a failed arm.
        return Promise.all([readHalf("countryCodes"), readHalf("countrySentinel")]).then(([a, b]: any[]) => {
          serverTiming.push(`countryArm;dur=${Date.now() - armStart}`);
          if (a?.error) return { data: null, error: a.error };
          if (b?.error) return { data: null, error: b.error };
          // mergePoolArms restores the list's own order (posted_at DESC NULLS LAST, id DESC) and dedupes, so the
          // merged half-pool is the same ordered list the single read produced, cut to the same bound.
          return { data: mergePoolArms([a?.data || [], b?.data || []], poolRowCount), error: null };
        });
      };
      const countryPromise = readCountryArm();
      // The eager remote read is not awaited on the bounded path, so its rejection has to be observed HERE. Before this
      // change `Promise.all` observed both rejections; without the catch an unhandled rejection throws in Node 22 by
      // default, on the route that 503'd tonight (23 Dec, keeper). The catch turns it into the error object the thin path
      // already handles, so whichever path wins, the failure is reported rather than thrown into nothing.
      const remotePromise = readArm("remote").catch((err: any) => ({ data: null, error: err }));
      const bothArms = countryPromise.then(async (countryRes: any) => {
        const countryRows: any[] = countryRes?.data || [];
        if (countryRes?.error) return { data: null, error: countryRes.error };
        if (countryRows.length >= poolReadRows) {
          const oldest = countryRows[countryRows.length - 1];
          const boundedStart = Date.now();
          const boundedRes: any = await readArm("remote", oldest?.posted_at ?? undefined);
          serverTiming.push(`remoteArmBounded;dur=${Date.now() - strictStart};desc="after=${oldest?.posted_at ?? "null"}"`);
          if (boundedRes?.error) return { data: null, error: boundedRes.error };
          void boundedStart;
          return { data: mergePoolArms([countryRows, boundedRes?.data || []], poolReadRows), error: null };
        }
        // A country arm that does not fill the pool is a thin market: the unbounded remote read is the only way to know
        // whether it has rows at all, and bounding it would silently truncate exactly where a reader notices missing rows.
        const remoteRes: any = await remotePromise;
        if (remoteRes?.error) return { data: null, error: remoteRes.error };
        return { data: mergePoolArms([countryRows, remoteRes?.data || []], poolReadRows), error: null };
      });

      // 22 Dec, live: the response waited for the SLOWER arm, so a paying reader got a 503 with zero rows on New York and San
      // Francisco (Pro 3,962ms and 4,134ms, exactly on the strict cap) while a guest got 25 rows on the same cities in the same
      // minute (936ms and 1,099ms). The hedge is its own read of the faster arm, issued only if the primary is still
      // outstanding at the delay, and it marks a one-arm pool partial. Its contract is pinned directly in
      // src/lib/jobs/__tests__/poolArmHedge.test.ts, where a slow arm can be expressed without teaching the route harness a
      // seam the whole suite would carry.
      return hedgePoolArms({
        primary: bothArms,
        // Both arms, already in flight. The hedge takes whichever answers first once the delay expires rather than
        // reading a named arm again (23 Dec): a fixed arm made the hedge wait for the arm that was slow in that colo and
        // then serve its rows alone, dropping a country arm that may already have answered.
        arms: [countryPromise, remotePromise],
        // mergePoolArms takes ARMS (row[][]) and the hedge hands back one arm's flat rows, so it goes in as a single arm.
        // 22 Dec: passing the flat list made it iterate a row object and throw "(arm || []) is not iterable", which
        // rejected the race and turned the hedge - the fix for a slow pool - into a 500.
        merge: (rows) => mergePoolArms([rows], poolReadRows),
        delayMs: armHedgeMs,
        onHedge: (rows, arm) => serverTiming.push(`armshedge;dur=${Date.now() - strictStart};desc="arm=${arm === 0 ? "country" : "remote"},rows=${rows}"`),
      });
    };
    // Kept, because the strict cap stops the wait and not the read (row 187): the rows can still arrive in time to serve.
    let strictPoolInFlight: Promise<any> | null = null;
    // 30 Dec 2026: the guest city read, served from the `job_pool` copy. Shape, limits and the evidence behind each
    // refusal: src/lib/jobs/jobPoolCityRead.ts. Rung 0 only, by construction: this is the STRICT pool read, and every
    // rung builds its own query through buildPoolQuery with its own filter set, so no widened page can arrive here.
    const POOL_CITY_READ_FLAG = "RECOMMENDED_POOL_CITY_READ";
    const poolCityReadApplies = () => {
      if (!isFlagEnabled(POOL_CITY_READ_FLAG, { [POOL_CITY_READ_FLAG]: getRuntimeEnv(POOL_CITY_READ_FLAG, cfEnv) })) return false;
      const isOff = (value: unknown) => value == null || value === "" || value === "all" || value === "any"
        || value === false || value === "false" || value === 0 || value === "0"
        || (Array.isArray(value) && value.length === 0);
      // Every active filter except the city itself. The copy has no company, no years band, no work model and no source
      // type, so any one of them sends the read back to the heap - a filter the copy cannot answer must not be answered
      // by a read that silently ignores it.
      const active = Object.entries(strictFilters)
        .filter(([name, value]) => name !== "location" && !isOff(value))
        .map(([name]) => name);
      // An allowlist, not a denylist (Claude, via main, 30 Dec): the earlier gate looked only at `strictFilters` and let
      // `sourceType=aggregator` through - today gives 1 job for it and the pool gave all 5, the filter lost - and served
      // page 1 again for `sort=newest` page 2, because the branch is the ranked walk and cannot page.
      const paramsOk = poolCityParamsAllowed([...searchParams.entries()], searchParams.get("sort"));
      const signedIn = Boolean(resolved.userId);
      const admitted = paramsOk && canServeCityReadOnPool({
        hasServiceKey,
        isGuest: !isPro,
        hasSignedInReader: signedIn,
        isDbPaging: dbPaging,
        location: (strictFilters as any).location,
        hasSearchTerm: Boolean(String(searchParam ?? "").trim()),
        activeFilters: ["location", ...active],
      });
      // One mark, only while the flag is on, so a reader of a live header can see whether the branch ran and why not.
      // It carries the gate's own inputs, never a row.
      serverTiming.push(`poolCityGate;desc="${admitted ? "on" : "off"},svc=${hasServiceKey ? 1 : 0},pro=${isPro ? 1 : 0},signed=${signedIn ? 1 : 0},dbpaging=${dbPaging ? 1 : 0},params=${paramsOk ? 1 : 0},city=${(strictFilters as any).location ? 1 : 0},term=${String(searchParam ?? "").trim() ? 1 : 0},filters=${active.join("+") || "none"}"`);
      return admitted;
    };
    /**
     * Ids from the copy, rows from `jobs` through today's own select and rules, in the id read's order.
     *
     * Every miss is named and logged, because "miss" alone is three different events - an empty pool, a failed read and a
     * read that ran out of time - and a guest sees none of them. Returns null for all of them; the caller then runs
     * today's read. An empty pool must never become an empty feed: the copy is empty until the ingest run and its backfill
     * land, and it is empty on any deployment where the sync trigger has not been applied.
     *
     * Both steps share ONE short budget (POOL_CITY_BUDGET_MS), not one each: a slow pool read that spent the whole tier
     * budget left nothing for the fallback, and the page came back degraded where the flag off took 1.5s.
     *
     * `pageSize + 1` is deliberately NOT read and `dbPaging` is not touched: the measured slow read was on the ranked
     * walk over the 500-row pool, and reading a smaller window would serve different jobs. `hasNextPage` keeps coming
     * from the ranked walk, from the raw rows before any hidden row is dropped.
     */
    const readPoolCityStrict = async (): Promise<{ data: any[]; error: null } | null> => {
      const budgetDeadline = Date.now() + POOL_CITY_BUDGET_MS;
      const miss = (reason: "empty" | "error" | "timeout" | "short", extra: Record<string, unknown> = {}) => {
        serverTiming.push(`poolCity;desc="miss-${reason}"`);
        log.warn("Pool city read miss", { reason, ...extra });
        return null;
      };
      // Today's read keeps `poolRowCount` rows PLUS the eligibility overfetch (600 at the defaults), and the JS authority
      // drops the ineligible ones afterwards - so this read keeps the same number and asks for that plus the margin. The
      // route's own `eligibilityOverfetch` (0 when the check is off) and not the constant, or a pool read would ask for
      // 100 rows the check will never drop.
      const keepRows = poolRowCount + eligibilityOverfetch;
      const idLimit = keepRows + POOL_ID_FETCH_MARGIN;
      let idQuery = applyLocationPoolFilter(
        feedDb().from("job_pool").select(JOB_POOL_CITY_ID_SELECT)
          .order("posted_at", { ascending: false, nullsFirst: false })
          .order("job_id", { ascending: false })
          .limit(idLimit),
        (strictFilters as any).location,
      );
      // The same explicit country clause today's read applies (the block above buildPoolQuery): with a city and a
      // country together the eligibility prefilter is skipped, and the clause spells itself over `country_code`,
      // `remote` and `location` only - all three of which the copy has.
      const rawCountry = sanitizeSearchQuery(String((strictFilters as any).countryCode ?? "")).trim();
      if (rawCountry && rawCountry.toLowerCase() !== "all") {
        const picked = explicitCountryConstraint(
          normalizeEligibleCountries([rawCountry]).codes,
          rawCountry,
          countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) }),
        );
        idQuery = picked.kind === "or" ? idQuery.or(picked.expr) : idQuery.eq("country_code", picked.code);
      }
      const idStart = Date.now();
      const idOutcome = await withQueryBudget(idQuery, undefined, budgetDeadline, undefined, 0);
      if (idOutcome.kind === "timeout") return miss("timeout", { step: "ids", ms: Date.now() - idStart });
      const idRows: any[] | null = !idOutcome.result?.error && Array.isArray(idOutcome.result?.data)
        ? idOutcome.result.data : null;
      if (!idRows) return miss("error", { step: "ids", ms: Date.now() - idStart, error: idOutcome.result?.error?.message ?? "no row list" });
      if (idRows.length === 0) return miss("empty", { step: "ids", ms: Date.now() - idStart });
      serverTiming.push(`poolCityIds;dur=${Date.now() - idStart},rows=${idRows.length}`);
      const ids = idRows.map((row: any) => String(row.job_id)).filter(Boolean);
      const fetchStart = Date.now();
      const batches = await Promise.all(chunkIds(ids).map(async (chunk) => {
        let query = feedSource().select(selectCols).in("id", chunk).or(VISIBLE_SOURCE_FILTER).eq("status", "active");
        if (hasServiceKey) query = query.eq("is_active", true);
        const outcome = await withQueryBudget(query, undefined, budgetDeadline, undefined, 0);
        if (outcome.kind === "timeout") return { rows: null, why: "timeout" as const };
        return outcome.result?.error || !Array.isArray(outcome.result?.data)
          ? { rows: null, why: "error" as const }
          : { rows: outcome.result.data as any[], why: "ok" as const };
      }));
      // A lost batch is a miss, not a short page: half a page from a read that failed is the defect this guard exists for.
      // A batch that ran out of time is a timeout, not an error - the two read the same from here and differently in a log.
      const lost = batches.find((batch) => batch.rows === null);
      if (lost) return miss(lost.why, { step: "fetch", ms: Date.now() - fetchStart });
      const poolById = new Map(idRows.map((row: any) => [String(row.job_id), row]));
      const rows = restoreServedOrder(ids, batches.flatMap((batch) => batch.rows ?? []), keepRows)
        .map((row: any) => fillJobFunctionFallback(row, poolById.get(String(row.id))));
      serverTiming.push(`poolCityRows;dur=${Date.now() - fetchStart},rows=${rows.length}`);
      if (rows.length === 0) return miss("empty", { step: "fetch", ms: Date.now() - fetchStart });
      // A full id read that comes back as a short page means the second read dropped more than the margin allows for -
      // a half-filled pool is not a hit (Claude, via main, 30 Dec: 4 of 60 rows was accepted as one).
      if (idRows.length >= idLimit && rows.length < keepRows) {
        return miss("short", { ids: idRows.length, rows: rows.length });
      }
      return { data: rows, error: null };
    };
    const readStrictPool = (withDescription = false) => {
      // A description read asks for a wider row than the copy can give back here, so it keeps today's path rather than
      // returning rows whose cards lost their text.
      if (withDescription || !poolCityReadApplies()) return (strictPoolInFlight = startStrictPool(withDescription));
      return (strictPoolInFlight = (async () => {
        try {
          const pooled = await readPoolCityStrict();
          if (pooled) return pooled;
        } catch (error) {
          serverTiming.push('poolCity;desc="miss-error"');
          log.warn("Pool city read failed; serving today's read", { reason: "error", error: (error as any)?.message ?? String(error) });
        }
        return startStrictPool(withDescription);
      })());
    };
    // The pool is a SHARED object: the same 1,000 rows for every reader whose filters, saved country set and answers
    // match, with everything personal (eligibility, scoring, capping, masking) applied after it. Measured live 13 Dec:
    // one pool read is 468 KB and 1.6s of the route's time, while Postgres executes the same statement in 4.9ms - so
    // the cost is transferring and serialising rows the next request asks for again. Caching the POOL rather than the
    // response keeps every per-user step per-user: nothing personal is stored, and no reader can be served another
    // reader's rows because the pool is pre-personalisation by construction.
    // Bypassed when anything personal shapes the query itself (industry RPC, preference exclusions, excluded skills
    // change the select), and on the DB-paged and shared-ranking-cache paths, which carry their own semantics.
    // An excluded skill no longer bypasses the cache. It never changed the WHERE clause - the exclusion is applied to the
    // rows in memory (applySkillExclusion) - it changed the SELECT list, which now travels in the key as its own marker.
    // Measured live 15 Dec: the same request is poolcache miss 1,009ms / total 1,255ms / wall 2,362ms against hit 4-6ms
    // / total 212-216ms / wall 1,109-1,146ms, and a reader with an exclusion set was paying the miss on every request
    // because of this condition. The real reader has one (Terraform). Same queries, strictly fewer of them.
    const poolCacheEligible = !dbPaging && !cachedIds && !industryActive && !preferenceExclusionsActive(prefExclusions);
    const poolCacheName = (() => {
      if (!poolCacheEligible) return null;
      // Which parameters shape the pool lives in one place now (26 Dec 2026), because this filter named `cb` alone
      // and every probe in this repo busts a cache with `_cb`: each of those reads rebuilt the pool, and the "slow
      // population" measured across 1,240 guest requests was the cache miss the instrument had asked for. Measured on
      // the live endpoint in one run: plain p50 0.598s, `&cb=<unique>` 0.602s, `&_cb=<unique>` 1.209s.
      const paramsSignature = poolParamsSignature(searchParams.entries());
      // Everything that shapes the pool query: the table, the pool size, the filters, the answers (the level filter's
      // exception terms come from the saved roles), and the flags whose state changes the SQL. A reader with different
      // filters, a different saved country set or a different profile therefore never reads another's entry.
      // The eligibility rule adds a predicate to the pool query, and whether it runs is the reader's saved preference
      // (or an explicit ?eligibility=on|off, which is already in the params signature) - not part of `answers`. Two
      // readers with identical answers and different saved preferences therefore build DIFFERENT pool SQL, so the
      // flag belongs in the key. Without it one reader's narrowed pool would be served to the other.
      // `skills` is part of the key because the exclusion needs that column: a pool read with it and one without are
      // different row shapes, and a cached row set that lacks skills cannot have the exclusion applied to it.
      // The plan is part of the name (30 Dec 2026): the free-text search branch inside buildPoolQuery reads isPro -
      // Pro matches title + company (+ description), Free matches title only - so two readers with the same term and
      // different plans build different pool SQL. Without the marker the second reader got the first reader's pool,
      // and the Free-reads-second direction is a privacy defect: company and description matches are what the
      // paid-only rule exists to keep masked, and the rows look ordinary.
      return feedPoolCacheName({
        targetTable,
        // The rows this read asks for, overfetch included. The overfetch follows the page size and `pageSize` is not in
        // the signature, so without it a one-card request could leave a smaller pool for a 25-card reader.
        poolRowCount: poolReadRows,
        paramsSignature,
        answersHash: fnv1aHex(JSON.stringify(answers)),
        countryEqualityFlag: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) ?? "",
        tierContinuationOn,
        isEligibilityActive,
        needsSkillsForExclusion,
        isPro,
        guestCountry,
      });
    })();
    // The hedge is the same plain read the fallback below would issue, so what gates it is where that fallback
    // exists - an uncached, non-paged request on the anonymous first page - and not the city, country, job type or
    // page size of the request that happened to be measured, nor which way the strict read is built. Any anonymous
    // uncached read whose strict pool is still pending at the delay can pay the cost this addresses. It can add one
    // in-flight SQL read during the overlap, so it stays off until a load check enables it.
    const PLAIN_POOL_HEDGE_DELAY_MS = 900;
    // Rows 195 and 323: a pool read that errored, or that carries no row list, gave no pool. It is not an answer, and it
    // used to be served as one: a 503 for the error, an empty finished feed for the missing list.
    const poolReadFailed = (outcome: Awaited<ReturnType<typeof withQueryBudget>>): boolean =>
      outcome.kind === "ok" && (Boolean(outcome.result.error) || !Array.isArray(outcome.result.data));
    // So it takes the path of a read that ran out of time, which ends in the fallbacks below.
    // A failed read says nothing about where the list ends, so a deep page never answers "end of list" on one.
    let poolReadHasFailed = false;
    const failedAsTimeout = (outcome: Awaited<ReturnType<typeof withQueryBudget>>): typeof outcome => {
      if (!poolReadFailed(outcome)) return outcome;
      poolReadHasFailed = true;
      log.error("Pool read failed; taking the timeout path", { error: (outcome as any).result.error?.message ?? "no row list" });
      return { kind: "timeout" };
    };
    // Which of the two put this request on the fallbacks. The reader is told "slow" for both, and that sentence is the
    // owner's, so each degraded answer says in its mark and in one log line which one it was. That is the count.
    let poolReadCause: "failed" | "slow" | null = null;
    const logPoolDegradedAnswer = (status: number, rows: number) => {
      if (poolReadCause) log.warn("Pool degraded answer", { poolread: poolReadCause, degraded: degradedReason, status, rows });
    };
    const allowPlainPoolHedge = Boolean(!dbPaging && !cachedIds && !req.headers.has("authorization")
      && page === 1 && !searchParams.has("cursor")
      && isFlagEnabled("RECOMMENDED_PLAIN_POOL_HEDGE", { RECOMMENDED_PLAIN_POOL_HEDGE: getRuntimeEnv("RECOMMENDED_PLAIN_POOL_HEDGE", cfEnv) }));
    const readPlainPool = async (signal?: AbortSignal) => {
      if (signal?.aborted) return { outcome: { kind: "timeout" as const }, duration: 0 };
      const start = Date.now();
      const query = buildPoolQuery({} as OnboardingAnswers, false, false, undefined, strictFilters, false, undefined, undefined, poolIntent);
      // The signal goes in as the budget's outer signal rather than on the builder: the budget sets its own abort on
      // the builder, and a second abortSignal() call would replace this one and leave the hedge uncancellable.
      const outcome = failedAsTimeout(await withQueryBudget(query, undefined, tierDeadline, signal));
      return { outcome, duration: Date.now() - start };
    };
    let plainPoolHedge: ReturnType<typeof schedulePoolFallback<Awaited<ReturnType<typeof readPlainPool>>>> | undefined;
    let poolCacheState: "hit" | "miss" | "off" = "off";
    let poolOutcome: { kind: "ok"; result: any } | { kind: "timeout" };
    let strictReadMs: number | null = null; // null: the pool cache answered
    const poolCacheStart = Date.now();
    const cachedPoolRows = poolCacheName ? await readEdgePayload<any[]>(edgeCacheKey(req.url, poolCacheName)) : null;
    if (cachedPoolRows && Array.isArray(cachedPoolRows) && cachedPoolRows.length > 0) {
      poolCacheState = "hit";
      poolOutcome = { kind: "ok", result: { data: cachedPoolRows, error: null } };
    } else {
      if (poolCacheName) poolCacheState = "miss";
      if (allowPlainPoolHedge && STRICT_SLOW_MS > PLAIN_POOL_HEDGE_DELAY_MS &&
        tierDeadline - Date.now() >= PLAIN_POOL_HEDGE_DELAY_MS + CONTINUATION_QUERY_FLOOR_MS) {
        plainPoolHedge = schedulePoolFallback(PLAIN_POOL_HEDGE_DELAY_MS, readPlainPool);
      }
      // STRICT_SLOW_MS is a guard here, not this read's bound: `tierDeadline` was set first and binds first. The cap only
      // cuts the read when RECOMMENDED_STRICT_CAP_MS is below the tier budget, so tuning it does not make the read faster.
      const strictReadStart = Date.now();
      try {
        const readPool = () => cachedIds ? fetchCachedPage(cachedIds.slice(from, to + 1)) : readStrictPool();
        poolOutcome = await withQueryBudget(readPool(), STRICT_SLOW_MS);
        // One more try, because a second answer is the reader's own full page. It gets what is left of the tier budget and
        // never a second cap, and with no time left the read is not started (building it already issues it).
        const firstReadFailed = poolReadFailed(poolOutcome);
        if (firstReadFailed && tierDeadline - Date.now() >= CONTINUATION_QUERY_FLOOR_MS) {
          poolOutcome = await withQueryBudget(readPool(), undefined, tierDeadline);
        }
        poolOutcome = failedAsTimeout(poolOutcome);
        if (poolOutcome.kind === "timeout") {
          poolReadCause = firstReadFailed ? "failed" : "slow";
          timingReasons.push(`poolread;desc="${poolReadCause}"`);
        }
        strictReadMs = Date.now() - strictReadStart;
      } catch (error) {
        plainPoolHedge?.cancel();
        throw error;
      }
      if (poolOutcome.kind !== "timeout") plainPoolHedge?.cancel();
    }
    // The limiter is awaited HERE, after the query has been paid for, so its round trip overlaps the read instead of
    // preceding it. `ratelimit;dur` reports what this request actually waited for it - near zero when the overlap
    // worked, the full hop when the query came back first. A denial answers 429 with the query's cost already spent,
    // which is the trade: the limit still holds and still counts the request before anything is served.
    const ipLimit = await ipLimitPromise;
    if (ipLimit) {
      // CUMULATIVE from `limiterStartedAt` (set at the top of the handler, before the pool), not this request's
      // wait for the limiter. The await above is reached after the pool has been paid for, so on a 2.4s pool this
      // mark reads ~2.6s when the limiter itself cost ~170ms. Kept under the same name because the perf lane
      // parses it; read it as elapsed-since-handler-start and subtract the pool.
      serverTiming.push(`ratelimit;dur=${Date.now() - limiterStartedAt}`);
      if (!ipLimit.allowed) {
        plainPoolHedge?.cancel();
        return respond(
          {
            error: "Rate limit exceeded. Please try again shortly.",
            retryAfter: ipLimit.retryAfter,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(ipLimit.retryAfter),
              // The refusal carries the marks too: a 429 that reports no timing is the one answer where a reader
              // cannot tell a limiter from a broken route.
              "Server-Timing": timingHeaderValue(Date.now() - strictStart),
            },
          }
        );
      }
    }
    // One phase entry, so a cache hit is visible in the route's own timings rather than inferred from a faster number.
    if (poolCacheState !== "off") serverTiming.push(`poolcache;dur=${Date.now() - poolCacheStart};desc="${poolCacheState}"`);
    // Where the pool phase actually went, alongside the per-arm entries readStrictPool pushes.
    serverTiming.push(`pool;dur=${Date.now() - strictStart}`);
    markPoolShape("pool", poolOutcome);
    poolArmsPartial = poolOutcome.kind === "ok" && Boolean((poolOutcome.result as any)?.armsPartial);
    // Store only a healthy pool. A degraded answer must never be frozen: the removed guest cache learned that the hard
    // way (a slow request that served one cheap row was cached for the whole TTL and served back seconds later). Every
    // fallback path below is excluded by these conditions.
    //
    // "A request that took one writes nothing" was true here until 30 Dec 2026, and it is no longer: a pool read that
    // missed its deadline and then returned real rows is LATE, not degraded - same query, same rows, just after we
    // stopped waiting - and the late write below stores it. What stays at zero is anything the fallbacks produced: an
    // errored read, an empty read, and the cheap or windowed rows a degraded page was served from. The distinction the
    // next person needs: the late write stores the pool the key names, never the answer the reader was given.
    // One key object for both writes. A late write and an on-time write have to be indistinguishable to every later
    // reader, so they cannot be built by two calls that merely happen to agree today.
    const poolCacheKeyRequest = poolCacheName ? edgeCacheKey(req.url, poolCacheName) : null;
    // Narrowed once, so the write below reads the row list off a value TS knows is an answer rather than off the union.
    const healthyPool = poolOutcome.kind === "ok" ? poolOutcome.result : null;
    const poolCacheWritten = Boolean(!abandoned.value && poolCacheKeyRequest && poolCacheState === "miss" && healthyPool && !healthyPool.error
      && Array.isArray(healthyPool.data) && healthyPool.data.length > 0);
    if (poolCacheWritten && poolCacheKeyRequest && healthyPool) {
      await writeEdgePayload(poolCacheKeyRequest, healthyPool.data, POOL_CACHE_TTL_SECONDS);
    }
    // The loop this closes (30 Dec 2026): a pool read that misses the deadline writes nothing, so the reader who missed
    // it misses again on the next load and pays the same four seconds - while a reader whose read beat the clock writes
    // once and then hits at 6-13ms for five minutes. Two stable states, and only the first read decides which one.
    //
    // The read is not aborted at the deadline: the late-pool wait below re-awaits this same promise and can still serve
    // it, which is the proof it can still land. So when the healthy write did not happen, the read is left running under
    // waitUntil and whatever it returns is stored under the same key.
    //
    // What this is NOT: it does not make the cold read fast. It keeps one slow cold read from being paid again by every
    // reader who follows it inside the TTL. The read that needs fixing is the pool itself, ranked in Postgres.
    // No "one per request" guard here, deliberately (30 Dec 2026, measured). A guard was tried and it blocked the LIVE
    // schedule: the pool read is retried once when the first attempt fails, and the guard fired on the failed read's
    // promise, so a deadline request scheduled nothing at all - a pool left cold for every reader behind it, which is
    // worse than the duplicate it was fixing. Two writes for one request carry the same key and the same rows, and the
    // failed read's schedule cannot write anything anyway: the write is gated on a complete, non-error read. So the
    // duplicate is benign by construction, and `lateWriteStats` proves it rather than this comment asserting it.
    if (!poolCacheWritten && poolCacheKeyRequest && strictPoolInFlight) {
      void scheduleLatePoolCacheWrite({
        inFlight: strictPoolInFlight,
        waitUntil: cfCtx?.waitUntil ? cfCtx.waitUntil.bind(cfCtx) : null,
        write: (rows) => writeEdgePayload(poolCacheKeyRequest, rows, POOL_CACHE_TTL_SECONDS),
      }).then((landed) => {
        // The one production record of whether a slow cold read filled the key it missed (30 Dec 2026). Without it the
        // question "what share of a bad window's pool reads are non-ok" is answerable only inside a test, which is the
        // window that never needs the answer. One line per scheduled late write, on a path that already wrote.
        log.info("Late pool cache write settled", { landed });
      });
    }
    // Owner, 16 Dec: a row that carries stored scoring inputs is scored from them and never from its text; a row that
    // does not is scored from its text exactly as today. That fallback is PER ROW on purpose - the backfill is running
    // in chunks, so a page is normally a mix, and a per-request fallback would score the whole page one way or the other
    // and turn a partial rollout into a mixed-quality page. Rows without a stored value have no description in this
    // select, so their text is fetched by id, once, for exactly those rows.
    // The ok branch only: a TIMEOUT pool must behave exactly as it does with the flag off, so the lean
    // transform never runs on it and the existing timeout path below is untouched.
    const scoreFromLeanInputs = async () => {
      if (!(leanScoringInputsOn && hasResume && poolOutcome.kind === "ok" && Array.isArray(poolOutcome.result?.data))) return;
      const okPool = poolOutcome;
      const poolRows: any[] = okPool.result.data;
      const stored = poolRows.map((row) => readScoringInputs(row.scoring_inputs));
      const missingIds = poolRows.filter((row, i) => !stored[i]).map((row) => row.id).filter(Boolean);
      const textById = new Map<string, any>();
      // Chunked at 100, the same size the backfill script uses for the same reason: the id list becomes a query string,
      // and that script hit the URL edge at 500 ids. EVERY missing id has to be fetched - fetching a prefix and scoring
      // the rest from no text at all is exactly the mixed-quality page this fallback exists to prevent, just larger.
      const LEAN_TEXT_CHUNK = 100;
      let textReadFailed = false;
      for (let i = 0; i < missingIds.length; i += LEAN_TEXT_CHUNK) {
        const chunk = missingIds.slice(i, i + LEAN_TEXT_CHUNK);
        const { data: textRows, error } = await supabaseAdmin
          .from(targetTable)
          .select("id, description")
          .or(VISIBLE_SOURCE_FILTER)
          .in("id", chunk);
        if (error) {
          // A chunk that cannot be read is not a chunk that can be scored. Record the failure and stop: the rows whose
          // text never arrived are left out of this answer rather than scored from nothing, and the warning says so.
          textReadFailed = true;
          log.warn("Lean scoring inputs: text fallback read failed; omitting the rows it could not read", {
            chunk: chunk.length,
            code: (error as any)?.code ?? null,
          });
          break;
        }
        for (const r of textRows || []) textById.set(r.id, r.description);
      }
      // The column is empty for many of these rows and the body is in `job_descriptions` (row 345, 1 Jan 2027), so the
      // rows that came back with nothing are asked for there. Only those: the bodies of a whole pool do not arrive inside
      // the budget (23 Dec). One deadline for all the chunks, and a miss is not a failure of the answer - those rows stay
      // as the column left them, which is how the flag-off pool has them too.
      if (!textReadFailed) {
        const emptyIds = missingIds.filter((id) => !String(textById.get(id) ?? "").trim());
        const storedTextDeadline = Date.now() + Math.max(DESCRIPTION_READ_FLOOR_MS, Math.min(DESCRIPTION_READ_CAP_MS, tierDeadline - Date.now()));
        let unread = 0;
        for (let i = 0; i < emptyIds.length; i += LEAN_TEXT_CHUNK) {
          const chunk = emptyIds.slice(i, i + LEAN_TEXT_CHUNK);
          const left = storedTextDeadline - Date.now();
          if (left <= 0) {
            unread += emptyIds.length - i;
            break;
          }
          const bodies = await raceWithBudget(readStoredDescriptions(supabaseAdmin, chunk), left, unavailableStoredMap(chunk));
          for (const [id, read] of bodies) {
            if (read.state === "stored" && read.text.trim()) textById.set(id, read.text);
            else if (read.state === "unavailable") unread += 1;
          }
        }
        if (unread > 0) log.warn("Lean scoring inputs: stored text not read for some rows; they are ranked without it", { asked: emptyIds.length, unread });
      }
      const transformed = poolRows.map((row, i) => {
        if (stored[i]) return leanScoringRow(row, row.scoring_inputs) ?? row;
        // No stored value: give the row back its text and score it the way it has always been scored.
        return textById.has(row.id) ? { ...row, description: textById.get(row.id) } : row;
      });
      if (!textReadFailed) {
        poolOutcome = { kind: "ok", result: { ...okPool.result, data: transformed } };
      } else if (poolCacheState === "hit") {
        // A text read failed on a pool-cache hit. The re-read below uses the same select the cached rows were read with
        // (selectCols is fixed per request; withDescription only widens a Pro free-text match), so on a hit it pays a
        // full pool read for rows of the same shape, still without description. Serve the rows in hand the way the
        // re-read's own failure branch does: stored inputs score from them, the rest from their title. Nothing is dropped.
        serverTiming.push('leanpoolretry;dur=0;desc="skipped on pool-cache hit"');
        // Named in the response, not only in a timing header (26 Dec). On a Pro free-text search the re-read this
        // replaces would have widened its OR to description matches, so the cached pool can be a smaller match set than
        // the same request returned before. A timing mark is not something a reader sees, so the skip is named where
        // every other relaxation is named and the page can say something gave way.
        degradedReason = "lean-text-skip";
        poolOutcome = {
          kind: "ok",
          result: {
            ...okPool.result,
            data: poolRows.map((row, i) => (stored[i] ? (leanScoringRow(row, row.scoring_inputs) ?? row) : row)),
          },
        };
      } else {
        // A text read failed, so this request is answered the non-lean way rather than with a short page: the pool is
        // re-read with description and scored exactly as the flag-off path scores it. A second pool query on an error
        // path is the price of the rule that a failed read must never render as nothing - the same call this route has
        // made on every degraded read this week.
        const retryStart = Date.now();
        const retry = await withQueryBudget(readStrictPool(true), undefined, tierDeadline);
        serverTiming.push(`leanpoolretry;dur=${Date.now() - retryStart}`);
        if (retry.kind === "ok" && !retry.result?.error && Array.isArray(retry.result?.data) && retry.result.data.length > 0) {
          poolOutcome = { kind: "ok", result: retry.result };
        } else {
          // Even the non-lean re-read failed. Serve the rows already in hand rather than nothing: the ones with a stored
          // value score from it, the rest score from their title, which is what a row with no description does today.
          // Nothing is dropped, and the warning above has already said the fallback read failed.
          poolOutcome = {
            kind: "ok",
            result: {
              ...okPool.result,
              data: poolRows.map((row, i) => (stored[i] ? (leanScoringRow(row, row.scoring_inputs) ?? row) : row)),
            },
          };
        }
      }
    };
    await scoreFromLeanInputs();
    if (abandoned.value) {
      plainPoolHedge?.cancel();
      // The deadline answered this request already. Stop here rather than rank, score, hydrate and compose a page
      // nobody will read, and write nothing on the way out.
      return respond({ jobs: [], totalCount: null, abandoned: true }, { status: 499, headers: { "x-cm-abandoned": "1" } });
    }
    if (poolOutcome.kind === "timeout" && !cachedIds && !dbPaging) {
      // Only a strict timeout allows the plain pool to serve. A pre-started read is reused, never submitted twice.
      // It is the same plain query as before, carrying the unchanged user filters and saved-country intent.
      log.warn("Strict pool exceeded budget; serving the plain pool", { personalized: isPersonalized, poolread: poolReadCause });
      poolDegraded = true;
      degradedReason = "pool-timeout";
      try {
        const { outcome, duration } = await (plainPoolHedge ? plainPoolHedge.take() : readPlainPool());
        poolOutcome = outcome;
        // A hedge overlaps strict wait; its duration must not be added to the strict read's duration.
        serverTiming.push(`plainPool;dur=${duration}${plainPoolHedge ? ';desc="hedged with strict"' : ""}`);
        if (plainPoolHedge) {
          // The phase duration above is for a confirmed reader. The REASON is not a duration and is not about how the
          // route is built: it says which read produced this degraded answer, and a guest already receives
          // `x-cm-degraded` and `x-cm-degraded-source` saying the same thing in their own headers. Gating it with the
          // phase marks would take the one shape the hedge runs on - an anonymous read - out of the perf lane's sight
          // for no gain, so it travels on the reasons list, which every reader gets.
          timingReasons.push('hedge;desc="hedged with strict"');
        }
        markPoolShape("plainPool", poolOutcome);
      } finally {
        plainPoolHedge?.cancel();
      }
      // The plain pool is NOT kept. Main, 19 Dec 2026, on the measured cost of the sixty-second freeze this replaced:
      // "A slow answer is honest; a frozen partial answer served to everyone for a minute is not, and it is invisible to
      // every latency alert we have. Between a reader waiting and a reader being quietly shown less than exists, the
      // wait wins." The comment above the healthy write is the rule this now follows: a degraded answer is never
      // frozen. The next reader pays the budget again, and that is the right price.
    }
    // Pro free-text search: the description-inclusive query runs only when title+company left the page short, inside
    // the remaining budget. If it times out, the title+company rows already fetched are served (never an error).
    if (poolOutcome.kind === "ok" && !cachedIds && !poolDegraded && isPro && hasServiceKey && sanitizeSearchQuery(searchParam).trim()
      && (poolOutcome.result?.data?.length ?? 0) < pageSize) {
      const descOutcome = await withQueryBudget(buildPoolQuery(answers, false, true), DESCRIPTION_SEARCH_BUDGET_MS);
      if (descOutcome.kind === "ok" && !descOutcome.result?.error) poolOutcome = descOutcome;
      else log.warn("Description search second query skipped", { reason: descOutcome.kind === "ok" ? "error" : "timeout" });
    }
    const strictMs = Date.now() - strictStart;
    serverTiming.push(`strict;dur=${strictMs}`);
    if (poolOutcome.kind === "timeout") {
      // Every budgeted pool query timed out. Before answering 200-with-nothing, spend the reserved slice on the window
      // ladder below: same filters, a posted_at floor, so the plan walks a bounded recent range. A page of recent
      // matching jobs with an honest flag beats an empty list.
      //
      // Each rung asks for pageSize + 1 rows, not the whole pool. The old single rung asked for
      // RECOMMENDED_POOL_SIZE (1000) rows and then scored every one of them on the edge worker: the scoring pass, not
      // the query, was the expensive half of a degraded request. The extra row is the hasNextPage probe.
      let fallbackOutcome: { kind: "ok"; result: any } | { kind: "timeout" } = { kind: "timeout" };
      // A rung asks for pageSize + 1 rows from the TOP of a recent window, so it can only ever hold list indexes
      // 0..pageSize. Once the requested window starts at or past pageSize + 1, no rung can put a single row in it:
      // running the ladder only spends the tier budget the cheap window read below needs, and that read is the only
      // one that ranges from the offset this window asks for. Measured live 17 Dec on build e939a67b1edb:
      // /api/jobs/recommended?page=5000 answered 503 pool-timeout-empty after 4.0-5.2s on eight of eight attempts,
      // while the same depth on /api/jobs/search answered 200 empty in 1.2s.
      const rungCanReachWindow = from < pageSize + 1;
      for (const days of rungCanReachWindow ? ADAPTIVE_FALLBACK_WINDOW_DAYS : []) {
        const postedAfter = new Date(Date.now() - days * 86_400_000).toISOString();
        log.warn("Recommended pool queries exceeded the tier budget; trying the windowed pool", { budgetMs: TOTAL_QUERY_BUDGET_MS, personalized: isPersonalized, windowDays: days });
        const windowedStart = Date.now();
        // The rung reads with the INDEXED eligibility subset, not the full predicate (owner, 18 Dec, via main). The
        // full one is an OR whose remote_eligibility.eq.worldwide branch no index can serve, so every rung was a scan
        // with a date floor - 1,696ms and 1,685ms measured on the same table and filters - and three of them run
        // serially here. The subset admits fewer rows than the full predicate (139 of 299 on the corpus sample for an
        // India reader), so a rung can now fill a page with fewer rows than the full predicate would have found in the
        // same window.
        //
        // THAT IS THE ACCEPTED COST of this change, said here because this is the read that pays it: a degraded page
        // may be SHORTER than it would have been. A WRONG row is still not acceptable - every clause of the subset is
        // one of the full predicate's clauses, so no rung can admit a row the reader is not eligible for, and
        // applyEligibilityFilter after the query is still the authority. The trade is rows for time on a path that
        // already answers with a degraded flag, and it is the only trade available: the alternative measured four
        // seconds of scanning before the page arrived with the reader's filters dropped.
        const outcome = await withQueryBudget(
          buildPoolQuery({} as OnboardingAnswers, false, false, undefined, strictFilters, false, postedAfter, undefined, poolIntent, false, { limit: pageSize + 1 }, true),
          undefined,
          queryDeadline
        );
        serverTiming.push(`window${days}d;dur=${Date.now() - windowedStart}`);
        const rows = outcome.kind === "ok" && !outcome.result?.error && Array.isArray(outcome.result?.data) ? outcome.result.data : null;
        if (outcome.kind === "ok" && rows && rows.length > 0) {
          fallbackOutcome = outcome;
          fallbackWindowDays = days;
          break;
        }
        if (outcome.kind === "timeout") break; // no budget left; the cheap read below gets its own slice
      }
      const fallbackRows = fallbackOutcome.kind === "ok" ? fallbackOutcome.result?.data : null;
      if (fallbackOutcome.kind === "ok" && !fallbackOutcome.result?.error && Array.isArray(fallbackRows) && fallbackRows.length > 0) {
        poolOutcome = fallbackOutcome;
        poolDegraded = true;
        degradedReason = "pool-timeout";
      } else {
        // Owner, 11 Dec: this branch used to answer 200 with jobs: [] and the page rendered "Couldn't load jobs"
        // over zero cards (measured 9.78s and 10.04s for hr, 8.84s for logistics, while /api/jobs/search answered
        // in the same seconds). An empty page is not an honest answer to a slow query, so spend one small budget on
        // the cheapest read this route has: the category's own rows, newest first. Serving other categories here
        // would be a silent lie about what the user picked, so a category with no cheap rows is the 503 below.
        log.warn("Recommended pool and windowed pool both exceeded the budget; serving the cheap recent read", { budgetMs: TOTAL_QUERY_BUDGET_MS, personalized: isPersonalized, windowDays: ADAPTIVE_FALLBACK_WINDOW_DAYS[ADAPTIVE_FALLBACK_WINDOW_DAYS.length - 1] });
        poolDegraded = true;
        const cheapStart = Date.now();
        // Indexed probe first. The full eligibility predicate is an OR whose branches cannot all be served by an index,
        // so on its own it turned this read - the cheapest in the route - into a scan of the whole table. The probe uses
        // only the branches that ARE indexed (partial btrees on remote_scope and country_code, the GIN trigram index on
        // location), which admit a subset of the same rows. Measured 13 Dec: 33,662 of the 42,078 admissible rows come
        // through the indexed branches.
        //
        // When the probe comes up short, the next read is the plain newest-rows read with NO eligibility predicate, and
        // the in-memory authority (applyEligibilityFilter on rawPoolRows below) is what keeps an ineligible row off the
        // page. It does keep one off the page - proved by "the cheap fallback cannot serve a row the reader is not
        // eligible for", 15 Dec - but it is not true that "a page is never short and no admissible row is ever lost":
        // with a corpus whose newest rows are all inadmissible for the reader, that read returns rows the filter drops
        // and the answer is a 503 (pool-timeout-empty) while admissible older rows sit in the table. A short page is
        // possible; a wrong row is not.
        const neededRows = to - from + 2;
        let cheapOutcome: { kind: "ok"; result: any } | { kind: "timeout" } = { kind: "timeout" };
        let cheap: any[] = [];
        if (isEligibilityActive && eligibilityCodes.length > 0) {
          // Started only when the request can pay for it (owner, 18 Dec, via main). A probe that cannot finish inside
          // the response ceiling is not a cheap first try - it is work the wrapper abandons, and the answer the reader
          // gets then is the deadline page, which the cheap read below does not change. Skipping it loses nothing that
          // was not already lost, and stops the route spending the reader's last second on rows it will never send.
          const probeRoomMs = responseDeadline - Date.now();
          if (probeRoomMs >= PROBE_BUDGET_MS) {
            const probeStart = Date.now();
            const probe = await withQueryBudget(
              buildCheapRecentQuery(true, eligibilityIndexedFilter(eligibilityCodes, eligibilityNames)),
              undefined,
              Math.min(Date.now() + PROBE_BUDGET_MS, responseDeadline)
            );
            const probeRows = probe.kind === "ok" && !probe.result?.error && Array.isArray(probe.result?.data) ? probe.result.data : [];
            probedRows = probeRows;
            serverTiming.push(`cheapprobe;dur=${Date.now() - probeStart}`);
            if (probeFillsThePage(probeRows.length, neededRows)) {
              cheapOutcome = probe as { kind: "ok"; result: any };
              cheap = probeRows;
            }
          } else {
            // Named rather than silent: a walk has to be able to tell "the probe was not tried" from "the probe was
            // tried and came up short", because only the second says anything about the predicate.
            serverTiming.push(`cheapprobe;dur=0;desc="skipped,${Math.max(0, Math.round(probeRoomMs))}ms-left"`);
          }
        }
        if (cheap.length === 0) {
          // The reader's country, on the read that is about to be the page (28 Dec 2026). The probe above and the top-up
          // below both build this read WITH the eligibility clause and the served one did not, so a country-named
          // request that fell through to the cheap read was served another country's rows with nothing saying so. Two
          // arguments short, not a missing feature: the clause builder and the other two call sites already exist.
          cheapOutcome = await withQueryBudget(buildCheapRecentQuery(true), undefined, cappedBy(Date.now() + CHEAP_FALLBACK_BUDGET_MS));
          // An ERRORED read is not an empty one (25 Dec 2026, main). This read is the last thing between the reader and
          // the 503 below, and it used to get exactly one attempt: a transport or PostgREST error came back as "no
          // rows", the branch fell through to the 503, and the route had already given the expensive pool read a hedge
          // AND a second attempt. The cheap read is the cheapest thing in the route, so it is the one that can afford a
          // retry - and an error is the one failure a retry genuinely fixes, which a timeout is not (a timeout has no
          // time left to spend, and the deadline below would refuse it anyway).
          //
          // Bounded by the request ceiling rather than by its own budget: a retry that runs past responseDeadline is the
          // deadline page, so it stops CHEAP_RETRY_SEND_RESERVE_MS short of the ceiling and is skipped outright when
          // there is not even CHEAP_RETRY_MIN_MS of room to ask in. The smaller floor is what lets it run at all here:
          // see the note on withQueryBudget.
          if (cheapOutcome.kind === "ok" && cheapOutcome.result?.error) {
            // Named on its own mark: the retry below replaces `cheapOutcome`, so an error that the retry then fixed would
            // otherwise leave no trace of why the cheap read cost two queries (28 Dec 2026).
            serverTiming.push(`cheapfirst;dur=${Date.now() - cheapStart};desc="state=error"`);
            const retryCeiling = responseDeadline - CHEAP_RETRY_SEND_RESERVE_MS;
            const retryRoomMs = retryCeiling - Date.now();
            if (retryRoomMs >= CHEAP_RETRY_MIN_MS) {
              const cheapRetryStart = Date.now();
              const retry = await withQueryBudget(
                buildCheapRecentQuery(true),
                undefined,
                Math.min(Date.now() + CHEAP_FALLBACK_BUDGET_MS, retryCeiling),
                undefined,
                CHEAP_RETRY_MIN_MS,
              );
              serverTiming.push(`cheapretry;dur=${Date.now() - cheapRetryStart};desc="after-error"`);
              if (retry.kind === "ok" && !retry.result?.error) cheapOutcome = retry;
            } else {
              // Named, not silent: "the retry was not tried" and "the retry was tried and failed" are different
              // diagnoses and the reader's 503 is the same either way.
              serverTiming.push(`cheapretry;dur=0;desc="skipped,${Math.max(0, Math.round(retryRoomMs))}ms-left"`);
            }
          }
          cheap = cheapOutcome.kind === "ok" && !cheapOutcome.result?.error && Array.isArray(cheapOutcome.result?.data)
            ? cheapOutcome.result.data
            : [];
        }
        // The cheap read's outcome in one word (28 Dec 2026). Neither `kind` nor `rows` can carry it on its own, which
        // is why 27 Dec added them and a night still went on a mark that could not confirm a mechanism:
        // `kind=ok` with `rows=0` is the same mark for a read that looked and found nothing and for one that came back
        // with an error, and a read cut off at its budget leaves zero rows too. Three different facts decide the answer
        // below - an empty corpus is the reader's answer, a cut-off or an error is ours to retry - so the mark names the
        // state instead of leaving each reader to infer it from two fields that cannot separate them.
        // A zero-length row list is an answer; an ABSENT one is not (28 Dec 2026, keeper). `kind=ok` with zero rows was
        // the whole test, and a read that came back with no row list at all passed it: rows 195/323 is the cell that
        // reds when that read is called answered-empty, because the guard then serves an empty feed where the 503
        // belongs. The row list is therefore checked before the count, not after it.
        const cheapRows = cheapOutcome.kind === "ok" && Array.isArray(cheapOutcome.result?.data) ? cheapOutcome.result.data : null;
        const cheapState =
          cheapOutcome.kind !== "ok"
            ? "cut-off"
            : cheapOutcome.result?.error
              ? "error"
              : cheapRows === null
                ? "no-row-list"
                : cheapRows.length === 0
                  ? "answered-empty"
                  : "answered";
        serverTiming.push(`cheap;dur=${Date.now() - cheapStart};desc="state=${cheapState},kind=${cheapOutcome.kind},rows=${cheap.length}"`);
        // Read off the mark's own state rather than inferred from a row count (28 Dec 2026): `answered-empty` is a read
        // that looked and found nothing, and it is the only one of the four states that is the reader's answer. Only an
        // unnarrowed read is authoritative about the corpus: with a category pick the cheap read answering nothing means
        // "none in this category at this depth", which the owner has ruled is the 503 below, not an empty page.
        cheapAnsweredEmpty = cheapState === "answered-empty" && !categoryParam && !aReadWasRefused;
        if (cheap.length > 0 && cheapOutcome.kind === "ok") {
          poolOutcome = cheapOutcome;
          cheapReadRows = cheap;
          degradedReason = "pool-timeout-fallback";
          poolWindowServed = true;
          log.warn("Served the cheap recent read after the pool budget expired", { reason: degradedReason, rows: cheap.length });
        } else {
          // The cheap read found nothing, so this is a real failure: a non-2xx answer, so the page shows a retry
          // (which usually works) instead of an empty list that reads as "no jobs for you". No second retry inside
          // the route - the page already retries once.
          if (from >= poolRowCount && !poolReadHasFailed) {
            // The window starts at or past the ranked pool (the newest RECOMMENDED_POOL_SIZE rows the filters match),
            // so this depth is not something a retry can reach: the same offset costs the same budget on every
            // attempt. A retry prompt here tells a caller something false (main, 17 Dec: "a retry prompt is for
            // something that might work next time"), so answer the end of the list instead - no degraded reason, no
            // Retry-After, no 503. A first-page window keeps the 503 below, where a retry can genuinely help.
            log.warn("Window starts past the ranked pool and the cheap read could not serve it; answering the end of the list", { from, page, pageSize, personalized: isPersonalized });
            return respond({
              jobs: [],
              totalCount: null,
              nextCursor: null,
              hasNextPage: false,
              personalized: isPersonalized || hasResume,
              isPro,
              page,
              pageSize,
              referenceInstant: new Date().toISOString(),
            }, { headers: { "x-cm-relaxed": "none", "Server-Timing": timingHeaderValue(Date.now() - strictStart) } });
          }
          log.error("Recommended pool, windowed pool and cheap recent read all failed; continuing with no rows in hand", { budgetMs: TOTAL_QUERY_BUDGET_MS, personalized: isPersonalized });
          // Not a 503 here: the pipeline below gets the same chance it gets on any degraded answer - the eligibility
          // top-up first, which is targeted and cheap, then the country-and-category last resort at the composition.
          // If both come back empty the composition answers 503 with a retry prompt: rows or a retry, never a blank
          // page (owner, 21 Dec 2026, via main).
          poolDegraded = true;
          poolWindowServed = true;
          degradedReason = "pool-timeout-fallback";
          // No `as any`: casting here un-narrows poolOutcome for every later read of poolOutcome.result, which is
          // three TS2339s (the pool payload log and the db-paged count). The literal is already assignable.
          poolOutcome = { kind: "ok", result: { data: [], error: null } };
        }
      }
    }
    // Row 187: the fallback above holds the newest few rows, ranked without the reader's answers, so it is another page and
    // not a slower one. With it in hand, wait for the pool read it stands in for, inside the same query budget, until only
    // the time to compose is left.
    // The wait wins over quietly serving other jobs (main, 19 Dec 2026, at the plain pool above).
    if ((poolWindowServed || fallbackWindowDays !== null) && strictPoolInFlight) {
      const lateStart = Date.now();
      const late = await withQueryBudget(strictPoolInFlight, undefined, Math.min(strictStart + TOTAL_QUERY_BUDGET_MS, responseDeadline - LATE_POOL_COMPOSE_MS), undefined, 0);
      const arrived = late.kind === "ok" && !late.result?.error && Array.isArray(late.result?.data) && late.result.data.length > 0;
      serverTiming.push(`latepool;dur=${Date.now() - lateStart};desc="${arrived ? "served" : "missed"}"`);
      if (arrived) {
        poolOutcome = late;
        poolArmsPartial = Boolean((late as any).result.armsPartial);
        poolDegraded = false;
        poolWindowServed = false;
        cheapReadRows = [];
        degradedReason = null;
        fallbackWindowDays = null;
        await scoreFromLeanInputs();
      }
    }
    const { data: rawPoolRows, error } = poolOutcome.result;
    // Owner, 13 Dec: the pool's payload is now a first-class number. Measured from outside, one guest-shaped pool read
    // of 1,000 rows is 479,140 bytes to return 25 cards, and that half-megabyte is what a phone scroll has to outrun.
    // This reports the same figure from inside the route, tagged with whether the select carried the heavy columns
    // (description and skills are added for a reader with a resume), so the Pro pool can be sized without database
    // access. A log line, not a behaviour change: the rows and their order are untouched.
    log.info("Pool payload", {
      rows: rawPoolRows?.length ?? 0,
      approxBytes: JSON.stringify(rawPoolRows ?? []).length,
      heavyCols: selectCols.includes("description"),
    });
    // The exclusion, applied to the rows already fetched: a job that lists an excluded skill is dropped, and a job
    // with no skill data is kept (it has nothing that matches). Same rule the RPC enforced, moved off the query
    // because running it there cost the pool ten times the time.
    const applySkillExclusion = (rows: any[] | null | undefined): any[] =>
      needsSkillsForExclusion
        ? (rows || []).filter((row: any) => !jobHasAnySkill(row?.skills, excludedSkillKeys))
        : (rows || []);
    // The location filter's authority, for the same reason the eligibility filter has one: the pool clause is
    // `location.ilike.%sf%`, a substring match, so it also returns rows from other places whose text contains the
    // pattern (a Sales Advisor in Mansfield, MA, for a reader filtering San Francisco - live on 14 Dec, and it survived
    // on this route because only the deadline fallback ran the row predicate). The clause stays as the index-friendly
    // prefilter; this decides what the reader is actually served. A row the ladder relaxed on "place" is kept.
    const applyLocationRows = (rows: any[] | null | undefined, placeAlreadyRelaxed = false): any[] =>
      placeAlreadyRelaxed || !(locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all")
        ? (rows || [])
        : filterRowsByLocation(rows || [], locationParam, resolvePlaceCountryCode(countryCodeParam || dbAnswers?.countryCode || ""));
    // Belt and braces on the pool: the query narrowed to eligible rows, and this is the authority that decides. A
    // remote row whose location names a foreign country, and an "India" that means Indiana, both pass the SQL
    // predicate and are removed here - the same function the search route calls, so the two routes cannot disagree.
    const eligibility = applyEligibilityFilter(applyLocationRows(applySkillExclusion(rawPoolRows)), eligibilityCountries, { filterEnabled: isEligibilityActive });
    let rawJobs = eligibility.eligibleJobs;
    // Last resort (owner, 21 Dec 2026, via main: "a reader must never get an error page on the feed"). When this is a
    // degraded answer and the reader's own filters have emptied the pool, the rows we already read are still rows.
    // Serve them with the LOCATION filter given way and the eligibility bound kept - that bound is the one rung that
    // never opens, so a reader who picked India still gets no US rows because the pool was slow. The reader's SKILL
    // exclusions still apply: a page emptied by a skill the reader excluded stays a 503, and that residual is the
    // pool-site work's, not this branch's. No new query, nothing here runs on a healthy page, and the degraded marker
    // below already says the list is wider because the answer was slow.
    let lastResortWidened = false;
    // Set only by the country read below: its rows, `relaxed` and the header all carry this one list.
    let countryReadDropped: Relaxation[] = [];
    if (rawJobs.length === 0 && degradedReason && (rawPoolRows?.length ?? 0) > 0) {
      const widened = applyEligibilityFilter(applySkillExclusion(rawPoolRows), eligibilityCountries, { filterEnabled: isEligibilityActive }).eligibleJobs;
      if (widened.length > 0) {
        rawJobs = widened;
        lastResortWidened = true;
        serverTiming.push(`lastresort;dur=0;desc="widened"`);
        log.warn("Degraded answer emptied by the reader's own filters; serving the rows already read, widened", {
          rows: widened.length,
          poolRows: rawPoolRows?.length ?? 0,
        });
      }
    }
    // The loss, said in the answer instead of left silent (1 Jan 2027). A full read whose ineligible rows left fewer than
    // `poolRowCount` behind is a pool some eligible rows were pushed out of: they sit below the window, so they were not
    // ranked with the rest. Not for a page-sized read or a cached id list, whose rows are a page and not a pool.
    const poolShortBy = dbPaging || cachedIds ? 0 : poolPlacesLost({
      rowsRead: rawPoolRows?.length ?? 0,
      readLimit: poolReadRows,
      kept: eligibility.eligibleJobs.length,
      ineligible: eligibility.filteredOut,
      poolSize: poolRowCount,
    });
    // The guest default is reported like a country the request names: the same rule ran, and it cost the same places.
    const appliedEligibility = eligibility.appliedEligibility && poolShortBy > 0
      ? { ...eligibility.appliedEligibility, poolShortBy }
      : eligibility.appliedEligibility;
    // Every other read that can put a row on this page - the continuation pool, the tail past the pool, the ladder's
    // terminal read - has to pass the same two filters, or they look like they did nothing: the pool came back with
    // two rows and the refill filled the page with twenty-five the reader could not take (the 50% cards).
    // Three JS filters run on the pool after the database has answered, and until now they dropped rows silently: the
    // response carried the survivors and nothing anywhere said how many each stage removed. That is why a pool of 405
    // could reach the composition as 12 with no way to tell a null, an unparsable location and the reader's own saved
    // exclusions apart - three explanations, all consistent with the same silence (main, 24 Dec 2026). Counts only:
    // the filters are unchanged, the response is unchanged, and the line is written only when something was dropped.
    const admitRows = (rows: any[] | null | undefined, placeAlreadyRelaxed = false): any[] => {
      const candidates: any[] = Array.isArray(rows) ? rows : [];
      const afterSkills = applySkillExclusion(candidates);
      const afterLocation = applyLocationRows(afterSkills, placeAlreadyRelaxed);
      const kept = applyEligibilityFilter(afterLocation, eligibilityCountries, { filterEnabled: isEligibilityActive }).eligibleJobs;
      if (kept.length !== candidates.length) {
        log.warn("Admission filters dropped rows from the candidate pool", {
          in: candidates.length,
          afterSkillExclusion: afterSkills.length,
          afterLocation: afterLocation.length,
          kept: kept.length,
          placeAlreadyRelaxed,
          eligibilityActive: isEligibilityActive,
        });
      }
      return kept;
    };
    // The cheap fallback reads the newest rows corpus-wide, and the authority above can drop every one of them: a
    // reader in India, twelve newest rows on-site in the United States, and the answer was a 503 while admissible
    // older rows sat in the table (measured in the test harness, 15 Dec). This tops up from the eligibility-NARROWED
    // read the probe already knows how to build, and only when the page would otherwise be empty on that path: the
    // healthy path never reaches here, and a cheap page that kept its rows never pays for this query.
    if (poolWindowServed && (rawJobs?.length ?? 0) === 0 && isEligibilityActive && eligibilityCodes.length > 0) {
      // First choice: the probe's own rows, already narrowed and already fetched. When the probe came up short but not
      // empty it left exactly the admissible rows behind, so this costs nothing.
      if (probedRows.length > 0) {
        rawJobs = cheapReadRows = admitRows(probedRows);
        serverTiming.push(`cheaptopup;dur=0;desc="probe"`);
        log.info("Cheap fallback topped up from the probe's own rows", { rows: rawJobs.length, candidates: probedRows.length });
      } else {
        const topUpStart = Date.now();
        const topUp = await withQueryBudget(
          buildCheapRecentQuery(true, eligibilityIndexedFilter(eligibilityCodes, eligibilityNames)),
          undefined,
          cappedBy(Date.now() + CHEAP_FALLBACK_BUDGET_MS),
        );
        const topUpRows = topUp.kind === "ok" && !topUp.result?.error && Array.isArray(topUp.result?.data) ? topUp.result.data : [];
        serverTiming.push(`cheaptopup;dur=${Date.now() - topUpStart}`);
        // Same two filters as every other door: the narrowed read is a narrower SELECT, never a bypass.
        if (topUpRows.length > 0) {
          rawJobs = cheapReadRows = admitRows(topUpRows);
          log.info("Cheap fallback topped up from the eligibility-narrowed read", { rows: rawJobs.length, candidates: topUpRows.length });
        }
      }
    }
    // Nothing in hand survived, so widen to the country and nothing else. This is the case that reached the reader as a
    // 503 in New York: the pool timed out with no rows, the cheap read answered corpus-wide, and the eligibility bound
    // removed every one of its rows - so there was nothing for the widening above to widen.
    // Only when the reader has a bound to keep. With no country and no category there is nothing to narrow to, so the
    // read would be the newest rows corpus-wide - the same set the cheap read already failed to serve - and answering
    // 200 with it would be a page the reader cannot trust. That reader gets the 503 and its retry prompt instead.
    if (rawJobs.length === 0 && degradedReason && (eligibilityCodes.length > 0 || cheapCategoryValues.length > 0)) {
      const lastResortStart = Date.now();
      const lastResortOutcome = await readCountryBoundedNewest();
      serverTiming.push(`lastresort;dur=${Date.now() - lastResortStart};desc="country"`);
      const countryRows = lastResortOutcome.kind === "ok" && !lastResortOutcome.result?.error && Array.isArray(lastResortOutcome.result?.data)
        ? lastResortOutcome.result.data
        : [];
      // Inlined rather than admitRows(): that helper is declared below this point, and this block runs before it.
      const admitted = applyEligibilityFilter(applySkillExclusion(countryRows), eligibilityCountries, { filterEnabled: isEligibilityActive }).eligibleJobs;
      if (admitted.length > 0) {
        rawJobs = admitted;
        countryReadDropped = droppedByCountryRead(admitted);
        log.warn("Degraded answer had nothing in hand; serving the newest rows in the reader's own country", {
          rows: admitted.length,
          read: countryRows.length,
          countries: eligibilityCodes.length,
        });
      }
    }
    timing.rows("candidateRows", rawJobs?.length ?? 0);

    if (error) {
      log.error("Failed to query candidate jobs for recommendations", { error: error.message || error });
      return respond(
        { error: "Database service unavailable", jobs: [], totalCount: null },
        { status: 503 }
      );
    }

    timing.begin("scoring");
    // One reference instant per response: every score and revision below is computed at it.
    const scoredAt = Date.now();
    // A degraded fallback pool (the cheap recent read, or the windowed pool) was never selected with the reader's
    // role or country in it: it is the newest rows corpus-wide. Ranking it with the profile gate rejected every row
    // for a real profile (measured: Backend Engineer in India, 0 of the newest 25 in India), so the page was handed
    // zero jobs and painted "Couldn't load jobs" over rows that did exist. Those rows ship unscored instead, and the
    // page marks the answer as wider than the filters (owner, 13 Dec: no error page, and never a silent substitution).
    const relaxedFallbackPool = degradedReason === "pool-timeout-fallback" || degradedReason === "pool-timeout";
    // JS-side split of the pool cost (owner, 16 Dec). The database answers this read in single-digit ms on the new
    // index, so the remaining ~630-730ms of a pool miss is what the handler does with 1,000 rows: rank them, cap them
    // per company, order and slice. `rankcap` is that pass; `compose` (below) is ordering, the tail append and the
    // slice; `hydrate` is the Pro unlock batch; `pool`/`strict` are the arm read, and they INCLUDE JSON parsing
    // because supabase-js parses inside the call - receive and parse cannot be separated from here. Serialisation
    // happens after this handler returns and is not measured by any of them.
    let rankCapMs = 0;
    const rankPool = (candidateJobs: any[], tierAnswers: OnboardingAnswers) => {
      const rankStart = Date.now();
      // Owner, 11 Dec: with an explicit category the reader has already stated what they want, so the profile's
      // role/field gate must not reject the rows inside it. rankContinuation is exactly that relaxation - the hard
      // filters (seniority, country, salary, work model) stay, only the "is this your field" gate is dropped - which
      // is why a category with 1,935 matching rows was returning 19.
      const roleExceptions = levelExceptionTerms(strictFilters.level, tierAnswers.roles || []);
      // Row 270: on a slow page with no resume to score, the jobs that match the saved role lead. No row is dropped.
      const roleRows = relaxedFallbackPool && isPersonalized && !hasResume ? rankJobsByRecommendation(candidateJobs, tierAnswers, scoredAt, { roleExceptions }) : [];
      const roleIds = new Set(roleRows.map((j: any) => j.id));
      const rankedJobs = relaxedFallbackPool
        ? [...roleRows, ...rankJobsByRecommendation(candidateJobs, null, scoredAt).filter((j: any) => !roleIds.has(j.id))]
        // A SEARCH TERM IS THE SAME STATEMENT OF INTENT AS AN EXPLICIT CATEGORY, so it takes the same relaxation
        // (24 Dec 2026). The route already relaxes the profile's role/field gate for a category - "the reader has
        // already stated what they want" - and a search term states it more precisely. Without this the ranker's
        // isRelevantToProfile gate dropped every row the term matched but the profile did not: measured in the route
        // harness, the pool query returned 12 nurse rows for a reader whose saved role is "Frontend Developer" and
        // the payload carried 0. The hard filters (seniority, country, salary, work model) stay; only the "is this
        // your field" gate is dropped, exactly as for a category.
        : (explicitField || hasSearchTerm) && (isPersonalized || hasResume)
        ? rankContinuation(candidateJobs, tierAnswers, scoredAt, { roleExceptions })
        : isPersonalized || hasResume
        ? rankJobsByRecommendation(candidateJobs, tierAnswers, scoredAt, { roleExceptions })
        : rankJobsByRecommendation(candidateJobs, null, scoredAt);

      // Drop rows with matchScore <= 0 (ineligible under saved preferences or not relevant to the user's role).
      // A saved "remote" preference is additive and is handled in ranking. A fully relaxed tier can be left with
      // no answers; ranking then returns its unscored latest-jobs fallback, which this filter must not empty.
      // For the strict pool hasOnboardingAnswers(answers) === isPersonalized, so this is unchanged there.
      // Every ranked row is served, zero score or not: the ranker already excluded the rows it judged unrelated (see
      // rankJobsByRecommendation), and a second score gate here dropped rows that had passed it.
      const qualifyingJobs = rankedJobs;

      const capped = capJobsPerCompany(qualifyingJobs, 3, 30);
      rankCapMs += Date.now() - rankStart;
      return capped;
    };
    // dbPaging: the rows ARE the page (DB order, newest first); one extra probe row only tells hasNextPage.
    const dbPageRows: any[] = dbPaging ? (rawJobs || []).slice(0, pageSize) : [];
    // Every row a DB-paged request returns is served, scored or not: the feed may not withhold a job because of its
    // score (guest, Free and Pro get the same ids; only field masking differs). A row that scores 0 prints 0 from the
    // same calculation, and a row that cannot be scored at all prints nothing.
    const dbHasNext = dbPaging ? (rawJobs || []).length > pageSize : false;
    const dbCount = dbPaging && typeof poolOutcome.result?.count === "number" ? poolOutcome.result.count : null;
    // Scoring as its own phase: if a slow answer got a bigger pool, this is where it shows. Measured around the
    // call it names - it used to be measured from `scoredAt`, the reference instant taken near the top of the
    // request, so it reported time that was not scoring and read 0 on the cache-hit path.
    const scoreStart = Date.now();
    /**
     * The pool this answer was built from, as a fingerprint the ranked cursor carries (22 Dec): a position is only a
     * position in ONE list, and the pool is cached for five minutes. A walk whose pool changed is handed to the tail.
     */
    // The pool's print is over the WHOLE ordered list, never the page slice: on the cached-ids path `rawJobs` holds only
    // this page's rows, so printing it would give the same pool a different print per page and every cursor minted from it
    // would fail its own check on the next request (22 Dec). `cachedIds` is that list, in rank order.
    const poolPrint = poolFingerprint(cachedIds ? cachedIds.map((id) => ({ id })) : rawJobs || []);
    let cappedJobs = dbPaging ? dbPageRows : cachedIds ? (rawJobs || []) : rankPool(rawJobs || [], answers);
    // The rows the strict pool produced, before any deliberate admission is appended (a continuation refill, a tail
    // page, a relaxed tier). Only these can be dropped for scoring zero; anything admitted on purpose is kept.
    const strictPoolIds = new Set<string>(cappedJobs.map((j: any) => j.id));
    // Kept measured around the call it names: main's copy still reported `Date.now() - scoredAt`, the reference
    // instant taken near the top of the request, which counts work that is not scoring and reads 0 on a cache hit.
    serverTiming.push(`score;dur=${Date.now() - scoreStart}`);

    // Row 71 tier continuation (owner decisions 1 Dec: row 49 widen and show, no end message; row 50 unknown
    // requirements pass unchanged; 9 Dec reading B: each tier relaxes only its own filter). Default off. Widened
    // tiers rank with relaxed inputs; displayed scores below still use the user's real answers, so a job's score
    // never depends on the tier it came from.
    // On a cache hit this is the stored provenance. It has to be seeded here rather than left null: displayOrdered's
    // tierOf falls back to `strictPoolIds.has(id) ? 0 : 1`, and strictPoolIds is empty on a hit, so every replayed row
    // would become the broader tier - a page whose order and pills disagree with the page that was stored.
    // Only a page that was actually marked is replayed as marked. An all-strict page omits tierProvenance from the wire
    // on a miss, so a hit must omit it too: seeding the map there would add a field the computed page never carried, and
    // the order is unaffected because every row would land in the same tier anyway.
    const storedProvenanceIsMarked = Boolean(cachedProvenance?.some((p) => p.tier > 0 || (p.relaxations?.length ?? 0) > 0));
    let tierProvenance: Map<string, { tier: number; relaxations: Relaxation[] }> | null = storedProvenanceIsMarked
      ? new Map(cachedProvenance!.map((p) => [String(p.id), { tier: p.tier, relaxations: (p.relaxations ?? []) as Relaxation[] }]))
      : null;
    if (countryReadDropped.length > 0) {
      tierProvenance = new Map((cappedJobs as any[]).map((j) => [String(j.id), { tier: 1, relaxations: countryReadDropped }]));
    } else if (belowFloor) {
      const floorUsdYearly = salaryMinToUsdYearly(parseInt(salaryMinParam, 10), floorCurrencyOf());
      const marked = new Map<string, { tier: number; relaxations: Relaxation[] }>();
      for (const j of cappedJobs as any[]) {
        if (salaryBelowFloor(j, floorUsdYearly)) marked.set(String(j.id), { tier: 0, relaxations: [SALARY_FLOOR_RELAXATION] });
      }
      if (marked.size > 0) tierProvenance = marked;
    }
    /**
     * The ranked position is the set of rows the walk has SHOWN, never an offset (31 Dec 2026).
     *
     * An offset only means something in a list that does not move, and this one moves on every page: `displayOrdered`
     * scores as far as the page it is asked for, so page 2 sorts a longer prefix of the pool than page 1 did. A better
     * row from the new part took a place above the offset and no page ever showed it, while the row it pushed down was
     * shown twice. The per-company limit lost rows the same way, and so did a pool re-read while the reader scrolled.
     *
     * So the pool gives up the rows the cursor names, and what is left is ordered and paged from its own top. A cursor
     * whose names do not cover its count (an `r1`, or one minted under the old 400 cap) also gives up the first `off`
     * rows of the order it was minted under, which is what that cursor meant.
     *
     * When nothing is left, the walk goes on as the strict keyset walk below the pool's oldest row. It used to restart
     * at offset 0, which is page one again and then the whole pool again: the list that never ended.
     */
    let rankedServedCount = 0;
    let rankedShownBelowPool = 0;
    if (rankedCursor && !cachedIds) {
      const names = new Set(rankedCursor.served ?? []);
      const byCount = names.size < rankedCursor.off && !poolDegraded && !poolWindowServed
        ? displayOrdered(cappedJobs).slice(0, rankedCursor.off)
        : [];
      const before = cappedJobs.length;
      const shown = new Set<string>(byCount.map((j: any) => String(j.id)));
      rankedNamesBefore = servedNames(rankedCursor.served, byCount);
      cappedJobs = cappedJobs.filter((j: any) => !shown.has(String(j.id)) && !names.has(servedKey(j.id)));
      rankedServedCount = before - cappedJobs.length;
      const inPool = new Set<string>((rawPoolRows ?? []).map((j: any) => servedKey(j.id)));
      rankedShownBelowPool = rankedNamesBefore.filter((name) => !inPool.has(name)).length;
      from = 0;
      to = pageSize - 1;
      if (poolDegraded || poolWindowServed) {
        rankedWalk = false;
      } else if (cappedJobs.length === 0) {
        rankedWalk = false;
        orderNextWord = "recency";
        orderDepth = "past-ranked-pool";
        const below = lowestServedAnchor((rawPoolRows ?? []) as any[]);
        if (!tailOn && below) feedCursor = { at: below.at, id: below.id, served: rankedNamesBefore };
      }
    }
    // The rungs this request could step down, and the terminal rows this page continued with (both empty when the
    // ladder is off or the composed pools still cover the page).
    let ladderRungs: Relaxation[] = [];
    let ladderTailRows: any[] = [];
    let ladderTailHasNext = false;
    // Set when the ladder's tail read did not answer: the page is short for a reason, and the next request must be
    // able to ask for the same position again rather than resume after a page the tail never filled.
    let tailFailed = false;
    // The same rule for the cursor page's terminal read. Measured live on c2bfa846, signed in as Pro, marketing + IN +
    // full-time: page 3 served 20 strict rows, the terminal read that would have filled the last 5 did not answer, and
    // the response said hasNextPage false with no cursor - the feed ended at 70 while every rung below job_type was
    // still unread. A read that could not run is not evidence that the rows are finished.
    let cursorTerminalFailed = false;
    // Every row the composed ladder can return, strict pool included, so a terminal row is hydrated like any other.
    let rowsByIdForLadder: Map<string, any> = new Map();
    // Skip widening only when there is nothing to widen (db paging, a degraded pool, or a pool that already covers
    // rows beyond this page - QA, owner P0: a literal ">= pageSize" would break the pinned paging-across-tiers contract,
    // row 49), or when the tier budget is genuinely spent.
    //
    // Owner, 13 Dec: a SLOW strict pool is not one of those reasons. It used to be (`strictMs > STRICT_SLOW_MS` skipped
    // the ladder entirely), which meant the case that most needs the ladder - a strict pool that came back short and
    // slow - was the one case that refused to continue, and a slow query turned into a feed that looked empty: he
    // photographed exactly that, three cards under a saved Full-time filter on the match sort. Latency buys a smaller
    // tier budget, not no tiers.
    // It reads the PHASE (limiter wait, cache write, fallback included), not the strict query; `strictReadMs` is the query.
    const strictSlow = strictMs > STRICT_SLOW_MS;
    // A degraded pool is the strongest case for the ladder, not a reason to skip it: the plain-pool fallback is what a
    // strict pool that ran out of its cap degrades to, and it is a SHORT page - the exact shape the owner photographed
    // (three cards, signed in, match sort, saved Full-time filter). It used to be listed below as a skip reason, which
    // meant a slow query both lost its personalised pool and stopped filling. The rows it did return are kept.
    // What is actually left of this request's tier budget, not a slice computed from scratch: the deadline above already
    // accounts for the total budget and any clamp the request picked up.
    // Test-only override (28 Dec 2026), same shape and same rule as RECOMMENDED_QUERY_BUDGET_MS: prod never sets it.
    // It overrides what is LEFT of the tier budget - the number every skip decision below reads - and not the deadline
    // the reads use, so a test can say "this request has no tier budget left" without making its reads look slow. That
    // state is what a slow request reaches; with the production arithmetic no test could reach it, because a read slow
    // enough to spend the budget also runs into its own cap or floor and answers as a failed read instead.
    const TIER_BUDGET_LEFT_OVERRIDE_MS = parseInt(getRuntimeEnv("RECOMMENDED_TIER_BUDGET_MS", cfEnv) || "", 10);
    const tierBudgetLeftMs = Number.isFinite(TIER_BUDGET_LEFT_OVERRIDE_MS) && TIER_BUDGET_LEFT_OVERRIDE_MS >= 0
      ? TIER_BUDGET_LEFT_OVERRIDE_MS
      : Math.max(0, tierDeadline - Date.now());
    let skipTierContinuation = dbPaging || cappedJobs.length > to + 1 || tierBudgetLeftMs <= 0;
    // Owner, 14 Dec: "ek engineering catagory ke jobs jab tak khatam nhi hota he tab tak dikhate raho ... filters halki
    // halki loose karte hue". The strict pool is a CAP, not an ending: it is the newest RECOMMENDED_POOL_SIZE rows that
    // match the strict filters. Measured on the deployed build (0cc2834), category=engineering answered 40 pages of
    // engineering and then page 41 answered sales and marketing rows with rung "role", while the pool's own oldest row
    // was 11 Dec - engineering posted before that had never been asked for. So a page past the pool is read from the
    // STRICT filters by keyset, anchored on the pool's oldest row, and no rung may relax until that read comes back
    // short. A short read is the only evidence the reader's own filters are genuinely finished.
    // Every filter gives way in the terminal state, except the salary floor: a stated floor is not something the feed
    // gets to overrule. One definition, used by the page-number terminal block and by the cursor terminal read below.
    // The terminal tail drops only what the owner called relaxable. The category and the job type he asked for stay:
    // he has said twice that the engineering list keeps showing until it is genuinely exhausted, and the 13 Dec
    // screenshot was him catching off-category rows inside a Design search. Dropping them here made the deepest page
    // the one place an off-category row could still appear - where he is least likely to look.
    const TERMINAL_FILTERS = {
      ...strictFilters,
      remoteOnly: false, countryCode: "", location: "", level: "", experience: "",
      workModel: "", date: "",
    };
    let strictContinuationRows: any[] = [];
    let strictContinuationHasNext = false;
    let strictContinuationCovered = false;
    let cursorPageServed = false;
    // Row 271: the per-company limit keeps rows off a page, and the anchor then moves past them. Their names ride in the
    // cursor, and they are served, three to a company again, when nothing strict is left below the anchor.
    // The walk never moves past a row it can neither name nor find again: a page ends before such a row.
    let heldNames: string[] = feedCursor?.held ?? [];
    let heldPage = false;
    const poolIds = new Set<string>((rawJobs || []).map((j: any) => String(j.id)));
    // Page one can serve a row below the anchor it hands on (see the mint). The cursor names it, and it is not read again.
    // Both cursors can carry names (29 Dec 2026). A ranked page hands over to the tail, and the cursor the reader held
    // during the ranked region is an r2 one - so the rows it names are exactly the rows the tail must not show again.
    const servedBelow = new Set<string>([...(feedCursor?.served ?? []), ...rankedNamesBefore]);
    const admitUnserved = (rows: any[]) => admitRows(rows).filter((j: any) => servedBelow.size === 0 || !servedBelow.has(servedKey(j.id)));
    const holdPage = (rows: any[], need: number) =>
      capPageHolding(rows, COMPANY_CAP_PER_PAGE, need, FEED_TAIL_HELD_MAX - heldNames.length, (j: any) => poolIds.has(String(j.id)));
    /** One window of raw rows below the pool, built as the pool read is: same intent, same arms, same eligibility rule. */
    const readBelowPool = async (below: { at: string | null; id: string }): Promise<any[] | null> => {
      const arms: Array<"country" | "remote" | undefined> = strictPoolArms ? ["country", "remote"] : [undefined];
      const outcomes = await Promise.all(arms.map((arm) => withQueryBudget(
        buildPoolQuery(
          answers, false, false, { cursor: { postedAt: below.at, id: below.id }, from: 0, to: FEED_TAIL_BELOW_READ_ROWS - 1, keyset: true },
          strictFilters, false, undefined, arm, poolIntent, false, undefined, false, eligibilityOmitted,
        ),
        Math.min(1200, TIER_QUERY_CAP_MS),
      )));
      // An error, no answer in time, or an answer with no row list (poolReadFailed) is unknown, not empty.
      if (outcomes.some((o) => o.kind !== "ok" || poolReadFailed(o))) return null;
      return mergePoolArms(outcomes.map((o: any) => o.result.data), FEED_TAIL_BELOW_READ_ROWS);
    };
    /** The held rows, from the pool. Null when they could not be read, which is not evidence that they are gone. */
    const findHeld = async (): Promise<any[] | null> => {
      const names = new Set(heldNames);
      const isHeld = (j: any) => names.has(servedKey(j.id));
      let found = (rawJobs || []).filter(isHeld);
      if (names.size === 0 || found.length > 0) return found;
      if (poolDegraded || poolWindowServed || poolArmsPartial) return null;
      // A held row was in the pool when it was named. Newer jobs can push it out of a full pool, and it is then just below.
      // The reach is 600 raw rows below the pool's oldest row, in three keyset reads of 200, and only when none of the held
      // rows is still in the pool. Raw rows include ones that the location, skill and eligibility filters then drop, so the
      // reach in matching jobs is less than 600. When the three reads come up empty, the names are dropped at the next
      // cursor and the walk moves to the relaxation ladder, with no degraded marker. That is a limit, stated here.
      let below = (rawPoolRows?.length ?? 0) >= poolRowCount ? lowestServedAnchor(rawPoolRows as any[]) : null;
      for (let round = 0; below && round < STRICT_CAP_BACKFILL_ROUNDS; round++) {
        const rows = await readBelowPool(below);
        if (!rows) return null;
        found = admitRows(rows).filter(isHeld);
        if (found.length > 0) break;
        below = rows.length >= FEED_TAIL_BELOW_READ_ROWS ? lowestServedAnchor(rows) : null;
      }
      return found;
    };
    // A continued page that cannot advance past its own anchor is the end of the list (owner, 15 Dec).
    let cursorStuck = false;
    if (tierContinuationOn && !dbPaging && !cachedIds && (!skipTierContinuation || feedCursor) && (cappedJobs.length > 0 || feedCursor)) {
      // A cursor page is a keyset page: the anchor is the row the client last served, so the read is the same
      // whatever page number it sent, and nothing above the anchor is re-read. Without one, the anchor is the pool's
      // oldest row and the offset is what earlier pages of that segment already served.
      const plannedWindow = feedCursor
        ? { from: 0, take: pageSize + 1, need: pageSize }
        : strictContinuationWindow({ from, to, composed: cappedJobs.length });
      // Rows the ranked walk showed that this pool no longer holds sit below its edge: jobs that arrived since pushed them
      // out, or an earlier page read them there. This read meets them again and drops them by name, so it asks for that
      // many more. A read of nothing but shown rows would pass for the end of the list.
      const window = plannedWindow && { ...plannedWindow, take: plannedWindow.take + rankedShownBelowPool };
      // A ranked page holds only what is left of the pool, so its own oldest row is not the pool's edge: read that.
      const poolEdge = rankedWalk ? lowestServedAnchor((rawPoolRows ?? []) as any[]) : null;
      const anchorRow = feedCursor ? { id: feedCursor.id, posted_at: feedCursor.at } : poolEdge ? { id: poolEdge.id, posted_at: poolEdge.at } : cappedJobs.reduce((acc: any, j: any) => {
        if (!acc) return j;
        const at = (j as any).posted_at as string | null;
        const accAt = (acc as any).posted_at as string | null;
        if (!at) return accAt ? j : (String(j.id) < String(acc.id) ? j : acc);
        if (!accAt) return acc;
        if (at < accAt) return j;
        if (at === accAt && String(j.id) < String(acc.id)) return j;
        return acc;
      }, null);
      // A rung batch reads only its own rung (below, where the ladder plan lives); the strict pool was already walked,
      // and a strict row served here would put two rungs on one page - the exact mixing this change removes.
      if (feedCursor && cursorRung) {
        rungWalk = true;
        rungWalkStart = cursorRung as Relaxation;
        skipTierContinuation = tierBudgetLeftMs <= 0;
      }
      if (!rungWalk && window && anchorRow) {
        // The continuation reads below - the strict keyset read, its retry, and the cap backfill rounds - are the only
        // work a cursor page does that a page-1 request does not: page 1's window is null because the pool already
        // covers the page, while a cursor's window is unconditional. None of that work appeared in Server-Timing:
        // `strict` closes at the pool read and `tier` opens after this block, so the gap between them held all of it.
        // Measured live, 18 Dec: page 3 with a cursor 1548ms against 6ms for the same request with the cursor stripped.
        // This mark is that gap, so the cost can be attributed instead of inferred.
        const continuationStart = Date.now();
        let continuationReads = 0;
        let continuationRounds = 0;
        const readStrictContinuation = (budgetMs: number) => withQueryBudget(
          buildPoolQuery(
            answers, false, false,
            { cursor: { postedAt: ((anchorRow as any).posted_at as string | null) ?? null, id: String(anchorRow.id) }, from: window.from, to: window.from + window.take - 1, keyset: true },
            strictFilters,
          ),
          budgetMs,
        );
        continuationReads += 1;
        let strictOutcome = await readStrictContinuation(Math.min(1200, TIER_QUERY_CAP_MS));
        // A continuation read that did not answer is NOT "the reader's filters are finished" (keeper, 15 Dec, live:
        // the same cursor answered 200 + zero rows + hasNextPage false with no x-cm-degraded, then 24 rows on the next
        // press - a 1200ms read that landed once and timed out the other time). One retry, on the reserved fallback
        // budget rather than the same 1200ms, so the retry can succeed where the first attempt could not; then a marked
        // state that keeps the cursor, never an unmarked empty page.
        if (strictOutcome.kind !== "ok" || strictOutcome.result?.error) {
          continuationReads += 1;
          strictOutcome = await readStrictContinuation(Math.max(1200, FALLBACK_RESERVE_MS));
        }
        if (strictOutcome.kind === "ok" && !strictOutcome.result?.error) {
          const rawStrict: any[] = strictOutcome.result?.data || [];
          // The probe row is counted before any filtering: a probe that is a row this page already shows is still
          // proof the strict filters had more rows, and reading the end early is the failure this whole change is
          // about. Excluded rows are dropped after, and the short read that follows is honest.
          // A read that returned the whole window it asked for has more below it. It cannot return more than the window:
          // the range is from..from+take-1, so `> window.take` was never true and this probe never once said "there is
          // more", which made a full continuation read indistinguishable from an exhausted set.
          const windowFull = rawStrict.length >= window.take;
          strictContinuationHasNext = windowFull;
          let admitted = admitUnserved(rawStrict);
          // The per-company cap is a filter over the page, not a reorder of a window, and one window is not enough
          // material for it: a single employer's bulk import can take most of the 26 rows the read returns (measured
          // live on build 31d12b88, 17 Dec: page 3 served 17 of its 25 rows from one company, 18 across the walk, the
          // first four being four different titles stamped inside three seconds). So a cursor page keeps reading below
          // what it already has until the capped page is full or the reads run dry, and it fills with the next rows in
          // the composed order rather than with anything from deeper down.
          let strictReadsFull = windowFull;
          let backfillAnchor: any = admitted.length > 0 ? admitted[admitted.length - 1] : anchorRow;
          for (let round = 0; feedCursor && round < STRICT_CAP_BACKFILL_ROUNDS && strictReadsFull; round++) {
            const cappedSoFar = holdPage(admitted, window.need);
            if (cappedSoFar.page.length >= window.need || cappedSoFar.stopped) break;
            // Read on only to replace rows the CAP removed. A short page the cap did not cause is the case the walk
            // already answers deliberately (a full read whose rows were filtered afterwards stays a short page, and the
            // ladder takes it from there) - reading on for that would change a decision that is not this change's.
            if (cappedSoFar.page.length === admitted.length) break;
            const backfillTake = window.need * 2;
            continuationReads += 1;
            continuationRounds += 1;
            const moreOutcome = await withQueryBudget(
              buildPoolQuery(
                answers, false, false,
                { cursor: { postedAt: ((backfillAnchor as any)?.posted_at as string | null) ?? null, id: String((backfillAnchor as any)?.id) }, from: 0, to: backfillTake - 1, keyset: true },
                strictFilters,
              ),
              Math.min(1200, TIER_QUERY_CAP_MS),
            );
            if (!(moreOutcome.kind === "ok" && !moreOutcome.result?.error)) break;
            const moreRaw: any[] = moreOutcome.result?.data || [];
            strictReadsFull = moreRaw.length >= backfillTake;
            const more = admitUnserved(moreRaw);
            if (more.length === 0) { strictReadsFull = false; break; }
            admitted = [...admitted, ...more];
            backfillAnchor = more[more.length - 1];
          }
          // Capped here, once, over everything this page read: the page is the first `need` survivors in order, and
          // whether the capped set continues is what hasNextPage has to answer.
          const cappedStrict = feedCursor ? holdPage(admitted, window.need) : null;
          const servedStrict: any[] = cappedStrict ? cappedStrict.page : admitted;
          // A row the limit dropped above the new anchor is held by name. One below it needs no name: the next page reads it.
          if (cappedStrict) heldNames = [...heldNames, ...cappedStrict.held.map((j: any) => servedKey(j.id))];
          const cappedRowsLeft = Boolean(cappedStrict) && (heldNames.length > 0 || cappedStrict!.rest);
          if (cappedStrict) strictContinuationHasNext = cappedRowsLeft || strictReadsFull;
          // A read that fills the page is rows the reader asked for, and no rung runs. A read that comes up short is
          // the proof those filters are finished, and the page is composed exactly as it was before this change: the
          // ladder relaxes from there, and every row it adds says which filter gave way. Serving a partial strict read
          // as well would put rows the reader asked for next to rows we widened to, in an order neither of them
          // earned, for the one page where the two meet.
          if (strictContinuationCovers(servedStrict.length, window.need)) {
            strictContinuationRows = servedStrict.slice(0, window.need);
            strictContinuationCovered = true;
            skipTierContinuation = true;
            // A cursor page IS these rows: without this the page-number slice also runs and the page comes back with
            // the keyset rows appended to a window the anchor never named - measured live on 54c5f138 as 50 rows per
            // cursor page instead of 25, each one starting at the same row.
            if (feedCursor) cursorPageServed = true;
          } else if (rankedWalk && servedStrict.length > 0) {
            // The last page of a ranked pool takes what is left below it, even when that is less than a page.
            strictContinuationRows = servedStrict;
            strictContinuationCovered = true;
            skipTierContinuation = true;
          } else if (feedCursor && servedStrict.length > 0) {
            // A cursor page serves exactly what the anchor found, even when that is a short page: repeating the last
            // window to fill it is the defect this exists to remove.
            strictContinuationRows = servedStrict;
            strictContinuationCovered = true;
            cursorPageServed = true;
            // Owner, 15 Dec: the strict filters are finished below this anchor, and a page that underfills ends short.
            // It does not borrow the next rung to fill itself; the rung it hands on rides in the cursor this page
            // returns, and the next request walks that rung from the last row served here.
            // Owner, 17 Dec, via main: the promise follows the capped set. Rows the cap removed are still in that set
            // (row 271): they are served on later pages, three to a company, so they are a next page to promise.
            strictContinuationHasNext = cappedStrict ? (strictReadsFull || cappedRowsLeft) : true;
            // Owner, 16 Dec, via main: a SHORT page only means the reader's filters are finished when the read itself
            // came back short. A full read whose rows were filtered afterwards (an excluded skill, the eligibility
            // authority) is a short page for a different reason, and treating it as the end minted a rung and abandoned
            // every eligible row below this anchor - a silent truncation of the reader's own filter set. When the read
            // was full the walk stays strict: the short page is served, and the cursor stays on the last row served.
            // The ladder keeps the case it was meant for, a genuinely exhausted strict set.
            strictWalkContinues = windowFull || cappedRowsLeft;
            skipTierContinuation = strictWalkContinues || tierBudgetLeftMs <= 0;
          } else if (feedCursor) {
            const waiting = await findHeld();
            if (!waiting) {
              // The held rows could not be read. The same answer as a strict read that did not answer: ask again.
              degradedReason = "continuation-timeout";
              poolReadHasFailed = true; // so that a deep page does not answer "end of list"
              strictContinuationHasNext = true;
              strictContinuationCovered = true;
              cursorPageServed = true;
              skipTierContinuation = true;
            } else if (waiting.length > 0) {
              strictContinuationRows = capJobsPerCompanyPage(waiting, COMPANY_CAP_PER_PAGE, pageSize).page;
              const onPage = new Set<string>(strictContinuationRows.map((j: any) => servedKey(j.id)));
              heldNames = heldNames.filter((name) => !onPage.has(name));
              heldPage = true;
              strictContinuationCovered = true;
              cursorPageServed = true;
              strictWalkContinues = heldNames.length > 0;
              strictContinuationHasNext = strictWalkContinues;
              skipTierContinuation = strictWalkContinues || tierBudgetLeftMs <= 0;
            } else {
              // Nothing strict is left below this anchor. The batch walks the ladder from its first rung, and serves that
              // one rung only: an empty page cannot promise another, and the page must never show two rungs at once.
              rungWalk = true;
              rungWalkStart = null;
              skipTierContinuation = tierBudgetLeftMs <= 0;
            }
          }
        } else {
          // Still no answer after the retry: say so, and keep the cursor. hasNextPage stays true because we do not
          // know the end - answering "no more rows" here is the one thing this route must never do on a guess.
          degradedReason = "continuation-timeout";
          poolReadHasFailed = true;
          strictContinuationHasNext = true;
          log.warn("Strict continuation did not answer after a retry; marked degraded and kept the cursor", {
            budgetMs: Math.max(1200, FALLBACK_RESERVE_MS),
          });
        }
        // One mark for the whole continuation, pushed whether the reads answered or not: a read that ran to its cap is
        // exactly the case worth seeing. The duration alone cannot say what a cursor page costs, because the work is a
        // variable number of SERIAL reads rather than per-row work - live, 18 Dec, the same cursor cost 1035ms at
        // pageSize 5, 365ms at 10 and 1062ms at 25, against 4ms with the cursor stripped. So the mark carries the count
        // of reads and how many of them were cap-backfill rounds: `reads=2,rounds=1` is a page that needed one backfill,
        // `reads=1,rounds=0` a page that needed none, and reads beyond 1 + rounds is the retry, so it needs no field.
        serverTiming.push(`continuation;dur=${Date.now() - continuationStart};desc="reads=${continuationReads},rounds=${continuationRounds}"`);
      }
    }
    if (strictSlow && !skipTierContinuation) {
      log.warn("Strict pool slow; continuing with the rest of the tier budget", {
        strictMs, strictReadMs, thresholdMs: STRICT_SLOW_MS, tierBudgetLeftMs,
      });
    } else if (strictSlow) {
      log.warn("Strict pool slow and the tier budget is spent; serving the strict rows", {
        strictMs, strictReadMs, thresholdMs: STRICT_SLOW_MS, tierBudgetLeftMs,
      });
    }
    // The ladder runs against what is left of this request's budget rather than a fixed slice of it, so a slow strict
    // pool shortens the rungs instead of cancelling them (tierDeadline above is that deadline).
    const tierStart = Date.now();
    // Row 279: the budget was spent before a rung was asked. That is not the end of the list, so the next request asks again.
    if (tierContinuationOn && tierBudgetLeftMs <= 0) {
      // A page that walks a rung has no rows here: the same answer as a rung read that failed, and the client keeps its cursor.
      if (rungWalk) rungReadFailed = cursorPageServed = true;
      // A short strict page keeps its rows, and its cursor is the last row served.
      else if (!dbPaging && !poolReadHasFailed && (feedCursor ? cursorPageServed : cappedJobs.length <= to)) strictWalkContinues = strictContinuationHasNext = true;
    }
    if (tierContinuationOn && !skipTierContinuation) {
      // Owner 9 Dec (reading B): each tier relaxes ONLY its own filter on top of the strict list; every other
      // filter stays strict, and the feed steps down one filter at a time. Explicit filter-bar choices relax the
      // same way, one at a time, only as continuation after the strict list is exhausted. Never relaxed: excluded
      // titles/companies, the paid-only company filter, the non-paid display rule.
      // Owner 13 Dec: the ORDER is now src/lib/jobs/relaxationLadder.ts, and the category is second to last. It used
      // to be the first rung, so an Engineering filter answered with Finance, Other and Sales rows from row seven
      // with nothing on the card saying why.
      // Salary is deliberately absent: a floor never relaxes itself (owner, 13 Dec). The only widening past it is the
      // reader's own `belowFloor=1`, applied to the strict filters above, not a tier.
      // `excludeStrict` names the one dimension this rung gives way on, and it is what makes the rung a list of NEW rows:
      // the rung reads "relaxed filter AND NOT strict filter", so it cannot re-serve a row the strict pool served and it
      // does not need the reader's cursor as its anchor. A rung with no `excludeStrict` (place, see StrictDimension) keeps
      // reading from the reader's own anchor - the behaviour it has today, written down as a limitation rather than
      // guessed at with a negation that cannot be expressed.
      const relaxTier: Partial<Record<Relaxation, { filters: Partial<typeof strictFilters>; answers?: (a: OnboardingAnswers) => OnboardingAnswers; worldwideOnly?: boolean; excludeStrict?: StrictDimension; dropJobFunction?: boolean; dropYearsBands?: boolean }>> = {
        // Level + Experience together are one seniority filter. This tier drops the level on purpose, and the
        // saved-role exceptions are still built from the STRICT level: that is deliberate and harmless, because a
        // tier that ignores the level has nothing for an exception to override. It would matter only if the tier
        // kept the level and dropped something else.
        seniority: { filters: { level: "", experience: "" }, excludeStrict: "seniority" },
        place: { filters: { location: "" }, answers: (a) => ({ ...a, locations: [] }) }, // same country, any place
        // The work model, back on the ladder (24 Dec) after place and before the category. The rung clears both of the
        // clauses the strict filter applies - `remoteOnly` and the work-model or-list - and excludes the strict rows,
        // so a reader who asked for remote never sees an on-site row inside their own list.
        work_model: { filters: { workModel: "", remoteOnly: false }, excludeStrict: "work_model" },
        // The reader's own category, second to last: it gives way only after every softer filter has, and only before
        // the feed leaves the country (settled 14 Dec).
        //
        // A pick made from the sheet is not `strictFilters.category` (25 Dec 2026): it is `applyJobFunctionDirect`, so
        // this rung has to drop that predicate and exclude it, or its query is the strict one again. Which of the two
        // the rung gives way on is decided by which one the reader set; a request that carries both keeps the legacy
        // behaviour, because that is the older, better-tested shape.
        category: { filters: { category: "" }, excludeStrict: "category" },
        // A pick from the sheet, in its own slot (25 Dec 2026, owner-facing rule: a resolved pick must not answer an
        // empty page, and the rung that gives way must be the one the reader set). It drops the job-function predicate
        // and excludes the strict rows, so what it can return is a row the pick did not serve.
        job_function: { filters: {}, excludeStrict: "job_function", dropJobFunction: true },
        // No filters to clear: the band is not a FilterBar field, and the rung's read adds the unstated clause instead
        // (see buildPoolQuery's dropYearsBands). The rows it returns are the ones the band could not see, which is why
        // this rung is safe on a page that has rows - it is planned only for an empty one.
        experience: { filters: {}, dropYearsBands: true },
        date: { filters: { date: "" }, excludeStrict: "date" },
        job_type: { filters: { jobType: "" }, excludeStrict: "job_type" },
        // T7 (owner 9 Dec): other countries, Free and paid alike (the Free mask applies as usual); the
        // worldwideOnly scope keeps restricted-region and on-site rows out of this tier. No label.
        other_countries: { filters: { countryCode: "", location: "" }, answers: (a) => ({ ...a, locations: [], country: null, countryCode: null }), worldwideOnly: true, excludeStrict: "country" },
      };
      const personal = isPersonalized || hasResume;
      const hasLevelFilter = Boolean(levelParam && levelParam.trim().toLowerCase() !== "all");
      const hasExperienceFilter = Boolean(experienceParam && !["all", "all experience"].includes(experienceParam.trim().toLowerCase()));
      // The rungs this request can step down, in ladder order (softest first, country last). Only filters the reader
      // actually set appear, so a rung never relaxes something that was not asked for.
      const declaredOrder: Relaxation[] = planRungs({
        // No date rung (20 Dec): the tail keeps the reader's date window instead of clearing it, so there is nothing to
        // plan here. A page cached before the change can still carry the relaxation, and RUNG_LABEL still names it.
        job_type: Boolean(jobTypeParam && jobTypeParam.trim().toLowerCase() !== "all"),
        seniority: hasLevelFilter || hasExperienceFilter,
        place: Boolean(locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all"), // saved country-level places open at T7
        // A work-model filter is either the remote-only switch or a named model; either one is a filter the reader set.
        work_model: Boolean(remoteOnly || (workModelParam && workModelParam.trim() && workModelParam.toLowerCase() !== "all")),
        // The category gives way second to last, after place and before country (settled 14 Dec). A pick made from the
        // job-function sheet is the reader's category too: `strictFilters.category` is only the legacy spelling of it,
        // and asking for the rung off that one left a sheet pick with no category rung at all (25 Dec 2026).
        category: explicitCategory,
        // A name the taxonomy does not know plans nothing: there is nothing to give up, because the pick means nothing.
        job_function: Boolean(jobFunctionDirect) && jobFunctionPickResolves(jobFunctionDirect),
        // The Experience band (25 Dec 2026): a preference the reader ticked, so it gives way - but only on an EMPTY page,
        // and what it gives way to is the rows that state no years, below the stated matches. Measured: an 8+ band has
        // 9-10 rows in the newest 500, so without this rung a narrow band is a thin page over a corpus of 26,332.
        experience: Boolean(experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))
          && parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)).length > 0),
        other_countries: Boolean((countryCodeParam && countryCodeParam.trim().toLowerCase() !== "all")
          || (personal && (Boolean(answers.country) || Boolean(answers.countryCode) || (answers.locations?.length ?? 0) > 0))),
        // The ladder owns the rung -> relaxation name mapping, so a rung can never be planned under one name and
        // stepped under another.
      }).map((rung) => RUNG_RELAXATION[rung]);
      const rowsById = new Map<string, any>(cappedJobs.map((j: any) => [j.id, j]));
      rowsByIdForLadder = rowsById;
      const pools = [{ tier: 0, freshness: "fresh" as const, jobs: cappedJobs.map((j: any) => ({ canonicalJobId: j.id })) }];
      const tierAnswersFor = (relaxation: string) => {
        const spec = relaxTier[relaxation as Relaxation];
        return spec?.answers ? spec.answers(answers) : answers;
      };
      // A limit-1 read that decides whether a rung can be promised at all - NOT an optimisation: delete it and a short
      // page hands the reader an empty page in the middle of the feed, which reads as a broken product (owner, 15 Dec,
      // via main: the probe stays, one indexed read on the rung's own filters is cheap next to that). A probe that cannot
      // answer returns true, so a failing probe hands the rung on and never fails the page it was protecting.
      // Owner, 16 Dec, via main: the probe asks about a rung that has NOT been entered yet, and a rung is entered at its
      // own top - so the probe reads from the top too. Probing below the reader's anchor was the same mistake as reading
      // a rung there: it answers "nothing older than the reader" and the feed ends with rows still in the corpus.
      rungProbe = async (rung: Relaxation) => {
        const probeSpec = relaxTier[rung]!;
        const probeStarted = Date.now();
        // What the probe was given, and what was left when it was asked for (28 Dec 2026, row 543). `left` is the tier
        // budget remaining at the call, not the cap: a negative value is a request that had already spent its budget,
        // and that is the state the row's hypothesis is about.
        const probeLeft = tierDeadline - probeStarted;
        const probeCap = Math.max(400, Math.min(TIER_QUERY_CAP_MS, probeLeft));
        rungProbeRan = true;
        const probeOutcome = await readTerminalRead(() => withQueryBudget(
          buildPoolQuery(tierAnswersFor(rung), false, false, undefined,
            { ...strictFilters, ...probeSpec.filters }, Boolean(probeSpec.worldwideOnly), undefined, undefined, undefined, false,
            { excludeStrict: probeSpec.excludeStrict, limit: 1, dropJobFunction: probeSpec.dropJobFunction }),
          probeCap,
        ));
        // The probe's outcome in one word, on the same footing as `cheap` and `poolshape` (28 Dec 2026). Until now the
        // probe was invisible from outside: a rung handed on because the probe found a row and a rung handed on because
        // the probe never answered left the same page and the same cursor, so the guard could not be falsified from a
        // live key and row 543 was closed on a green card. `refused` is not `cut-off`: a refused read was never issued
        // (the budget floor said no, `withQueryBudget`), and a cut-off read was issued and lost its race. `not-run` is
        // neither, and is marked below where the guard was skipped.
        const probeState = probeOutcome.kind !== "ok"
          ? (probeOutcome.refused ? "refused" : "cut-off")
          : probeOutcome.result?.error
            ? "error"
            : (Array.isArray(probeOutcome.result?.data) ? admitRows(probeOutcome.result.data, probeSpec.filters.location === "").length : 0) > 0
              ? "answered"
              : "answered-empty";
        serverTiming.push(`rungprobe;dur=${Date.now() - probeStarted};desc="state=${probeState},rung=${rung},left=${probeLeft},budget=${probeCap}"`);
        // A probe that could not run is not proof of an empty rung: keep the chain open rather than end a feed on a read
        // that did not answer.
        if (probeOutcome.kind !== "ok" || probeOutcome.result?.error) return true;
        // The probe asks the same question the read will: a place rung whose rows the row-level location predicate
        // would drop here is a rung the probe calls dry, and the feed then ends one page short of rows that exist.
        const probeRows = admitRows(probeOutcome.result?.data || [], probeSpec.filters.location === "")
          .filter((j: any) => !probeSpec.worldwideOnly || (j.remote === true && (j.remote_scope === "worldwide" || j.remote_eligibility === "worldwide")));
        return probeRows.length > 0;
      };
      // Page one of a place with no inventory is not a broken feed (main, 22 Dec 2026): the strict read came back with
      // nothing and there is no continuation behind it, so this answer steps the ladder now instead of answering a bare
      // empty list that a new reader reads as "the product is empty". The walk starts at the ladder's FIRST declared
      // rung and never at the place by name, because the order is the ladder's (a job type and a level open before the
      // place does); the header and the body then name whichever rung actually served. Bounded to one rung per answer by
      // the block below, and never attempted on a degraded answer, which has its own single widening.
      // Owner, 25 Dec 2026, via main: the gate was scoped to a place, and that scope was the same defect one filter
      // over. A reader who asked for contract roles in a corpus of full-time rows got the bare empty list, with the
      // job-type rung one read away and the page never asking for it - the reader reads "the product is empty" for a
      // reason that has nothing to do with the product. The gate is for the EMPTY PAGE, not for the filter that
      // produced it, so it asks the only question that matters: did page one serve anything at all. What keeps it
      // honest is unchanged - declaredOrder is only the filters this reader actually set, so a page one with nothing
      // to step stays the empty list it is, and a page that served nothing because its reads failed is degraded and
      // never reaches here.
      // Only a POOL TIMEOUT suppresses the walk (26 Dec 2026): that answer has its own single widening, and stepping the
      // ladder over it would serve rows from two different rules at once. Every OTHER degraded reason must still walk.
      // `!degradedReason` was the gate until lean-text-skip existed, and it turned a relaxation of the match set into a
      // 503 for a reader whose page one composed to nothing - the one outcome that is never allowed.
      if (
        !rungWalk &&
        from === 0 &&
        !feedCursor && !rankedCursor && !dbCursor && !tailCursor &&
        degradedReason !== "pool-timeout" && degradedReason !== "pool-timeout-fallback" && !poolWindowServed &&
        cappedJobs.length === 0 &&
        declaredOrder.length > 0
      ) {
        rungWalk = true;
        rungWalkStart = null;
        // Page one came up empty, so this walk may fill the page from more than one rung (25 Dec 2026). This is the ONLY
        // way a batch may mix rungs: a batch that continues from a cursor keeps the settled 15 Dec rule - one rung per
        // batch, the rung in the cursor - because that rule exists so a continuation page stays coherent and the client
        // can tell which filter gave way. Page one has no cursor to carry a rung, and an empty page one that stops at
        // the first rung to serve two rows reads as the end of the list. Do not widen this flag: four cells in
        // tierContinuation.test.ts pin the one-rung rule for every other batch.
        shortPageFill = true;
        log.warn("Page one served nothing; stepping the ladder in this answer", { rungs: declaredOrder, page, pageSize });
      }
      // The rung batch: ONE rung, read from the same keyset anchor, in ladder order, never skipping. A rung that is dry
      // below the anchor is passed over only because it served nothing (so the page still shows a single rung), and the
      // next request starts at the rung this one stopped on.
      if (rungWalk) {
        let idx = rungWalkStart ? declaredOrder.indexOf(rungWalkStart) : 0;
        let served: any[] = [];
        let more = false;
        let servedRung: Relaxation | null = null;
        // A rung that served something does not end the walk on its own (25 Dec 2026). The stop condition used to be
        // "the page is empty", so a rung that returned two rows ended the request with a two-card page - and a first
        // load that paints two cards and stops reads as the end of the list, whatever the cursor says. The walk now
        // steps while the page is SHORT, and it accumulates: the next rung's rows are added to the ones already on the
        // page, never instead of them.
        // Seeded with the ranked pool: page one serves it in rank order, so a rung read by date can meet its rows again.
        // A degraded pool is not what page one served, so it seeds nothing.
        const servedIds = new Set<string>(degradedReason ? [] : cappedJobs.map((j: any) => String(j.id)));
        const servedRungs: Relaxation[] = [];
        let extraRungs = 0;
        // The walk's own budget is the smaller of a flat cap and what is left of the route's deadline (25 Dec 2026,
        // main): a flat 900ms sitting on top of a 2.5s read is how a short-page fix becomes a pool-timeout on a slow
        // afternoon. It never extends the deadline it is spending, and it is read before every extra rung.
        const shortPageDeadline = Math.min(Date.now() + SHORT_PAGE_WALK_BUDGET_MS, tierDeadline);
        while (idx >= 0 && idx < declaredOrder.length && (shortPageFill ? served.length < pageSize : served.length === 0)) {
          if (served.length > 0) {
            // Bounded on purpose: two extra rungs, and only while the response budget allows. A full page assembled
            // from five reads at a second each is worse than a short page that arrives in 300ms.
            // Bounded three ways: two extra rungs, the walk budget, and never starting a rung inside the read floor when
            // the route's own deadline is that close. An exhausted budget is not an error: the walk breaks and the page
            // answers 200 with the rows it has, which is the short page it was protecting, not a 503.
            if (extraRungs >= SHORT_PAGE_EXTRA_RUNGS || Date.now() > shortPageDeadline
              || tierDeadline - Date.now() < RUNG_READ_FLOOR_MS) break;
            extraRungs += 1;
          }
          const rung = declaredOrder[idx];
          const spec = relaxTier[rung]!;
          // Behind the same seam as every other read that decides whether the list goes on, so a test can make exactly
          // this read not answer (owner, 14 Dec: the chain must not shorten because a read was slow).
          // Where this rung's own walk stands. A rung that excludes its strict dimension starts at its TOP (no anchor),
          // and that is only safe while the complement EXISTS: then its rows are ones the reader's filters never served,
          // so there is nothing above them to repeat. It is FALSE when the excluded dimension is empty - then
          // `applyStrictExclusion` has no clause to negate, the rung is the whole corpus, and its top is page 1. A rung
          // with no complement - place - has no such guarantee, so it starts at the reader's anchor and walks down from
          // there, which cannot re-serve a strict row.
          const rungOwnAnchor: RungAnchor | null = cursorRung === rung && feedCursor?.rungAnchor
            ? (feedCursor.rungAnchor ?? null)
            : spec.excludeStrict
              ? null
              : feedCursor
                ? { at: feedCursor.at, id: String(feedCursor.id) }
                : null;
          // Rows the walk already served, as the cursor names them. The read is wider by that number, so dropping them
          // leaves the page this rung would have had. Only the other-countries rung can meet one (see the mint).
          const named = new Set(spec.worldwideOnly ? feedCursor?.served : []);
          // The rung read carries the same eligibility omission the strict read does (30 Dec 2026). Without it this
          // read is the one place the unindexable OR survives a location filter: `omitsEligibilityPrefilter` is
          // computed once for the strict reads (`:2717`) and this call site passed neither flag, so a reader who set a
          // place had the prefilter dropped from the strict read and put back on the rung - the rung being the only
          // read with no location clause at all. Measured cost of that OR in the tail: 228 calls at a 12.2 s mean,
          // max 29,774 ms.
          //
          // The window widens by the same overfetch the strict read uses, and it has to: with the prefilter gone the
          // read stops after `rungLimit` raw rows instead of filtering the corpus until `pageSize` rows pass, so every
          // row the JS authority will drop has to already be inside the window. Measured on the 550-row real sample,
          // inside the country arm this read already carries: 226 of 267 rows (84.6%) survive the authority, so a
          // 126-row window yields about 107 admitted rows against a page of 25. The corpus-wide keep rate (6.1%,
          // 13 Dec) is the wrong denominator here - the read is already narrowed by the country arm and the
          // relevance gate before the window is cut.
          //
          // The served set cannot move: `admitRows` (`:3478`) runs `applyEligibilityFilter` on every rung read's rows
          // before the company cap and before composition, and the predicate never drops a row that authority admits
          // (measured over the same 550 rows: 0). The omission only changes how many rows reach that filter.
          const rungLimit = pageSize + 1 + named.size + eligibilityOverfetch;
          const rungRawCap = pageSize + 1 + eligibilityOverfetch;
          const readRung = (budgetMs: number) => readTerminalRead(() => withQueryBudget(
            buildPoolQuery(tierAnswersFor(rung), false, false,
              rungOwnAnchor ? { cursor: { postedAt: rungOwnAnchor.at, id: rungOwnAnchor.id }, from: 0, to: pageSize + named.size + eligibilityOverfetch, keyset: true } : undefined,
              { ...strictFilters, ...spec.filters }, Boolean(spec.worldwideOnly), undefined, undefined, undefined, false,
              // `dropYearsBands` has to travel with the rung: it is what turns this read into the one that serves the
              // rows the band cannot see (25 Dec 2026). Without it the experience rung is planned, walked, and reads
              // exactly what the strict read already read - an empty page over an empty page.
              { excludeStrict: spec.excludeStrict, limit: rungLimit, dropJobFunction: spec.dropJobFunction, dropYearsBands: spec.dropYearsBands },
              false, eligibilityOmitted, eligibilityOverfetch),
            budgetMs,
          ));
          let rungOutcome = await readRung(Math.max(RUNG_READ_FLOOR_MS, Math.min(TIER_QUERY_CAP_MS, tierDeadline - Date.now())));
          // One retry on the reserved budget, the same treatment the strict continuation read got on 15 Dec: this read is
          // what decides whether the reader's list goes on, and a page of nothing is worse than a longer request. The
          // retry gets a DIFFERENT budget from the first attempt, so it can succeed where that one could not.
          if (rungOutcome.kind !== "ok" || rungOutcome.result?.error) {
            rungOutcome = await readRung(Math.max(RUNG_READ_FLOOR_MS, FALLBACK_RESERVE_MS));
          }
          if (rungOutcome.kind !== "ok" || rungOutcome.result?.error) {
            rungReadFailed = true;
            // A rung that could not be read is not a rung that is empty: keep the walk where it is and let the page end
            // short, so the next request asks the same rung again rather than stepping past rows nobody has seen.
            log.warn("Rung read did not answer; the walk stays on this rung", { rung, error: (rungOutcome as any)?.error?.message || (rungOutcome as any)?.result?.error?.message });
            servedRung = rung;
            rungWalkNext = rung;
            idx = -1;
            break;
          }
          ladderRungsWalked.push(rung);
          const rawRung: any[] = (rungOutcome.result?.data || []).filter((row: any) => !named.has(servedKey(row.id))).slice(0, rungRawCap);
          // The T7 hard guarantee, same as the fan-out's: never a restricted-region or on-site row from the other-countries rung.
          // A rung that dropped the place must not have its rows dropped again here by the row-level location
          // predicate: that is how the place rung came to serve nothing on every build before this change, whatever
          // the read returned. The decision follows the read that produced the rows, the same rule the deadline
          // answer keeps (src/lib/jobs/deadlineFallback.ts).
          const admittedRung = admitRows(rawRung, spec.filters.location === "")
            .filter((j: any) => !spec.worldwideOnly || (j.remote === true && (j.remote_scope === "worldwide" || j.remote_eligibility === "worldwide")));
          if (admittedRung.length > 0) {
            // The same cap the page keeps everywhere else. A rung is exactly where one employer's bulk import arrives
            // unshared - a relaxed read is the one that admits rows the strict filters dropped - so it takes its share
            // of the page like any other producer.
            const cappedRung = capJobsPerCompanyPage(admittedRung, COMPANY_CAP_PER_PAGE, pageSize);
            // Only rows this page does not already carry: a rung's read can return a row an earlier rung served, and a
            // page that repeats an id is worse than a short one.
            const fresh = cappedRung.page.filter((row: any) => !servedIds.has(String(row.id)));
            if (fresh.length === 0) {
              idx += 1;
              continue;
            }
            for (const row of fresh) {
              servedIds.add(String(row.id));
              rowsById.set(String(row.id), row);
              // Each row names the rung that let it in, not the last rung the walk happened to try: a page built from
              // two rungs carries two names, and the card can say which filter gave way for it.
              if (!tierProvenance) tierProvenance = new Map();
              tierProvenance.set(String(row.id), { tier: declaredOrder.indexOf(rung) + 1, relaxations: [rung] });
            }
            // The rung goes on while its RAW read came back full: admission and the company cap shorten the page, never
            // the rung (the strict walk's rule, `strictReadsFull`). It also goes on when this batch's rows did not all
            // fit, or the cursor advances past rows nobody ever saw (25 Dec 2026, reviewer).
            const servedBefore = served.length;
            served = [...served, ...fresh].slice(0, pageSize);
            more = admittedRung.length > pageSize || rawRung.length >= rungRawCap || servedBefore + fresh.length > pageSize;
            servedRung = rung;
            servedRungs.push(rung);
            idx += 1;
          } else {
            // Dry below this anchor. Nothing was served, so stepping on does not mix two rungs on the page.
            idx += 1;
          }
        }
        if (served.length > 0 && servedRung) {
          // The rung's own position for the next request: the last row THIS rung served. A rung that finished hands the
          // next one on with no anchor at all (it starts at its top), which is why this is null when `more` is false.
          const lastOfRung = served[served.length - 1];
          rungNextAnchor = more ? { at: (lastOfRung as any).posted_at ?? null, id: String(lastOfRung.id) } : null;
          // Provenance was set per row as each rung's rows were added, so a page built from two rungs names both.
          // Nothing else is marked on the card (owner, 15 Dec): the provenance is data, and the chip keeps reading the
          // reader's own category.
          strictContinuationRows = served;
          cursorPageServed = true;
          const nextRung = more ? servedRung : (declaredOrder[declaredOrder.indexOf(servedRung) + 1] ?? null);
          strictContinuationHasNext = more || Boolean(nextRung);
          rungWalkNext = nextRung;
        } else if (rungWalkNext === undefined) {
          // Every rung is dry below this anchor: the list genuinely ends here.
          rungWalkNext = null;
        }
        // A rung batch is never served from the strict pool's page window: what this batch found is the page, even when
        // that is nothing (the strict rows above the anchor were already served, and re-slicing the pool here is how a
        // cursor page came back with rows it had already shown).
        cursorPageServed = true;
      }
      // Owner, 10 Dec: the cascade runs at most TIER_QUERY_CONCURRENCY queries at a time instead of one after
      // another. Each tier is an independent query composed afterwards in declared order, so the composed list is
      // identical (tierFanout.ts keeps the sequential contract, and tierFanout.test.ts pins it); the request just
      // stops paying eight round trips end to end.
      const tierFanout = await runTierFanout<any>({
        order: [],
        concurrency: TIER_QUERY_CONCURRENCY,
        // A page is covered either by rows or by the clock: once the budget is spent, stop starting rungs.
        covered: () => Date.now() >= tierDeadline || pools.reduce((n, p) => n + p.jobs.length, 0) > to + 1,
        query: async (relaxation) => {
          const spec = relaxTier[relaxation as Relaxation]!;
          const tierAnswers = tierAnswersFor(relaxation);
          // What is left decides the cap: a full cap for a fast pool, a shorter one after a slow strict query, and no
          // query at all once the budget is gone.
          const remainingMs = tierDeadline - Date.now();
          if (remainingMs <= 0) return { kind: "timeout" as const };
          // Owner, 13 Dec: one rung is capped, so a rung that never settles cannot spend the whole tier budget and
          // leave the page to answer at its deadline. The strict rows are already in hand; the ladder must never be
          // able to cost them.
          const tierOutcome = await withQueryBudget(
            buildPoolQuery(tierAnswers, false, false, undefined, { ...strictFilters, ...spec.filters }, Boolean(spec.worldwideOnly), undefined, undefined, undefined, false, { dropJobFunction: spec.dropJobFunction }),
            Math.max(400, Math.min(TIER_QUERY_CAP_MS, remainingMs)),
          );
          if (tierOutcome.kind === "timeout") return { kind: "timeout" as const };
          const { data: tierRows, error: tierError } = tierOutcome.result;
          if (tierError) return { kind: "error" as const, error: tierError };
          return { kind: "ok" as const, rows: tierRows || [] };
        },
        apply: (relaxation, index, tierRows) => {
          ladderRungsWalked.push(relaxation as Relaxation);
          const spec = relaxTier[relaxation as Relaxation]!;
          const rankedAll = rankPool(tierRows, tierAnswersFor(relaxation));
          // T7 hard guarantee: never a restricted-region or on-site row from the other-countries tier.
          const ranked = spec.worldwideOnly
            ? rankedAll.filter((j: any) => j.remote === true && (j.remote_scope === "worldwide" || j.remote_eligibility === "worldwide"))
            : rankedAll;
          ranked.forEach((j: any) => { if (!rowsById.has(j.id)) rowsById.set(j.id, j); });
          pools.push({ tier: index + 1, freshness: "fresh" as const, jobs: ranked.map((j: any) => ({ canonicalJobId: j.id })) });
        },
        onFailure: (relaxation, index, outcome) => {
          if (outcome.kind === "timeout") {
            // Over the shared query budget: serve the strict pool rather than stall the feed (owner P0 6 Dec).
            log.warn("Tier continuation query exceeded budget; serving the strict pool", { tier: index + 1, relaxation });
          } else {
            // A failed widening never takes the strict feed down: serve the strict list.
            log.warn("Tier continuation query failed; serving the strict pool", { tier: index + 1, relaxation, error: (outcome.error as any)?.message || outcome.error });
          }
        },
      });
      const widenedOk = tierFanout.ok;
      const usedPools = widenedOk ? pools : pools.slice(0, 1);
      const usedOrder = widenedOk ? declaredOrder : [];
      const continued = continueAcrossTiers({
        plan: { declaredOrder: usedOrder, tiers: [{ tier: 0, relaxes: null }, ...usedOrder.map((r, i) => ({ tier: i + 1, relaxes: r }))] },
        pools: usedPools,
        cursor: null,
        pageSize: Math.max(1, usedPools.reduce((n, p) => n + p.jobs.length, 0)),
        shownIds: [],
      });
      if (continued.state === "rejected") {
        log.error("Tier continuation plan rejected; serving the strict pool", { reason: continued.reason });
      } else {
        cappedJobs = continued.jobs.map((j) => rowsById.get(j.canonicalJobId));
        const composed = new Map<string, { tier: number; relaxations: Relaxation[] }>(
          continued.jobs.map((j) => [j.canonicalJobId, { tier: j.tier, relaxations: j.relaxations }]),
        );
        for (const [id, provenance] of tierProvenance ?? []) composed.set(id, provenance);
        tierProvenance = composed;
      }
      if (!tierProvenance) tierProvenance = new Map(cappedJobs.map((j: any) => [j.id, { tier: 0, relaxations: [] }]));
      ladderRungs = declaredOrder;
    }
    if (tierContinuationOn && ladderRungs.length > 0) serverTiming.push(`tier;dur=${Date.now() - tierStart}`);
    // Owner, 13 Dec: "khatam nhi hona chyiye" - the list never ends. When this page reaches the bottom of the
    // composed ladder, it continues in the terminal state instead of returning an empty page: every rung applied,
    // worldwide/open remote only (row 71 T7, so country never opens past a job this reader could take), walked
    // newest-first from the oldest composed row. Offset math uses the COMPOSED length, which is deterministic per
    // request, so page 2 continues where page 1 stopped instead of re-reading the same rows.
    const composedLength = cappedJobs.length;
    // No rung count guard and no degraded guard (owner, 13 Dec: "list rukna nhi chyiye"): with no rung the terminal state
    // is the unfiltered feed itself, and a degraded pool that came back short needs the continuation most. A feed that
    // ends is the defect this exists to fix.
    // Owner, 15 Dec, via main: the terminal fill - every filter dropped at once to keep the list going - is retired. It
    // was the cascade, and the rung walk in the cursor replaces it: one rung per batch, in order, and a page that
    // underfills ends short instead of borrowing the next rung. The code is kept below, unreachable, so the next person
    // can see what it did and why it stopped rather than finding a hole where a fill used to be.
    const TERMINAL_FILL_ENABLED = false;
    if (TERMINAL_FILL_ENABLED && tierContinuationOn && !dbPaging && !cachedIds && !strictContinuationCovered && !cursorPageServed && to + 1 > composedLength) {
      // Every filter gives way here EXCEPT the salary floor: a terminal page is still the reader's feed, and a stated
      // floor is not something the feed gets to overrule. Only `belowFloor=1` (which has already cleared it above) can.
      const terminalFilters = TERMINAL_FILTERS;
      // A cursor page has a POSITION already: the row the reader last served. Anchoring the tail there is what stops a
      // deep page re-deriving its boundary from the top of the set - which is the read that ran out of budget at 142
      // cards (keeper, 15 Dec: page 7, 200, ~4.7s, 0 rows, degraded tail-unavailable). Without a cursor the anchor is
      // the composed pool's oldest row, as before.
      const oldest = feedCursor ? { id: feedCursor.id, posted_at: feedCursor.at } : cappedJobs.reduce((acc: any, j: any) => {
        if (!acc) return j;
        const at = (j as any).posted_at as string | null;
        const accAt = (acc as any).posted_at as string | null;
        if (!at) return accAt ? j : (String(j.id) < String(acc.id) ? j : acc);
        if (!accAt) return acc;
        if (at < accAt) return j;
        if (at === accAt && String(j.id) < String(acc.id)) return j;
        return acc;
      }, null);
      if (oldest) {
        const terminalFrom = Math.max(0, from - composedLength);
        const need = Math.max(0, to + 1 - Math.max(from, composedLength));
        const take = need + 1; // one probe row, so hasNextPage is exact and there is no empty trailing page
        const readTail = (budgetMs: number) => readLadderTail(() => withQueryBudget(buildPoolQuery(
          answers, true, false,
          { cursor: { postedAt: ((oldest as any).posted_at as string | null) ?? null, id: String(oldest.id) }, from: terminalFrom, to: terminalFrom + take - 1 },
          terminalFilters, ladderRungs.includes("other_countries"),
        ), budgetMs));
        let outcome = await readTail(Math.min(1200, TIER_QUERY_CAP_MS));
        // The tail is the last read that can fill a page, and a 1200ms budget on it is why a deep walk ends with
        // degraded "tail-unavailable" and hasNextPage false while rows exist (keeper, 15 Dec: pages 2-7 fine, page 8
        // empty after 4.9s). One retry on the reserved fallback budget, the same shape as the strict continuation.
        if (outcome.kind !== "ok" || outcome.result?.error) {
          outcome = await readTail(Math.max(1200, FALLBACK_RESERVE_MS));
        }
        if (outcome.kind === "ok" && !outcome.result?.error) {
          const rawTerminalAll: any[] = outcome.result?.data || [];
          // The tail fills the page past the pool, so it has to honour the same exclusion: without this, an excluded
          // skill's rows came back here and the filter looked like it did nothing (a page of 25, all of them React).
          const rawTerminal = admitRows(rawTerminalAll);
          ladderTailHasNext = rawTerminal.length >= take;
          // Rows the strict continuation already served are not re-served here, and they keep their own provenance:
          // they are what the reader asked for, and this read is the one that drops every filter.
          const seen = new Set<string>([...cappedJobs.map((j: any) => j.id), ...strictContinuationRows.map((j: any) => String(j.id))]);
          ladderTailRows = rawTerminal.filter((j: any) => !seen.has(j.id)).slice(0, need);
          if (ladderTailRows.length > 0 && !tierProvenance) {
            // The rung queries were skipped (a slow strict pool): the composed rows are still strict matches, and the
            // rows below are the ones that need saying so. Without this map they would widen in silently.
            tierProvenance = new Map(cappedJobs.map((j: any) => [j.id, { tier: 0, relaxations: [] as Relaxation[] }]));
          }
          for (const row of ladderTailRows) {
            rowsByIdForLadder.set(row.id, row);
            // With rungs, these rows are the terminal relaxed state and say so. With none, they are simply more of the
            // same unfiltered feed: tier 0, no relaxation claimed.
            tierProvenance?.set(row.id, ladderRungs.length > 0
              ? { tier: ladderRungs.length + 1, relaxations: ladderRungs }
              : { tier: 0, relaxations: [] as Relaxation[] });
          }
          cappedJobs = [...cappedJobs, ...ladderTailRows];
        } else {
          // Owner, 14 Dec: a slow read must not shorten the chain. Anchoring at the last row served would end the walk
          // where the tail stopped trying, so this page keeps the boundary it started from instead (see the cursor
          // branch below) and the next request re-asks the same position.
          tailFailed = true;
          log.warn("Ladder tail query failed; the composed pools are the page");
        }
      }
    }
    totalCount = dbPaging ? Math.max(dbCount ?? 0, from + dbPageRows.length + (dbHasNext ? 1 : 0)) : cachedIds ? cachedIds.length : composedLength + rankedServedCount; // Honestly reports the bounded pool total after exclusions
    /**
     * The reader's ranked pool in the reader's order, computed once (22 Dec): a ranked walk has to know how long the
     * list it is walking is before it can promise another window of it, or hand the walk to the tail.
     */
    // Only a ranked walk needs this list, and `displayOrdered` is not free: it seeds the provenance the page assembly
    // reads later, so calling it for a request that will never use it changes what a later call sees. Guarded on
    // `rankedWalk`; page 1 gets its own copy at the mint below, where it is the page's own order anyway.
    rankedOrder = rankedWalk && !dbPaging && !cachedIds && !poolWindowServed ? displayOrdered(cappedJobs) : null;
    // Option A: the list never ends at the last match. After every ranked row, the same hard-filtered pool
    // (role relevance gate relaxed, ranked by the same scorer) follows, minus rows already ranked. totalCount stays the matched count.
    let moreAfterMatches = false;
    let continuationRows: any[] = [];
    const continuationFlagOn = getRuntimeEnv("CONTINUATION_POOL_ENABLED", cfEnv) === "true";
    let underfillFilled = false;
    // dbTail: append DB-paged rows after the ranked pool (cache hits and degraded pools never reach here).
    let tailRows: any[] = [];
    let tailHasNext = false;
    let tailActive = false;
    // Rows from the keyset tail: appended after Pro hydration, never hydrated themselves.
    let tailPageRows: any[] = [];
    const poolRaw: any[] = rawJobs || [];
    const lastPoolRow = poolRaw[poolRaw.length - 1];
    // A signed-in tail fires on a short page as well as a full pool: the client's version served the tail whenever the
    // page came up short, and a reader whose filters match six jobs still had recent inventory under them.
    const tailPoolReady = poolRaw.length >= poolRowCount;
    const composeStart = Date.now();
    if (tailOn && !dbPaging && !cachedIds && !poolDegraded && tailPoolReady && lastPoolRow?.posted_at) {
      tailActive = true;
      const matched = cappedJobs.length;
      // Fetch the tail whenever this page reaches the end of the pool, plus one probe row, so hasNextPage is exact
      // (no empty trailing page): take = rows this page needs from the tail (0 when the page ends exactly at the pool end).
      // Owner, 11 Dec: the tail is the browser's tail, served here instead - same 200-card budget, and a cursor that
      // survives across pages so page 3 continues the walk instead of re-reading from the pool's last row.
      // The tail advances by OFFSET within itself (tailFrom), anchored at the pool's last row. It deliberately does
      // NOT take a cursor yet: advancing the anchor and the offset together would skip a page of rows. The keyset
      // version is parked in /downloads/keyset-paging-state.md.
      const tailAnchor = tailPageByCursor
        ? { at: tailCursor!.at, id: tailCursor!.id }
        : { at: lastPoolRow.posted_at as string, id: String(lastPoolRow.id) };
      if (to + 1 >= matched || tailPageByCursor) {
        const tailFrom = tailPageByCursor ? 0 : Math.max(0, from - matched);
        // Rows this page needs from the tail. No session budget any more: the page itself is the bound.
        const take = tailPageByCursor ? pageSize : Math.max(0, to + 1 - Math.max(from, matched));
        const tailOutcome = await withQueryBudget(buildPoolQuery(answers, true, false, { cursor: { postedAt: tailAnchor.at, id: tailAnchor.id }, from: tailFrom, to: tailFrom + take, keyset: tailPageByCursor }));
        if (tailOutcome.kind === "ok" && !tailOutcome.result?.error) {
          const seenIds = new Set<string>(cappedJobs.map((j: any) => j.id)); // tier widening can add rows outside the pool
          const rawTail: any[] = tailOutcome.result?.data || [];
          // The probe row is counted BEFORE any id filtering: a probe that happens to be a row this page already
          // shows is still proof that the query had more rows, and filtering first reported the end of the list early
          // (QA, 11 Dec). The wrong side to be wrong on, because a lying end is what he photographed twice.
          tailHasNext = rawTail.length > take;
          // `seenIds` is this page; `servedBelow` is every row the walk already showed on an earlier page, carried in
          // the cursor (29 Dec 2026). The tail used to consult only the page in hand, so a row the ranked pages had
          // already served came back here - measured live: 18 of 18 repeats were a ranked page first and a tail page
          // again, never tail to tail, because the tail's anchor is a position in the POOL and a row served outside the
          // pool is not excluded by where the pool ends.
          const data: any[] = admitRows(rawTail).filter((j: any) => !seenIds.has(j.id) && !servedBelow.has(servedKey(j.id)));
          tailRows = data.slice(0, take);

        } else {
          log.warn("Unfiltered tail query failed; serving the ranked pool only");
          tailActive = false;
        }
      }
    }
    // The underfill continuation pool relaxes the ROLE gate, not a filter, and its rows carry no provenance. With
    // the ladder on it is a second, silent widening on top of the ladder's own, so the ladder replaces it (owner,
    // 13 Dec: nothing widens without saying so).
    if (!tierContinuationOn && !dbPaging && !tailActive && continuationPoolActive({
      flagOn: continuationFlagOn,
      hasCachedIds: Boolean(cachedIds),
      explicitFilters: hasExplicitFilterParams(searchParams),
      matchedCount: cappedJobs.length,
      pageSize,
    })) {
      underfillFilled = !continuationFlagOn;
      const matchedCount = cappedJobs.length;
      if (to + 1 >= matchedCount) {
        const contOutcome = await withQueryBudget(buildPoolQuery(answers, true));
        const { data: contData, error: contError } = contOutcome.kind === "timeout"
          ? { data: null, error: new Error("continuation query exceeded budget") }
          : contOutcome.result;
        if (contError) {
          log.warn("Continuation query failed; serving the matched list only", { error: contError.message || contError });
        } else {
          const seen = new Set<string>(cappedJobs.map((j: any) => j.id));
          continuationRows = rankContinuation(admitRows(contData).filter((j: any) => !seen.has(j.id)), answers, scoredAt, {
            roleExceptions: levelExceptionTerms(levelParam, answers.roles || []),
          });
        }
      }
      // Same per-company cap (3 in the first 30) over the whole composed list: continuation rows never flood a company.
      // Order first, then the per-company cap: the cap's promise is "3 in the first 30 of the served order", and
      // re-sorting after it would break that promise.
      const ordered = capJobsPerCompany(displayOrdered([...cappedJobs, ...continuationRows]), 3, 30);
      moreAfterMatches = to + 1 < ordered.length;
      paginatedJobs = ordered.slice(from, to + 1);
    } else {
      // A ranked page is the best of the rows not shown yet, with the same per-company cap page 1 gets (22 Dec): slicing
      // exactly pageSize skipped the cap, so one bulk importer took 20 of 25 rows on page 2 while page 1 held it to 3. The
      // cap reads past the page to backfill, and a row it passes over stays unnamed, so a later page still offers it.
      const rankedWindowRows: any[] | null = rankedOrder && !tailPageByCursor && !cursorPageServed && !dbPaging && !cachedIds && !poolWindowServed
        ? capJobsPerCompanyPage(rankedOrder, COMPANY_CAP_PER_PAGE, pageSize).page
        : null;
      // A cursor page is tail rows only: from/to describe a page number this request does not have.
      paginatedJobs = tailPageByCursor || cursorPageServed
        ? []
        : dbPaging
          // Row 1 (21 Dec): this branch served the database's order and scored the rows afterwards, so the page printed
          // numbers its own order contradicted. Score the page rows the same way the wire formatter does and order by
          // that number, exactly as the degraded pool branch above does - the cursor is unaffected because it mints
          // from dbPageRows' last row, not from the served order.
          ? orderByPrintedScore(dbPageRows, (row: any) => sharedRawScore(row, displayAnswersFor(row), isPro, scoredAt))
          : cachedIds
            ? cappedJobs
            : poolWindowServed
              ? displayOrdered(cappedJobs).slice(0, pageSize)
              : rankedWindowRows
                ? rankedWindowRows
                : displayOrdered(cappedJobs).slice(from, to + 1);
      // Strict rows past the pool are served in the query's own order, appended after the page like the tail's rows:
      // re-sorting them into tier 0 would let a score move a row across a page boundary, and a row served twice is
      // worse than a row served in recency order. Nothing on these rows is marked, because nothing about them relaxed.
      if (strictContinuationRows.length > 0 && !poolWindowServed) {
        // Rows the reader asked for, appended after the page like the tail's rows: re-sorting them into tier 0 would
        // let a score move a row across a page boundary, and a row served twice is worse than a row served in recency
        // order. Nothing on these rows is marked, because nothing about them relaxed.
        paginatedJobs = [...paginatedJobs, ...notAlreadyOnPage(paginatedJobs, strictContinuationRows)];
        totalCount = Math.max(totalCount, from + paginatedJobs.length + (strictContinuationHasNext ? 1 : 0));
      }
      if (tailActive) {
        // Owner, 11 Dec review: tail rows already came from a query that selected their columns. Hydrating them
        // stripped them to the narrow detail set ("Untitled Position" over "Verified Employer"), and the refill could
        // not see them at all. They are appended after hydration instead, untouched.
        tailPageRows = rankContinuation(tailRows, answers, scoredAt, {
          roleExceptions: levelExceptionTerms(levelParam, answers.roles || []),
        });
        paginatedJobs = [...paginatedJobs, ...notAlreadyOnPage(paginatedJobs, tailPageRows)].slice(0, pageSize);
      }
      // A page is a page (29 Dec 2026). The ranked window and the tail append were each bounded and their sum was
      // not, so a page that handed over to the tail answered with 50 rows for a pageSize of 25 - measured on a live
      // signed-in walk, page 9. The client renders what it is given, so the extra rows are not free: they are rows the
      // next page will offer again, because the cursor resumes from the served position and the tail was never
      // consulted for the rest. One invariant, applied once after both appends in this branch, so no later assembly
      // path can add rows back over the size.
      if (paginatedJobs.length > pageSize) paginatedJobs = paginatedJobs.slice(0, pageSize);
      if (tailActive) totalCount = Math.max(totalCount, from + paginatedJobs.length + (tailHasNext ? 1 : 0));
    }
    // Order, per-company cap, slice and the tail append. When the tail runs this also contains its own DB read, so a
    // page that reaches the end of the pool shows a larger compose than one that does not.
    serverTiming.push(`compose;dur=${Date.now() - composeStart}`);
    serverTiming.push(`rankcap;dur=${rankCapMs}`);

    // Row 73 miss: store the ranked id order (fail-open; the no-op adapter stores nothing).
    // A degraded answer is never frozen: a slow request that served one cheap row used to be stored for the whole TTL,
    // so the next request read that single row back and the slug appeared to answer differently seconds apart (QA, 12
    // Dec: ai answered 1 row and then 25). Length is deliberately not part of the test - a narrow filter really does
    // have three matches, and refusing to store it meant every repeat went back to a pool query for the same rows.
    // A zero-row answer is never stored. Length is deliberately not part of the test for a NON-empty list - a narrow
    // filter really does have three matches - but zero is the one length that cannot mean that: a healthy empty page is
    // far more often a transient (a pool read that returned nothing inside its budget, an eligibility predicate that
    // momentarily excluded everything) than a settled result, and storing it hands every request with this key an empty
    // feed for the entry's whole life. The pool edge cache above already refuses length 0 for the same reason.
    const cacheableList = !degradedReason && cappedJobs.length > 0;
    // A list filled by the underfill rule is not stored: the ranked-list cache holds matched ids only, so a repeat
    // request would lose the filled rows and differ from the first response.
    // A page continued with terminal ladder rows is not stored either, for the same reason as the underfill rule: those
    // rows were composed for this request, so the stored id list would not be what the ranker produced for the next one.
    if (!abandoned.value && cacheKeyInput && !cachedIds && !underfillFilled && ladderTailRows.length === 0 && cacheableList) {
      try {
        const tierOfRow = (id: string) => tierProvenance?.get(id)?.tier ?? (strictPoolIds.has(id) ? 0 : 1);
        const value = encodeRankedListValue({
          contractVersion: RANKED_LIST_CONTRACT, jobIds: cappedJobs.map((j: any) => j.id), scoredAt: new Date(scoredAt).toISOString(), ttlSeconds: RANKED_LIST_TTL_SECONDS,
          // The same tier rule displayOrdered uses, written down per id, so a replay reproduces the order and the pill.
          provenance: (cappedJobs as any[]).map((j) => ({
            id: String(j.id),
            tier: tierOfRow(String(j.id)),
            relaxations: ((tierProvenance?.get(String(j.id))?.relaxations ?? []) as string[]),
          })),
          revisions: { profileVersion: cacheKeyInput.profileVersion, filterSignature: filterSignature(cacheKeyInput.filters), poolVersion: cacheKeyInput.poolVersion, scoreRevision: cacheKeyInput.scoreRevision, salaryAudience: cacheKeyInput.salaryAudience, ladderConfigVersion: cacheKeyInput.ladderConfigVersion },
        });
        // A cache write is not worth a late page: it gets only what is left of the answer window.
        await settleWithin(
          getRedis({ url: getRuntimeEnv("UPSTASH_REDIS_REST_URL", cfEnv), token: getRuntimeEnv("UPSTASH_REDIS_REST_TOKEN", cfEnv) })
            .set(buildRankedListKey(cacheKeyInput), value, { exSeconds: RANKED_LIST_TTL_SECONDS }),
          Math.max(200, responseDeadline - Date.now()),
          null
        );
      } catch (cacheErr: any) {
        log.warn("Ranked-list cache write skipped", { error: cacheErr?.message || cacheErr });
      }
    }

    // Pro cards, details and the paid display score need the wide columns; fetch them for the returned rows only.
    // Tail rows are excluded: they carry their own columns already (see tailPageRows above).
    const pageRowsForHydration = tailPageRows.length > 0 ? paginatedJobs.slice(0, paginatedJobs.length - tailPageRows.length) : paginatedJobs;
    // The description map is started HERE, before hydration, and not after it (24 Dec). It used to wait for hydration
    // because hydration can REPLACE paginatedJobs with refilled rows - but the ids it waited for were almost always the
    // ids it already had, and the wait was serial. Measured live on a ranked Pro page: hydrate 808ms, then jobdesc
    // 901ms, with hydrateids n=25 calls=1, i.e. no refill at all, and the reader paid 1.7s for two reads of the same
    // twenty-five ids. Started here the two overlap; a refill is covered below by one small read for the rows the
    // first read never asked for. `jobDescReadMs` is captured inside the promise so the mark reports this read's own
    // cost rather than whatever it happened to be waiting behind.
    const jobDescStart = Date.now();
    const jobDescIdsAsked = new Set<string>(paginatedJobs.map((r: any) => String(r.id)).filter(Boolean));
    const jobDescBudget = Math.max(DESCRIPTION_READ_FLOOR_MS, Math.min(DESCRIPTION_READ_CAP_MS, tierDeadline - Date.now()));
    let jobDescReadMs = 0;
    // What the deferred read answered from, carried onto the timing line below (27 Dec 2026). A fast path that
    // silently fell back on every row and one that worked on a partly-filled column are the same latency and the
    // same payload without these two counts, which is the failure mode of a green workflow that queues nothing.
    let jobDescFromColumn = 0;
    let jobDescFromText = 0;
    // The budget's fallback used to be an empty map, which the reader could not tell from "this posting has no body".
    // It is now one `unavailable` entry per id asked for, so a timeout states itself instead of going quiet.
    // Which read it is depends on whether the page prints a score (rows 345 and 629, 1 Jan 2027).
    //
    // A signed-in page is scored from these rows after this read, so it reads the TEXT. Since 27 Dec it read only
    // `description_chars`: enough for the card's label, but it left `description` empty for every row whose body lives in
    // `job_descriptions`, so the card was scored without text that the detail of the same job was scored with. A guest's
    // page prints no score and keeps the length read.
    //
    // What was measured, on the newest 500 active jobs: 263 have an empty `jobs.description`; 64 of those have a body in
    // `job_descriptions`; 199 have no text in either place, about 40%. This read can reach the 64. Nothing here helps the
    // 199: they are still scored with no text, and a card and its detail then agree without the text having been read by
    // either. Two limits on those numbers: they are a sample of the newest active jobs, not the page this feed served; and
    // they show that the input is empty, not what a score made without text is worth.
    const pageIsScored = isPro || isSignedIn;
    const readPageDescriptions = async (ids: string[]): Promise<DeferredDescriptionReadResult> =>
      pageIsScored
        ? { map: await readStoredDescriptions(supabaseAdmin, ids), fromColumn: 0, fromText: ids.length }
        : readDeferredDescriptions(supabaseAdmin, ids);
    const descMapPromise = (jobDescIdsAsked.size > 0
      ? raceWithBudget(readPageDescriptions([...jobDescIdsAsked]), jobDescBudget, { map: unavailableStoredMap([...jobDescIdsAsked]), fromColumn: 0, fromText: 0 })
      : Promise.resolve({ map: unavailableStoredMap([]), fromColumn: 0, fromText: 0 })
    ).then((r) => { jobDescReadMs = Date.now() - jobDescStart; jobDescFromColumn = r.fromColumn; jobDescFromText = r.fromText; return r.map; });
    if (isPro && hasServiceKey && pageRowsForHydration.length > 0) {
      const hydrateStart = Date.now();
      timing.begin("hydrate");
      // One deadline for the whole hydration, not one per call: hydrateProPage may ask more than once (the page,
      // then refills), and a stalled database must not get a fresh budget for each ask. The request ceiling is the
      // last word: hydration is decoration on rows already in hand, so it gets whatever is left of the answer window
      // and the page goes out unhydrated rather than late.
      const hydrateDeadline = cappedBy(Date.now() + HYDRATE_BUDGET_MS);
      // The company mark rides on its own read, not on the hydration below. Hydration is budget-bounded and a miss
      // serves the page unhydrated (the catch underneath), which took the logo down with it: 62.1% of active jobs have
      // a companies.logo_url while only 3.0% carry one on the job row, so an unhydrated page shows almost no logos at
      // all - logos on some cards and none on most, on the same page (measured 24 Dec, and the shape the reader
      // reported). This read is small, starts here so it runs ALONGSIDE hydration rather than after it, and fails open
      // to the page exactly as it stands. Rows that a refill adds come from hydration and already carry their mark.
      const logoStart = Date.now();
      let logoReadMs = 0;
      const logoPageIds = paginatedJobs.map((row: any) => String(row.id));
      const logoMarkPromise: Promise<Map<string, string>> = (async () => {
        try {
          if (logoPageIds.length === 0) return new Map<string, string>();
          const outcome = await withQueryBudget(
            supabaseAdmin.from("jobs").select(LOGO_MARK_COLS).or(VISIBLE_SOURCE_FILTER).in("id", logoPageIds),
            undefined,
            cappedBy(Date.now() + LOGO_BUDGET_MS)
          );
          if (outcome.kind === "timeout") {
            log.warn("Company logo read missed its budget; cards keep the mark they already had", { budgetMs: LOGO_BUDGET_MS });
            return new Map<string, string>();
          }
          const rows: any[] = (outcome.result && outcome.result.data) || [];
          const map = new Map<string, string>();
          for (const r of rows) {
            const mark = r?.companies?.logo_url;
            if (r?.id && mark) map.set(String(r.id), String(mark));
          }
          return map;
        } catch (logoErr: any) {
          log.warn("Company logo read failed; cards keep the mark they already had", { error: logoErr?.message || String(logoErr) });
          return new Map<string, string>();
        }
      })().then((m) => { logoReadMs = Date.now() - logoStart; return m; });
      // What hydration is actually asked for, and in how many calls. The slice is otherwise only inferable as total
      // minus strict minus tier, and the page's row count is not that number: tail rows are excluded from the page
      // slice, and a refill asks for the rest of the pool rather than for the one row it is replacing.
      let hydrateIds = 0;
      let hydrateCalls = 0;
      const hydrate = async (ids: string[]) => {
        hydrateIds += ids.length;
        hydrateCalls += 1;
        const outcome = await withQueryBudget(
          supabaseAdmin
            .from("jobs")
            .select(PRO_HYDRATE_COLS).or(VISIBLE_SOURCE_FILTER)
            .in("id", ids)
            // Same eligibility as the candidate query: a job that went inactive after it was ranked is not returned.
            .eq("status", "active")
            .eq("is_active", true),
          undefined,
          hydrateDeadline
        );
        if (outcome.kind === "timeout") throw new Error(`Pro hydration exceeded its ${HYDRATE_BUDGET_MS}ms budget`);
        const { data: details, error: detailError } = outcome.result;
        if (detailError) throw detailError;
        // Narrow detail rows only: hydrateProPage merges each onto the row the page was built from, which for a tail
        // row is the row on the page rather than anything in the ranked pool.
        return new Map<string, any>((details || []).map((d: any) => [String(d.id), d]));
      };
      try {
        // Owner, 11 Dec: a hydration miss used to shorten the page (25 ranked rows came back as 19 cards) while the
        // pool still held hundreds. The eligibility check stays; the page refills from the pool instead of shrinking.
        const hydrated = await hydrateProPage({
          pageRows: pageRowsForHydration,
          // Only the rows after this page can refill it: walking the whole ranked list would re-serve page 1's first row
          // on page 2 and still look like the right count.
          refillRows: cappedJobs.slice(to + 1),
          hydrate,
          idOf: (row: any) => String(row.id),
        });
        paginatedJobs = [...hydrated.rows, ...tailPageRows];
        if (hydrated.refilled > 0 || hydrated.dropped > 0) {
          log.warn("Pro page refilled after hydration misses", { dropped: hydrated.dropped, refilled: hydrated.refilled, returned: paginatedJobs.length });
        }
      } catch (detailError: any) {
        // A hydration read must not be able to hold the feed for 30 seconds, and it must not turn a page that is
        // already ranked and in hand into "Couldn't load jobs". The rows go out as they were built - without the
        // Pro detail columns or the display score - which is a thinner card, never an error page. paginatedJobs is
        // untouched here on purpose: hydrateProPage returns a new array, so the unhydrated one is still the page.
        log.warn("Pro hydration failed or missed its budget; serving the page unhydrated", {
          error: detailError?.message || String(detailError),
          budgetMs: HYDRATE_BUDGET_MS,
          remainingMs: Math.max(0, responseDeadline - Date.now()),
        });
      }
      // Applied whichever way hydration went: the mark is filled on rows that came back without one, and a row that
      // already has one keeps it. A miss here leaves the page exactly as it would have been.
      const logoMarkById = await logoMarkPromise;
      if (logoMarkById.size > 0) {
        paginatedJobs = paginatedJobs.map((row: any) => {
          if (row.companyLogoUrl) return row;
          const mark = logoMarkById.get(String(row.id));
          return mark ? { ...row, companyLogoUrl: mark } : row;
        });
      }
      // The logo read's OWN duration. It is awaited after hydration, so `Date.now() - logoStart` here would have
      // reported hydration's duration whenever hydration was the slower of the two - a mark naming someone
      // else's cost is worse than no mark, because it gets quoted as fact.
      serverTiming.push(`logo;dur=${logoReadMs}`);
      // Always emitted, whichever way hydration went: without it the hydration slice can only be inferred as
      // total minus strict minus tier, and that residual also holds the pre-pool reads and formatting.
      serverTiming.push(`hydrate;dur=${Date.now() - hydrateStart}`);
      // How much that slice was asked to do, which its duration cannot say: 500ms carrying 25 ids in one call is a
      // different fact from 500ms carrying the page plus a refill of the rest of the pool in two.
      serverTiming.push(`hydrateids;dur=0;desc="n=${hydrateIds},calls=${hydrateCalls}"`);
    }

    // Collected here, after hydration has had its say. In the common case the map was started before hydration and is
    // already in hand, so this costs nothing. A refill can add rows the first read never asked for; those get ONE small
    // second read rather than the whole page being read again. The test is against the ids ASKED, not against the map's
    // contents: a row with no stored body is legitimately absent from the map, and testing the map would re-read it on
    // every page for ever.
    {
      const descMap = await descMapPromise;
      const finalIds = paginatedJobs.map((r: any) => String(r.id)).filter(Boolean);
      const uncovered = finalIds.filter((id) => !jobDescIdsAsked.has(id));
      if (uncovered.length > 0) {
        const refillStart = Date.now();
        const refillBudget = Math.max(DESCRIPTION_READ_FLOOR_MS, Math.min(DESCRIPTION_READ_CAP_MS, tierDeadline - Date.now()));
        const refill = await raceWithBudget(readPageDescriptions(uncovered), refillBudget, { map: unavailableStoredMap(uncovered), fromColumn: 0, fromText: 0 });
        for (const [id, read] of refill.map) descMap.set(id, read);
        serverTiming.push(`jobdesc2;dur=${Date.now() - refillStart};desc="ids=${uncovered.length},fromColumn=${refill.fromColumn},fromText=${refill.fromText}"`);
      }
      for (const row of paginatedJobs as any[]) {
        hydrateScoreInputRow(row, descMap.get(String(row.id)));
      }
      serverTiming.push(`jobdesc;dur=${jobDescReadMs};desc="ids=${jobDescIdsAsked.size},fromColumn=${jobDescFromColumn},fromText=${jobDescFromText},refill=${uncovered.length}"`);
    }

    timing.rows("rankedRows", cappedJobs.length);
    // Owner, 14 Dec: the category the reader picked decides what the list is; the score decides the order inside it.
    // A row from another category never outranks a row from the one they asked for, however well it scores. This is the
    // server half of the same rule the jobs page applies, so the order cannot differ between the page and the wire.
    if (categoryResolution.kind === "resolved") {
      paginatedJobs = orderByExactCategory(paginatedJobs, categoryResolution.key);
    }

    timing.rows("returnedRows", paginatedJobs.length);
    timing.begin("format");

    // Build company group ID map for non-Pro responses to prevent company_id leakage
    // Fails closed with 503 if HMAC secret is missing or unavailable
    let listGroupIds = new Map<string, string>();
    if (!(isPro && hasServiceKey)) {
      try {
        const secret = getRuntimeEnv(COMPANY_GROUP_SECRET_ENV, cfEnv) || process.env[COMPANY_GROUP_SECRET_ENV];
        listGroupIds = await buildCompanyGroupIdMap(paginatedJobs.map((r: any) => r.company_id), secret);
      } catch (groupErr: any) {
        log.error("Company group secret unavailable; refusing non-Pro response in /api/jobs/recommended", {
          error: groupErr?.message || groupErr,
        });
        return respond(
          { error: "Database service unavailable", jobs: [], totalCount: null },
          { status: 503 }
        );
      }
    }

    // Format response according to entitlement (Masked for Free, Unmasked for Pro)
    tierProvenance = markDegradedRows(paginatedJobs as any[], tierProvenance, degradedReason, cheapReadRows.length > 0
      ? { ids: new Set(cheapReadRows.map((j) => String(j.id))), dropped: droppedByCheapRead() }
      : undefined);
    // What the boundary is drawn from, per row. A bridged chip (cyber-security, mobile-dev) is answered entirely by
    // title terms because ingestion never writes those slugs, so its rows are stored devops, engineering or other and
    // no value set can name them - the fact is per row, not per request. The stamp comes from the same spec the query
    // above used, through the same module, so it cannot disagree with the filter that admitted the row: a row the
    // predicate accepted is above the boundary, and a row it would reject (anything the ladder relaxed in, a tail or
    // continuation row) stays below it.
    const appliedCategorySpec = categoryResolution.kind === "resolved"
      ? categoryFilterSpec(categoryResolution.key) ?? { categories: [categoryResolution.key], terms: [], exclude: [], allow: [] }
      : null;
    const categoryMatchOf = (row: any): boolean | undefined => appliedCategorySpec
      ? matchesCategorySpec({ category: row?.category, title: row?.title }, appliedCategorySpec)
      : undefined;

    /**
     * The return state: one open card, the rest masked, for every signed-in Free reader.
     *
     * Owner, 16 Dec, verbatim: "Free me 1st card free rakho usme tap kare to paywall. Ye rule rakho". The rule was
     * already built but it was gated on the post-onboarding demo timestamp, so for a Free reader who never finished
     * that demo it had never once fired - which is how the owner came to report it as missing. The gate is now the
     * plan alone: signed in and not Pro. Still server-asserted and still not askable: no query parameter, header or
     * client flag produces an unmasked row. A Pro reader never gets it - they see everything already.
     */
    const openCardForFreeReader = isSignedIn && !isPro;
    /**
     * Which row the one open card belongs to.
     *
     * Owner, 15 Dec: he sent a photo of the live feed where the top card was masked and the open one sat third. This
     * route already opened index 0 AFTER ordering its page (orderPageRows at the window, then the exact-category
     * ordering), so index 0 was this array's top row. The browser then re-sorts the merged list with
     * compareByRecommendedRanking (page.tsx), and that comparator keys on the number the row PRINTS rather than the raw
     * score this page is ordered by, breaking ties by id ascending where pageOrder.ts breaks them descending. Two
     * orders, so the open row has to be the first row of the page in the READER's order, decided with the same
     * comparator module the browser uses so the two cannot drift apart.
     */
    // Owner, 19 Dec 2026: "unhe har jobs me but starting ka 5 blur nhi hona chyiye uska sara details dikhana chyiye" -
    // the first five rows of the reader's own page are open, the rest masked, and the five belong to the category they
    // asked for. This replaces the single open card of 16 Dec; the gate above it is unchanged (signed in, not Pro,
    // page 1), so no query parameter, header or client flag can widen it, and a Pro reader still gets everything.
    // Live, 20 Dec 2026: a degraded page served 25 cards and not one of them was open. The picker was handed
    // `paginatedJobs.filter(row => row.comp_masked !== true)`, and on this path every row arrives already masked, so the
    // candidate list was empty and the window had nothing to open. The deadline fallback had already been fixed for the
    // same reason (it calls the picker itself); this branch is the pool-degraded one, which is the page a reader sees
    // when the ranked read times out, and it is the one they see most often.
    //
    // The rows here are the raw page: the mask is applied below, per row, in formattedJobs. So the picker can decide the
    // window from them, and the open branch reads the row's own company, place and pay. A row with nothing to show still
    // prints nothing rather than inventing a value.
    const openRowIds: string[] = openRowIdsForPage(
      [...paginatedJobs],
      {
        enabled: openCardForFreeReader,
        page,
        roleKey: (row: any) => cardKey({ id: String(row.id), company: row.company ?? null, companyGroupId: row.company_id ? String(row.company_id) : (row.companyGroupId ? String(row.companyGroupId) : null), title: row.title ?? null }),
        compare: (a: any, b: any) => compareByRecommendedRanking(
          { ...a, matchScore: sharedDisplayScore(a, displayAnswersFor(a), isPro, scoredAt), postedAt: a.posted_at ?? null, tierProvenance: tierProvenance?.get(a.id) },
          { ...b, matchScore: sharedDisplayScore(b, displayAnswersFor(b), isPro, scoredAt), postedAt: b.posted_at ?? null, tierProvenance: tierProvenance?.get(b.id) },
          null,
        ),
      },
    );
    const openRowIdSet = new Set(openRowIds);
    /**
     * The one open card's company mark.
     *
     * A Free reader's candidate query is narrow on purpose and carries no company join, so the open row had the
     * company's NAME and nothing to draw beside it: the card fell back to a letter tile even when that company had a
     * hosted mark. What this does NOT do is widen anything. Only the row this route has already decided to open is
     * read, and only its logo comes back, so the entitlement rule is exactly the one the demo patch set: a masked row
     * is never enriched, and no row that was not already open can gain identity from this read.
     *
     * Cost, accounted for rather than hidden: one primary-key read, issued only when there IS an open row (signed-in
     * Free, demo recorded, page 1) - a request with no open row issues none, so the narrow Free path is unchanged.
     * It runs behind its own deadline and fails soft: a miss or a timeout leaves the card exactly as it is today.
     *
     * One correction, measured rather than assumed (independent review, 15 Dec): this read is NOT skipped when little
     * time remains. withQueryBudget does skip below the floor, but this call passes cappedBy(now + FLOOR + budget), and
     * cappedBy returns the uncapped deadline when the response ceiling is already inside the floor. In that case the
     * read is still issued with its small budget and can finish up to that budget past the ceiling, after the deadline
     * wrapper has already answered the reader. The effect is a wasted read, never a late page and never a 503.
     */
    const openRowLogoById = new Map<string, string>();
    // The same read carries the open row's apply destination (21 Dec): without it the card offered to apply and then
    // answered with the paywall. Read for the row already decided open, and for that row only.
    const openRowApplyUrlById = new Map<string, string>();
    if (openRowIds.length > 0) {
      // The deadline carries the read floor so the attempt is not skipped outright when the pool has spent the tier
      // budget; the cap is what actually bounds the wait, and it is the small number above.
      const logoDeadline = cappedBy(Date.now() + CONTINUATION_QUERY_FLOOR_MS + OPEN_ROW_LOGO_BUDGET_MS);
      const logoOutcome = await withQueryBudget(
        // Same visible-source rule as every other read of this table: the row already came from the filtered pool,
        // so this can only pass, and the guard in sourcePolicyCoverage keeps its meaning for this read too. The status
        // predicate rides along for the same reason: every read of this table carries it, the partial indexes are
        // keyed on it, and a by-id read that dropped it would be the one read a blanket guard could not cover.
        supabaseAdmin.from("jobs").select(OPEN_ROW_HYDRATE_COLUMNS).or(VISIBLE_SOURCE_FILTER).eq("status", "active").in("id", openRowIds),
        OPEN_ROW_LOGO_BUDGET_MS,
        logoDeadline,
      );
      if (logoOutcome.kind === "ok") {
        for (const readRow of (logoOutcome.result?.data as any[]) || []) {
          const mark = readRow?.companies?.logo_url;
          if (typeof mark === "string" && mark.trim()) openRowLogoById.set(String(readRow.id), mark.trim());
          const applyUrl = readRow?.apply_url;
          if (typeof applyUrl === "string" && applyUrl.trim()) openRowApplyUrlById.set(String(readRow.id), applyUrl.trim());
        }
      }
    }
    // Instrumentation only (owner-approved, 15 Dec): `?scoreDebug=1` attaches the parts each printed number was
    // made of, so a flat feed can be read instead of argued about. A request without the param computes nothing
    // extra and gains no field; the flag travels in the URL, so the edge cache never serves one answer for the other.
    // Diagnostic output for the scoring lane only: the param alone is not enough, this deployment has to turn it on
    // with CM_SCORE_DEBUG=1 (main, 15 Dec, after the field turned out to be reachable in production).
    const scoreDebug = scoreDebugEnabled(req);
    const scoreDebugFor = (row: any) => {
      const answers = displayAnswersFor(row);
      return {
        raw: sharedRawScore(row, answers, isPro, scoredAt),
        display: sharedDisplayScore(row, answers, isPro, scoredAt),
        parts: sharedDisplayBreakdown(row, answers, isPro, scoredAt),
        inputs: answers
          ? {
              roles: answers.roles?.length ?? 0,
              experienceLevel: answers.experienceLevel ?? null,
              resumeRoles: answers.resumeProfile?.preferredRoles?.length ?? 0,
              resumeJobTitles: answers.resumeProfile?.jobTitles?.length ?? 0,
              resumeSkills: answers.resumeProfile?.skills?.length ?? 0,
            }
          : null,
      };
    };

    /**
     * Rows appended after the page, minus the ones the page already holds.
     *
     * Live, 20 Dec 2026, degraded read: cards 1 and 2 were the same posting on every visible field - title, employer,
     * place, score, age, salary, seniority. The continuation and tail appends below were written knowing "a row served
     * twice is worse than a row served in recency order", but nothing checked: a row that the page's own read already
     * held came back in the continuation set and was appended a second time. On the ranked path the two copies usually
     * differ (one open, one masked, different scores) or fold into one card; on a degraded page every row is masked and
     * identical, so the pair renders as two identical cards at the top.
     *
     * Identity is the id, and nothing else: two genuinely different postings that happen to share a title are not this
     * function's business - the client fold decides those, and it deliberately keeps masked rows apart.
     */
    function notAlreadyOnPage(page: any[], appended: any[]): any[] {
      const seen = new Set(page.map((row) => String(row?.id ?? "")));
      const out: any[] = [];
      for (const row of appended) {
        const id = String(row?.id ?? "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        out.push(row);
      }
      return out;
    }

    // Collected here, after the pool has had its time, rather than before it: the read was started the moment the
    // first two attempts missed, so by now it has usually landed and costs the reader nothing. Bounded by the request's
    // own deadline, so it can never turn a slow page into a timeout, and skipped entirely when the first read answered.
    //
    // What it fixes (owner report, 22 Dec): the answers are built BEFORE the pool, so a resume that arrived after them
    // was simply lost and the page went out with no numbers. Patching the answers here is enough because every row's
    // score is computed at formatting time, from these same objects - the pool's column choice was made without the
    // resume, which costs at most a skills part the row's text cannot evidence, never the number itself.
    if (lateResumeRead) {
      const lateResume = await settleWithin(
        lateResumeRead,
        Math.max(0, Math.min(LATE_RESUME_COLLECT_MS, responseDeadline - Date.now())),
        null
      );
      if (lateResume && hasResumeSignals(lateResume as OnboardingAnswers["resumeProfile"])) {
        if (displayAnswers) displayAnswers.resumeProfile = lateResume as OnboardingAnswers["resumeProfile"];
        if (!answers.resumeProfile) answers.resumeProfile = lateResume as OnboardingAnswers["resumeProfile"];
        resumeUnread = false;
        resumeHeaderWord = "present";
        serverTiming.push("lateresume;dur=collected");
      } else {
        // Still nothing: the page goes out as it does today, and the error log at the end of this handler is what makes
        // it visible instead of a screen of placeholders nobody was told about.
        serverTiming.push("lateresume;dur=missed");
      }
    }

    // Main, 23 Dec 2026: three in four of the newest cards showed no description while the site had the text. The
    // posting body lives in job_descriptions.description_text for the ats pipeline (74.66% of the 5,000 newest active
    // rows), and jobs.description is the column the small board sources write; 0.86% carry both. This route read the
    // column only, so the card showed nothing. The search route has hydrated from the table since 19 Dec and hydrates
    // the ids on the PAGE (search/route.ts:2649, after its own slice at :2100); this is the same read, for the same
    // ids. It is deliberately here and not at the pool: the first deploy read the POOL's ids (up to 500 rows), the
    // bodies are large, and the read could not fit in the cap - measured live as jobdesc;dur=1200 on every request,
    // the cap firing, the map empty, the page unchanged, and the reader paying 1.1-1.3s for it.
    // (The description map now runs above, alongside hydration: see the `descMapPromise` block. The serial version
    // that read the page's ids here, after hydration had finished, was the 901ms second half of a 1.7s wait.)

    const formattedJobs = enforceOpenRowCount(paginatedJobs.map((row: any) => {
      // The taxonomy the filter actually selected on, when a job-function pick is active (main, 24 Dec). The card
      // printed `category` - the old 23-value classifier - under a chip that filtered on `job_function_category`,
      // the 19 Jobright categories, so under Healthcare 12 of 100 rows read other/engineering/sales/data/hospitality
      // and the card contradicted the filter the reader had just picked.
      // Where it rode only when a pick was active and the card fell back to `category` otherwise, it now rides on
      // every signed-in read (29 Dec): the label chain reads the section, then a rules classification, then this,
      // and never the legacy column. The block moved here with the field.
      // jobs_public has no job-function column. Keep the explicit null on that path.
      // With a service key, only signed-in readers (Free and Pro) get the three label inputs.
      const cardLabelFields = !hasServiceKey ? { jobFunctionCategory: null } : isSignedIn ? {
        categorySource: row.category_source ?? null,
        jobFunctionSection: row.job_function_section ?? null,
        jobFunctionCategory: row.job_function_category ?? null,
      } : {};
      const categoryMatch = categoryMatchOf(row);
      const openTopRow = openRowIdSet.has(row.id);
      // The helper needs the row's address to recognise Keka when the read carries no source.
      const originalSalary = salaryForDisplay({ ...row, apply_url: row.apply_url ?? openRowApplyUrlById.get(String(row.id)) });
      const displaySalary = originalSalary;

      if (isPro && hasServiceKey) {
        // One computation, three fields (20 Dec): `matchScore` and `scoreBasis` used to call sharedDisplayScore
        // separately for the same row, so a row could ship a number with a basis that says it has none. Two calls for
        // one value can disagree; one call cannot. `scoreRevision` keeps its own call because it hashes the inputs the
        // score was computed from, not the score.
        const servedRowScore = sharedDisplayScore(row, displayAnswersFor(row), isPro, scoredAt);
        return withLockedFields({
          id: row.id,
          title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
          company: row.company || "",
          companyId: row.company_id || null,
          company_id: row.company_id || null,
          location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
          date: formatPostedDate(row.posted_at),
          salary: displaySalary || "",
          salary_display: displaySalary,
          salary_original: originalSalary,
          category: row.category || "other",
          ...cardLabelFields,
          remote: Boolean(row.remote),
          remoteScope: row.remote_scope || undefined,
          remoteEligibility: row.remote_eligibility || undefined,
          country: displayCountry(row.country_code, row.country),
          type: wireJobType(row.job_type),
          directSource: Boolean(row.verified ?? true),
          applyUrl: row.apply_url || "",
          applyDestination: classifyApplyDestination(row.apply_url || ""),
          // Derived from the FULL row BEFORE the lean strip (the client used to compute these from the row's own skills/description).
          role_category: row.role_category || detectRoleCategory(row.title || "Untitled Position", row.category || "engineering", row.skills),
          // Lean list row: the description and raw skills stay server-side (scoring above already read them); detail is fetched on open.
          // The state the body read came to, carried on the row the reader gets (25 Dec 2026). Both routes hydrated the
          // row and then built the payload field by field, so the state was written and dropped on the way out: a card
          // could not say whether a posting has no body or the body was never read. Cell 4 of cardDetailOneNumber
          // asserts this field, which is why it caught it.
          descriptionState: row.descriptionState ?? null,
          ...leanProListFields(row),
          postedAt: row.posted_at ?? null,
          firstSeenAt: row.first_seen_at ?? null,
          companyDomain: row.companies?.domain || null,
          companyLogoUrl: row.companies?.logo_url || null,
          logoUrl: row.logo_url || row.companies?.logo_url || null,
          logo_url: row.logo_url || row.companies?.logo_url || null,
          // Every served row prints its number, broader tiers included (owner, 13 Dec: "Broader me bhi lagao score -
          // har time har job ke liye dikhna chahiye"). The tier still decides the position, so a broader row can print
          // a higher number below an exact one; the card's "Broader match" pill is what explains that.
          matchScore: servedRowScore,
          scoreBasis: scoreBasisOf(servedRowScore),
          /* The parts the printed number was made of, computed HERE, from the full row (21 Dec). The feed computed
             the number from the full row and sent no breakdown with it, so a row opened from the feed had nothing
             to draw the four tiles from. Search and the Pro list have sent this field all along; the feed did not.
             Measured on the Pro account, build de09ba22df8a: ReactNative Developer printed 73% GOOD MATCH with the
             posting's body naming Javascript, React Native, Redux and Design Patterns. */
          matchBreakdown: (isPro || isSignedIn) ? sharedDisplayBreakdown(row, displayAnswersFor(row), isPro, scoredAt) : null,
          // Same gate as the fallback's (night of 20 Dec): the revision hashes the inputs a score was computed from, so
          // a row with no computed score has no inputs to hash and no revision to carry. Stamped unconditionally it read
          // as a contradiction next to `matchScore: null` - "13.f.90a4be5f.a-1ddb7dcd" on a pool-timeout row cost one
          // diagnosis two exchanges on 20 Dec - and it made "revision present" unreadable as evidence for which case a
          // read was in. The stamp now means "a score was computed".
          scoreRevision: servedRowScore === null ? null : scoreInputRevision(row, true, scoredAt, displayAnswersFor(row)),
          ...(scoreDebug ? { scoreDebug: scoreDebugFor(row) } : {}),
          ...(tierProvenance ? { tierProvenance: tierProvenance.get(row.id) } : {}),
          ...(categoryMatch === undefined ? {} : { categoryMatch }),
        }, lockOn, true);
      }

      // Guest / Free masked format — ZERO paid data leakage
      // Same one-computation rule as the Pro shape above, and this is the shape a Free reader's cards read.
      const maskedRowScore = (isPro || isSignedIn) ? sharedDisplayScore(row, displayAnswersFor(row), isPro, scoredAt) : null;
      const maskedRow = withLockedFields({
        id: row.id,
        title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
        company: "Verified Employer",
        companyGroupId: row.company_id ? listGroupIds.get(row.company_id) ?? null : null,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        date: formatPostedDate(row.posted_at),
        salary: isSignedIn ? (displaySalary || "") : "",
        salary_display: isSignedIn ? displaySalary : null,
        salary_original: isSignedIn ? originalSalary : null,
        category: row.category || "other",
        ...cardLabelFields,
        remote: Boolean(row.remote),
        remoteScope: row.remote_scope || undefined,
        remoteEligibility: row.remote_eligibility || undefined,
        country: displayCountry(row.country_code, row.country),
        type: wireJobType(row.job_type),
        directSource: Boolean(row.verified ?? true),
        applyUrl: "",
        applyDestination: classifyApplyDestination(""),
        description: "",
        // The state the body read came to, carried on the row the reader gets (25 Dec 2026). Both routes hydrated the
        // row and then built the payload field by field, so the state was written and dropped on the way out: a card
        // could not say whether a posting has no body or the body was never read. Cell 4 of cardDetailOneNumber asserts
        // this field, which is why it caught it.
        descriptionState: row.descriptionState ?? null,
        // The card's years chip, derived here from the row the select now carries (25 Dec 2026). The Pro shape gets
        // this from leanProListFields; the masked shape is built by hand and never had it, so a Free card fell back to
        // "0+ years" on every row even once the pair was on the row. One derivation (experienceFact), both shapes.
        experience: experienceFact(row),
        skills: [],
        postedAt: row.posted_at ?? null,
        firstSeenAt: row.first_seen_at ?? null,
        logoUrl: null,
        logo_url: null,
        // Signed-in Free gets the number the shared scorer computes on the full row. The third argument below is `isPro`,
        // so includePaidInputs is false for a Free reader - but that parameter does not reach the number: it is
        // underscored and unused in sharedDisplayScore (src/lib/jobs/displayScore.ts:128, since #3020), and it was
        // already unused for the number before that. What is withheld from a Free reader is this object's own fields -
        // description, skills and salary, emptied above - and that happens AFTER the number was computed from `row`.
        // The strip the flag still describes lives in sharedDisplayBreakdown, which is the bars, not the number.
        // Guests stay null.
        // The tier no longer suppresses the number here either: every served row on a signed-in answer carries one.
        matchScore: maskedRowScore,
        scoreBasis: scoreBasisOf(maskedRowScore),
        // Same gate, masked shape: a guest carries no score and a Free reader with no parsed resume carries none, so
        // neither carries a revision either.
        scoreRevision: maskedRowScore === null ? null : scoreInputRevision(row, false, scoredAt, displayAnswersFor(row)),
        ...(scoreDebug ? { scoreDebug: scoreDebugFor(row) } : {}),
        ...(tierProvenance ? { tierProvenance: tierProvenance.get(row.id) } : {}),
        ...(categoryMatch === undefined ? {} : { categoryMatch }),
      }, lockOn, false);

      if (!openTopRow) return maskedRow;
      // The one open card, read back from the same row the server withheld: nothing here is invented, and a row the
      // server itself masked stays masked because there is nothing honest to print for it.
      return {
        ...maskedRow,
        company: row.company || "",
        companyId: row.company_id || null,
        company_id: row.company_id || null,
        companyGroupId: row.company_id ? listGroupIds.get(row.company_id) ?? null : null,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        salary: displaySalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
        comp_masked: false,
        companyDomain: row.companies?.domain || null,
        // The row's own company mark, read above for this one row only. Nothing else on the page is hydrated.
        // Safe to drop the old `row.companies?.logo_url` fallback only because this branch runs for the one open Free
        // row and nobody else: every other reader takes the Pro branch or the masked branch, so a later change to the
        // gate that let another reader in here would have to bring its own mark with it.
        // The employer's own apply destination, from the same one-row read. Blank when the row carries none, which
        // leaves the card's locked button in place rather than inventing a target.
        applyUrl: openRowApplyUrlById.get(String(row.id)) ?? "",
        applyDestination: classifyApplyDestination(openRowApplyUrlById.get(String(row.id)) ?? ""),
        companyLogoUrl: openRowLogoById.get(String(row.id)) ?? null,
        logoUrl: openRowLogoById.get(String(row.id)) ?? row.logo_url ?? null,
        logo_url: openRowLogoById.get(String(row.id)) ?? row.logo_url ?? null,
      };
    }), {
      // Owner, 19 Dec (via main): the count is the rule, not a builder's opinion. For a signed-in Free reader exactly
      // OPEN_ROWS_PER_CATEGORY rows of page one stay open and every other row is masked here, whatever the builder
      // above decided and whether or not a resume, preferences or a score exists. Pro is untouched, and a guest's page
      // carries no open row. Live the same day: one shape opened five, another opened none, and a page served after a
      // resume opened all of them.
      paid: isPro,
      signedIn: Boolean(signedInUserId),
      page,
      mask: (job: any) => ({
        ...job,
        company: "Verified Employer",
        companyGroupId: job.companyGroupId ?? null,
        location: "",
        salary: "",
        salary_display: null,
        salary_original: null,
        applyUrl: "",
        applyDestination: classifyApplyDestination(""),
        description: "",
        // The state survives the mask: the text is emptied here, but whether a body exists is not paid data, and a
        // card that cannot tell "no body" from "never read" is the defect this whole change is about. The mask
        // receives the row this page already built, so the state comes from it rather than from a scope it left.
        descriptionState: job.descriptionState ?? null,
        // The mask receives the row this page already built, and that row now carries the label: the text is emptied
        // here, the years answer is not paid data, and a masked card that lost it would print "0+ years" - the live
        // defect this change fixes. `row` is not in scope in this callback; `job` is.
        experience: job.experience ?? null,
        skills: [],
        logoUrl: null,
        logo_url: null,
        companyDomain: null,
        companyLogoUrl: null,
        comp_masked: true,
      }),
    });

    // Owner, 13 Dec: a widened row is never silent. The rungs that actually put rows on THIS page are named in the
    // body (`relaxed.rungs`, `relaxed.labels`) and in the x-cm-relaxed header, and every row still carries its own
    // tierProvenance, so the card can say why it is there.
    // Owner, 14 Dec: a pool fallback that carries rows is still a fallback, and for that one the reader is never shown
    // the word "degraded" or a banner. Every row it served is marked the way a widened row is marked - the pill the
    // card already renders, with a reason that says the list is wider because search was slow - so the page is honest
    // without a warning strip. The deadline fallback is the exception and keeps its own notice: it never ranked
    // anything, so its rows cannot carry a number or a pill that would be true. A row that already carries its own
    // rungs keeps them: a relaxed row's own reason is more specific than this one.
    // Put back into ladder order: the page is served in score order, so the order rows arrive in says nothing about
    // which filter gave way first, and this summary must never claim the country opened before the category.
    const servedRelaxations = countryReadDropped.length > 0 ? countryReadDropped : orderRelaxations(Array.from(new Set(
      paginatedJobs.flatMap((j: any) => {
        const reasons = tierProvenance?.get(j.id)?.relaxations ?? [];
        return (reasons[0] as string) === DEGRADED_RELAXATION ? reasons : reasons.slice(0, 1);
      }),
    )));
    // A (owner, 13 Dec): a degraded answer with no rows is a failure dressed as a success. Measured live on build
    // 0b3a67ed: 2 of 5 sequential and 4 of 8 concurrent personalized requests answered 200 with jobs: [] and
    // x-cm-degraded: pool-timeout-fallback, because the cheap fallback's newest rows were all removed by the reader's
    // own eligibility filter AFTER the "we served something" decision was made on the raw query rows. Emptiness is
    // judged here, on the page that is actually going out, so every later stage (tail, continuation, ladder) still
    // gets its chance to fill it first. A healthy empty page (no degraded reason) is untouched.
    if (formattedJobs.length === 0 && degradedReason && from >= RECOMMENDED_POOL_SIZE && !poolReadHasFailed) {
      // Same rule as the cheap-read branch above: a window that starts past the ranked pool cannot be reached by
      // retrying, so the answer is the end of the list rather than a retry prompt the caller can never satisfy.
      log.warn("Degraded answer composed to zero rows past the ranked pool; answering the end of the list", { reason: degradedReason, from, page, pageSize });
      serverTiming.push(`builder;dur=${Date.now() - strictStart}`);
      return respond({
        jobs: [],
        totalCount: null,
        nextCursor: null,
        hasNextPage: false,
        personalized: isPersonalized || hasResume,
        isPro,
        page,
        pageSize,
        referenceInstant: new Date(scoredAt).toISOString(),
      }, { headers: { "x-cm-relaxed": "none", "Server-Timing": timingHeaderValue(Date.now() - strictStart) } });
    }
    if (formattedJobs.length === 0 && degradedReason) {
      // The rule (owner, 21 Dec 2026, via main): rows or a retry, never a blank page. A degraded answer that composed to
      // zero rows means every read failed or everything that came back was rejected - either way there is nothing to
      // serve, and a 200 with no jobs would tell the reader there is nothing for them when the truth is we could not
      // read it. That is the false "no jobs found" again, so this stays a 503 with a retry prompt. Do not turn this into
      // an empty state: the last-resort read above is the only thing allowed to rescue this page, and only when it
      // actually brings rows back.
      // An ANSWERED-EMPTY read is not a failure (28 Dec 2026). The 503 below is right for a read that never answered -
      // a retry prompt for something that might work next time. It is wrong for a read that looked and found nothing,
      // because it asks the reader to retry a search whose answer is already known, which is the false-empty's mirror
      // image. The guard is the cheap read's own state, `answered-empty`, not a row count: a count cannot tell that
      // apart from a read cut off at its budget or one that came back with an error.
      if (cheapAnsweredEmpty) {
        log.warn("Degraded answer composed to zero rows from a read that answered; serving an empty page, not a retry", { reason: degradedReason });
        serverTiming.push(`builder;dur=${Date.now() - strictStart}`);
        return respond(
          {
            jobs: [],
            totalCount: null,
            nextCursor: null,
            hasNextPage: false,
            personalized: isPersonalized || hasResume,
            isPro,
            page,
            pageSize,
            referenceInstant: new Date().toISOString(),
          },
          // The same shape the branch above answers an honest end of the list with: no degraded notice, because there is
          // nothing here to retry and nothing behind the page. What happened is in the log line and the timing mark.
          { headers: { "x-cm-relaxed": "none", "Server-Timing": timingHeaderValue(Date.now() - strictStart) } }
        );
      }
      log.warn("Degraded answer composed to zero rows; answering 503 so the client retries", { reason: degradedReason });
      logPoolDegradedAnswer(503, 0);
      serverTiming.push(`builder;dur=${Date.now() - strictStart}`);
      return respond(
        // `degraded` names the RULE (a degraded answer composed to zero rows), and that is what every consumer already
        // keys on - the client's notice gate and the seven route assertions. `degradedReason` names the READ that
        // actually gave way (pool-timeout, pool-timeout-fallback, continuation-timeout), which the constant above used
        // to throw away: five different failures reached the reader and the logs as five identical payloads, and a
        // diagnosis was made from that constant that the code did not support (25 Dec 2026). Added beside the rule
        // name rather than replacing it, so nothing that reads `degraded` changes behaviour.
        { error: "Jobs are taking too long right now. Please try again.", jobs: [], totalCount: null, degraded: "pool-timeout-empty", degradedReason },
        { status: 503, headers: { "x-cm-degraded": "pool-timeout-empty", "x-cm-degraded-reason": degradedReason, "Retry-After": "2", "Server-Timing": timingHeaderValue(Date.now() - strictStart) } }
      );
    }
    // A signed-in page whose rows all carry "not-computed" is a page with no numbers on it, and until now it left no
    // trace at all: the rows are real, the status is 200, no degraded reason is set, and the only witness was the
    // x-cm-resume header. Owner report, 22 Dec (Pro session on /jobs?category=engineering, every card reading "NOT
    // SCORED YET" with the "came back without a match score" line above them): the cause is upstream in the answers
    // read - every row's number needs answers.resumeProfile, and one budgeted read produces it - so the page that loses
    // it must say so where an operator can see it, not only on the reader's screen. Error level, because a reader who
    // came for their matches got a page of placeholders.
    if (isSignedIn && formattedJobs.length > 0) {
      const unscoredRows = formattedJobs.filter((job: any) => scoreBasisOf(job.matchScore) === "not-computed").length;
      if (unscoredRows === formattedJobs.length) {
        log.error("Signed-in page served with no scores", {
          rows: formattedJobs.length,
          page,
          viewer,
          category: categoryParam || null,
          personalized: isPersonalized,
          // The three words that separate the cases: `unread` is a read that did not arrive, `none` is a reader with no
          // resume, `present` is a resume the scorer could have used - which would make this a different bug.
          resume: resumeHeaderWord,
          resumeInAnswers: hasResume,
          answers: displayAnswers ? "built" : "missing",
          // The marks that say WHICH read spent the budget. Durations only, and only for the reader whose own page this
          // is; the request id on the line ties it to the response.
          prepool: {
            authMs: prepoolAuthMs,
            readsMs: prepoolReadsMs,
            entitlementMs: prepoolEntitlementMs,
            prefsMs: prepoolPrefsMs,
            resumeMs: prepoolResumeMs,
          },
        });
      }
    }
    /**
     * What order the rows in this answer are in (22 Dec, owner via main: "make the contract honest"). The label
     * describes THIS answer's rows, not the next one's, and where the walk changes order this answer says so up front
     * with `orderNext`, so a client is never surprised by the page it is about to be given.
     */
    const cursorWalk = Boolean(rankedCursor || dbCursor || tailCursor || feedCursor);
    // The cached-ids path serves the ranked list too: the cache stores the ids of a ranked answer, in rank order.
    const servedFromRankedPool = rankedWalk || (!cursorWalk && !dbPaging && !tailActive && !poolWindowServed && !poolDegraded);
    // `rankedPageStart` used to sit here as the gate on the page-1 mint. The mint is now decided once, below, by
    // `rankedPageOrder` (which is where page 1 computes the order it was served in), so the variable had no reader left
    // and the lint gate caught it as unused (22 Dec). Removed rather than kept for symmetry.
    orderWord = servedFromRankedPool ? "ranked" : "recency";
    if (!servedFromRankedPool) {
      orderReason = orderReason ?? (dbPaging ? "filtered-db-page" : poolDegraded ? "degraded-pool" : "tail");
    }
    // One place answers "what is this page's continuation" (22 Dec). The branches used to mint in their own
    // expressions and the earliest one won, so a page that reports more could carry nothing to ask with. The ranked
    // walk comes first: its window is the pool's own order, and a walk that has run out hands over below.
    // Page 1 has no ranked walk yet, so it has no `rankedOrder` - it computes its own order here, and only when it was
    // actually served from the ranked pool (a filtered or degraded page is not, and must keep the ladder's handover).
    // The ladder only speaks for a page that was walking it: a strict cursor, a rung, or a tail. A filtered request
    // pages through the ladder, never through the ranked pool, so the ranked order is not even computed for it.
    const ladderInvolved = Boolean(feedCursor) || Boolean(cursorRung) || rungWalk || strictWalkContinues || tailActive;
    const rankedPageOrder = rankedOrder ?? (
      // The cached-ids path serves the ranked list in rank order, so it is a ranked walk too: its ids ARE the order, and
      // a page of them that has ids left must continue as ranked rather than hand a recency cursor to a reader who was
      // reading rank (22 Dec). Without this a cache-on answer minted a tail cursor and the next page silently re-sorted.
      cachedIds
      ? cachedIds
      : !ladderInvolved && !cursorWalk && !dbPaging && !tailActive && !poolWindowServed && !poolDegraded && servedFromRankedPool
      // A filtered request pages through the ladder, never through the ranked pool: page 1 of it must hand the ladder on
      // rather than start a ranked walk the next page would then have to be walked as.
      && !hasExplicitFilterParams(searchParams)
        ? displayOrdered(cappedJobs)
        : null
    );
    // Any rows left in the pool earns a cursor, not a full page's worth (22 Dec): a page that reports more must carry
    // something to ask with. Where the ladder hands on instead, the handover IS that something - the rung cursor below.
    // Every cursor this page mints carries the rows it served (30 Dec 2026). Six of the seven tail mints passed
    // { at, id } and nothing else, so `tailCursor?.served` was always undefined: the guard that excludes already-served
    // rows could not fire even after it learned to read the third cursor, because no tail cursor ever carried a name.
    // A mint that ends a page and omits the names is the same hole with a different line number, so every mint below
    // uses this one expression instead of spelling it per site.
    const tailServedNow = servedNames(tailCursor?.served, paginatedJobs);
    const ladderContinuation = dbPaging
        ? await (async () => {
            const pageRows = dbPageRows.slice(0, pageSize);
            const lastRow = pageRows[pageRows.length - 1];
            // No probe row past this page means the dated walk has no next DATED row. That is not the end of the
            // list: the null-posted rows are a separate terminal segment, and this page is dated, so the segment has
            // not been entered yet. Hand back its head cursor instead of {} - the walk that ended here was ending at
            // every short page, which is the ordinary way a filtered feed ends, and every null-posted row behind it
            // was unreachable. Already inside the segment (a null anchor) with no probe row is the real end.
            if (!dbHasNext) {
              if (dbCursor && dbCursor.at === null) return {};
              if (lastRow?.posted_at) {
                // Earn the promise before making it (owner, 24 Dec): the segment has to have a row for THIS filter, or
                // the cursor leads nowhere and the client asks again for ever. One bounded probe, only on the last
                // dated page of a walk. NULL_SEGMENT_HEAD is the max uuid, so id.lt(head) is the whole segment.
                const nullHead = { cursor: { postedAt: null, id: NULL_SEGMENT_HEAD }, from: 0, to: exclusionOverfetch, keyset: true };
                const nullSegmentHasRows = await Promise.resolve(
                  buildPoolQuery({} as OnboardingAnswers, true, false, nullHead, strictFilters, false)
                )
                  .then((r: any) => admitRows(r?.data).length > 0)
                  .catch(() => false);
                if (nullSegmentHasRows) {
                  handedNullHead = true;
                  return { nextCursor: await signFeedTailCursor({ at: null, id: NULL_SEGMENT_HEAD, served: tailServedNow }, cursorSecret) };
                }
                return {};
              }
              return {};
            }
            if (dbCursor && dbCursor.at === null) {
              return lastRow ? { nextCursor: await signFeedTailCursor({ at: null, id: String(lastRow.id), served: tailServedNow }, cursorSecret) } : {};
            }
            if (lastRow?.posted_at) {
              return pageRows.length < pageSize
                ? { nextCursor: await signFeedTailCursor({ at: null, id: NULL_SEGMENT_HEAD, served: tailServedNow }, cursorSecret) }
                : { nextCursor: await signFeedTailCursor({ at: lastRow.posted_at, id: String(lastRow.id), served: tailServedNow }, cursorSecret) };
            }
            return {};
          })()
        : tailActive
          ? await (async () => {
              if (!tailHasNext) return {};
              // The anchor is the OLDEST row served, taken from the rows in the list's own order. tailPageRows is
              // rankContinuation output - its last element is the lowest-scored, not the oldest - so anchoring on it
              // re-reads a window the reader has already seen. With no tail rows on this page the last row is a pool
              // row, and the pool is in list order.
              const oldest = tailRows.length ? tailRows[tailRows.length - 1] : paginatedJobs[paginatedJobs.length - 1];
              if (!oldest) return {};
              return oldest.posted_at
                ? { nextCursor: await signFeedTailCursor({ at: oldest.posted_at, id: String(oldest.id), served: tailServedNow }, cursorSecret) }
                : { nextCursor: await signFeedTailCursor({ at: null, id: String(oldest.id), served: tailServedNow }, cursorSecret) };
            })()
          : await (async () => {
              // Any answer that carries a full page can be continued, degraded or not: the rows in hand anchor the
              // next request and the client needs nothing else. Emitting the anchor only on the happy path is why
              // every degraded reason reintroduced the same false end-of-list - first deadline-fallback, then
              // pool-timeout (measured 13 Dec: 25 rows, hasNextPage true, no cursor), and the next reason would
              // have done it again. The gate matches the hasNextPage rule below for this same branch.
              if (cursorTerminalFailed) {
                // The terminal read that decides whether the list goes on did not answer. The rows in hand are a prefix,
                // not the end: anchor below the last row served so the next request re-asks the terminal state from the
                // same place, serving no row twice, instead of the feed claiming the list is over because a read ran out
                // of budget. With no rows in hand there is no position to advance to, so the incoming cursor is kept.
                const lastServed = paginatedJobs[paginatedJobs.length - 1];
                if (lastServed) {
                  return { nextCursor: await signFeedTailCursor(lastServed.posted_at ? { at: lastServed.posted_at, id: String(lastServed.id), served: tailServedNow } : { at: null, id: String(lastServed.id), served: tailServedNow }, cursorSecret) };
                }
                // Owner, 15 Dec: a page that served nothing and whose terminal read did not answer ends the list. Echoing
                // the cursor it was called with turned one failed read into a permanent re-serve - the client cannot tell
                // "same position, try again" from "next page", so it kept asking and got the same rows back forever.
                return {};
              }
              if (tailFailed) {
                // The tail that would have filled this page did not answer. The rows in hand are a prefix, not the end,
                // so the anchor advances past the last row actually served and the response says it is degraded.
                //
                // Owner, 15 Dec: this used to hand back the cursor it was called with on a continued page, "so the next
                // request re-asks the same position". That is a permanent re-serve, not a retry: a client cannot tell a
                // repeated cursor from a new one, so it asked for the next page and got this one again, indefinitely -
                // measured as four pages, 25 distinct rows, every page carrying the same cursor. A page never returns
                // the cursor it received; the protection the echo was there for (a slow tail must not lose rows) is
                // kept by trying the tail once and advancing only when it fails, with the degradation recorded in the
                // body instead of being hidden behind a cursor that does not move.
                const lastServedRow = paginatedJobs[paginatedJobs.length - 1];
                return lastServedRow
                  ? { nextCursor: await signFeedTailCursor(lastServedRow.posted_at ? { at: lastServedRow.posted_at, id: String(lastServedRow.id), served: tailServedNow } : { at: null, id: String(lastServedRow.id), served: tailServedNow }, cursorSecret) }
                  : {};
              }
              // Owner, 15 Dec: a continued page must advance. If the last row it served is not strictly below the anchor
              // it was given, this page is the same window again - measured live on an exhausted set: pages two to four
              // served 0 new rows while hasNextPage stayed true and the cursors alternated 65 and 69 characters. The
              // reader saw the same jobs with "load more" still offered, forever. A page that cannot advance ends the
              // list, with the same answer the working case gives when the pool runs out: no cursor, hasNextPage false.
              // The page's lowest position, not its last element (26 Dec 2026): the rows are re-ordered for printing
              // before this runs, so the last card is whichever printed the lowest number, and reading it as the
              // position called an advancing page stuck and ended the list with rows still in the corpus.
              const servedLowest = lowestServedAnchor(paginatedJobs as any[]);
              const lastServedHere = servedLowest
                ? { ...(paginatedJobs[paginatedJobs.length - 1] as any), posted_at: servedLowest.at, id: servedLowest.id }
                : paginatedJobs[paginatedJobs.length - 1];
              const last = lastServedHere;
              // Owner, 17 Dec, via main, from the live walk on build 32a3acfe: a rung read that did not answer served
              // nothing, and the position it handed back was the one it was given - the same rung at the same anchor,
              // byte for byte. Following it re-served 25 rows the reader already had and re-issued the same anchor, so
              // the promise "there is more" came with nothing to make progress with. A cursor the caller cannot tell
              // from the one it sent is not a retry, whatever the branch intends.
              //
              // The rule this file already applies twice (the terminal branch above, and the tail branch above that) is
              // the one that holds: a page that served nothing hands back no cursor. Nothing is lost - the client keeps
              // the cursor it sent (page.tsx lastGoodCursorRef) and its Retry asks again from that position, which is
              // the same retry this branch wanted, made by the reader instead of by an indistinguishable echo. The
              // answer still names the read that failed (degraded + degradedRead) and still says hasNextPage true,
              // because a read that did not answer is not evidence that the list ended (owner, 15 Dec).
              if (!last) return {};
              // Owner, 16 Dec, via main: a page served by a rung advances the RUNG's own anchor, not the reader's. A
              // relaxed batch can be newer than the last strict row, so judging it by the strict rule would call a
              // perfectly good batch "stuck" and end the list - the failure this change is here to remove.
              const rungPage = Boolean(cursorRung) || rungWalk;
              const mintedRungAnchor = rungPage ? rungNextAnchor : null;
              // Owner, 15 Dec: the rung rides in the cursor. A full page stays on the rung it is walking; a page that
              // came up short has finished that rung, so the next request starts one rung further down - and when there
              // is no rung left, there is no cursor, because the last rung either fills or ends.
              const fullPage = formattedJobs.length >= pageSize;
              // A rung walk that reached the end of the last rung says so with null, and null means no cursor at all:
              // a full page there is the end, not a page with a rung-less cursor that would restart the strict walk.
              let mintedRung: Relaxation | null = strictWalkContinues
                ? null
                : rungWalkNext !== undefined
                ? rungWalkNext
                : fullPage
                  ? (cursorRung as Relaxation | null)
                  : (cursorRung
                      ? ((ladderRungs[ladderRungs.indexOf(cursorRung as Relaxation) + 1] ?? null) as Relaxation | null)
                      : ((ladderRungs[0] ?? null) as Relaxation | null));
              // The advance check, after the mint decision: a strict page has to move the reader's anchor down, and a
              // rung page has to move that rung's anchor down (or hand the walk to a different rung).
              if (feedCursor) {
                const advanced = heldPage || rungPage
                  ? heldPage || mintedRung !== cursorRung || rungAnchorAdvances(cursorRungAnchor, mintedRungAnchor)
                  : cursorAdvances(feedCursor, { at: (lastServedHere as any).posted_at ?? null, id: String(lastServedHere.id) });
                // A page whose own read did not answer has nothing to advance on: its rows are the pool's, by page number, and an
                // anchor taken from them can jump over rows that this walk has not served (row 271).
                if (!advanced || degradedReason === "continuation-timeout") {
                  cursorStuck = true;
                  return {};
                }
              }
              // An anchor means the rung is part-way through a full read, which is proof enough: the probe reads the top.
              if (!fullPage && mintedRung && !mintedRungAnchor && rungProbe) {
                // The page came up short, so the rung it would hand on has to prove it has a row AT ITS TOP: a rung is
                // entered at its own top now, not below the reader's anchor. A rung that does not is passed over
                // (nothing was served from it, so no page shows two rungs), and when none of them has anything the list
                // ends here rather than on an empty page.
                while (mintedRung && !(await rungProbe(mintedRung))) {
                  const idx = ladderRungs.indexOf(mintedRung);
                  mintedRung = idx >= 0 ? ((ladderRungs[idx + 1] ?? null) as Relaxation | null) : null;
                }
                if (!mintedRung) { mintedEnd = true; return {}; }
              } else if (!rungProbeRan) {
                // The guard did not run, and the reason is named: "the probe was not tried" and "the probe was tried and
                // could not answer" are the two facts row 543 turns on (28 Dec 2026). A full page is the ordinary case -
                // there is no shortfall to explain - and it is named too, so a reader can tell it from a short page the
                // guard skipped.
                const because = fullPage ? "full-page" : !mintedRung ? "no-rung" : !rungProbe ? "no-probe" : "anchor-held";
                serverTiming.push(`rungprobe;dur=0;desc="state=not-run,because=${because},rung=${mintedRung ?? "none"}"`);
              }
              // A strict walk that continues is not a rung-less cursor: it is the reader's own filters, one page on.
              if (mintedRung === null && !strictWalkContinues && !(fullPage && rungWalkNext === undefined)) return {};
              if (mintedRung) { cursorCarriesRung = true; continuationRung = mintedRung; }
              // A rung page keeps the reader's own anchor: the strict walk is exactly where it was, and the rung's
              // position rides in the rung segment instead. Every cursor this route mints is signed over all four fields,
              // the rung's anchor included.
              // Every row this page served is named (29 Dec 2026). It used to name only the worldwide-remote rows a
              // saved country admits, because the other-countries rung reads those again from its own top - but a name
              // is a promise that no later read shows that row again, and the tail now reads the names, so the whole
              // page has to be in them. A superset is safe: it can only exclude more, and a row that was served is a
              // row no page should show twice.
              // Seeded from whichever cursor the reader arrived with: on the hand-off page that is the ranked one, and
              // its names are the only record of what the ranked region served.
              let served = servedNames(feedCursor?.served ?? rankedNamesBefore, paginatedJobs);
              // A held page keeps it too: its rows are above the anchor, and the names say which of them are left.
              let mintedAt = (rungPage || heldPage) && feedCursor ? feedCursor.at : last.posted_at ?? null;
              let mintedId = (rungPage || heldPage) && feedCursor ? feedCursor.id : String(last.id);
              // Page one's own limit orders rows and drops none, so the ones it passed over are held from here.
              if (!feedCursor && !mintedRung) {
                const position = (j: any) => ({ at: j.posted_at ?? null, id: String(j.id) });
                const shown = new Set<string>([...(from > 0 ? displayOrdered(cappedJobs).slice(0, from) : []), ...paginatedJobs].map((j: any) => String(j.id)));
                const above = cappedJobs
                  .filter((j: any) => cursorAdvances(position(j), { at: mintedAt, id: mintedId }))
                  .sort((a: any, b: any) => (cursorAdvances(position(a), position(b)) ? -1 : 1));
                const passed = above.filter((j: any) => !shown.has(String(j.id)));
                heldNames = passed.slice(0, FEED_TAIL_HELD_MAX).map((j: any) => servedKey(j.id));
                // More than the cursor can name: the walk starts at the last one it names, and the rows this page already
                // showed below that are named as served, so the walk does not show them again.
                if (passed.length > FEED_TAIL_HELD_MAX) {
                  const stop = position(passed[FEED_TAIL_HELD_MAX - 1]);
                  mintedAt = stop.at;
                  mintedId = stop.id;
                  served = servedNames(served, paginatedJobs.filter((j: any) => cursorAdvances(stop, position(j))));
                }
              }
              // A strict t1||<id> cursor (null posted_at, no rung, no held rows) must earn its next-page promise on a
              // short page: otherwise a narrow query whose budget ran out or whose raw window was full of excluded rows
              // hands out hasNextPage: true with a cursor whose next read returns zero rows.
              const isStrictNullCursor = !fullPage && !mintedRung && mintedAt === null && heldNames.length === 0
                && !cursorTerminalFailed && !tailFailed && !rungReadFailed && degradedReason !== "continuation-timeout";
              if (isStrictNullCursor) {
                const nullNext = { cursor: { postedAt: null, id: mintedId }, from: 0, to: exclusionOverfetch, keyset: true };
                const nullNextOutcome = await withQueryBudget(
                  buildPoolQuery(answers, false, false, nullNext, strictFilters, false),
                  400,
                  Date.now() + 400,
                  undefined,
                  0,
                );
                if (nullNextOutcome.kind === "ok" && !nullNextOutcome.result?.error && admitUnserved(nullNextOutcome.result?.data).length === 0) {
                  mintedEnd = true;
                  return {};
                }
              }
              return { nextCursor: await signFeedTailCursor({ at: mintedAt, id: mintedId, rung: mintedRung, rungAnchor: mintedRungAnchor, served, held: mintedRung || !cursorSecret ? [] : heldNames }, cursorSecret) };
            })();
    // ONE place decides what this page's continuation is (22 Dec). The ladder speaks first because its handover is the
    // stronger promise: a rung cursor continues a filtered walk that the ranked pool knows nothing about. Where the
    // ladder handed nothing back and the ranked pool still has rows, the ranked window is the continuation; where it
    // handed nothing and the pool is spent, this page carries none, which is the honest end.
    const ladderHandedOn = ladderInvolved && Boolean((ladderContinuation as any)?.nextCursor);
    // A ranked cursor's page always hands on: the next request serves what is left of the pool, or the rows below it.
    const rankedHandsOn = !ladderInvolved && paginatedJobs.length > 0
      && (rankedWalk || (!rankedCursor && Boolean(rankedPageOrder) && to + 1 <= rankedPageOrder!.length));
    const rankedNamesNow = servedNames(rankedNamesBefore, paginatedJobs);
    const continuation = ladderHandedOn
      ? ladderContinuation
      : rankedHandsOn
        ? {
            nextCursor: await signRankedFeedCursor(
              {
                // How many rows the walk has shown. The cached list is still paged by offset, so it keeps its own count.
                off: cachedIds ? to + 1 : rankedNamesNow.length,
                pool: poolPrint,
                at: (paginatedJobs[paginatedJobs.length - 1] as any).posted_at ?? null,
                id: String(paginatedJobs[paginatedJobs.length - 1].id),
                // The ranked cursor carries the names too, so a walk that hands over to the tail still knows what the
                // ranked region showed. Without this the names were built on every page and dropped at the mint.
                served: rankedNamesNow,
              },
              cursorSecret,
            ),
          }
        : ladderContinuation;
    // An empty page whose rungs all answered says the ladder was walked to its end (27 Dec 2026). It is not degraded:
    // every read answered and the answer is that nothing matched. Without it this page and the page whose rung read did
    // not answer are the same bytes to a reader and to anything watching, and only a re-read of the same URL tells them
    // apart - which is how the live shape was found (build c53e1b142180: 200, 0 rows, `x-cm-relaxed: none`).
    const ladderExhausted = formattedJobs.length === 0 && !degradedReason && !rungReadFailed
      && ladderRungsWalked.length > 0;
    // A ladder that was never walked because the budget was gone is reported as a RUNG read that failed (row 279,
    // route.ts:3881-3887 sets `rungReadFailed` for exactly this), which keeps the list open and the cursor in hand -
    // but it names a read that was never attempted (28 Dec 2026, measured). The page is not silent; the field is
    // wrong. When the budget is why nothing ran, no rung read can have failed - the walk is gated on
    // `skipTierContinuation` - so this is unambiguous and the name can be corrected without touching row 279's job.
    const tierSkippedForBudget = tierBudgetLeftMs <= 0 && !dbPaging;
    const payload: Record<string, any> = {
      // Owner, 25 Dec 2026 (feed order: "PAGE re-sort now"): the page goes out in the order of the number each card
      // prints, inside the runs the route already decided (exact category, tier). The cursors above read paginatedJobs,
      // so the continuation is unchanged; only the order on the wire moves.
      jobs: orderRunsByPrintedNumber(
        formattedJobs,
        (job: any) => `${job.categoryMatch === undefined ? "" : String(job.categoryMatch)}|${tierProvenance?.get(job.id)?.tier ?? (strictPoolIds.has(job.id) ? 0 : 1)}`,
        (job: any) => (typeof job.matchScore === "number" ? job.matchScore : null),
      ),
      // Which order these rows are in, and why when they are not ranked (22 Dec). Present on every answer, so no
      // consumer has to infer the contract from our source or from a re-sort it happens to apply.
      order: orderWord,
      ...(orderReason ? { orderReason } : {}),
      ...(orderNextWord ? { orderNext: orderNextWord } : {}),
      // Whether this page is past the ranked pool's depth (22 Dec): the walk crossed from the ranked order into the
      // recency tail, and the crossing page says so rather than leaving it to be read off a cursor that no longer ranks.
      ...(orderDepth ? { orderDepth } : {}),
      // A page built from one arm has seen less of the corpus than one built from two, and the body says so.
      ...(poolArmsPartial ? { poolArms: "one" } : {}),
      // The rungs that answered, on a page that served nothing: the empty page names the ladder it walked instead of
      // reading as "nothing matches, we looked nowhere".
      ...(ladderExhausted ? { ladder: "exhausted", ladderRungs: ladderRungsWalked } : {}),
      // A page whose tail or terminal read did not answer is still a page, but it is a degraded one, and the reader (and
      // anything watching) is told so in the data rather than being left to infer it from a cursor that never moves.
      ...(tailFailed || cursorTerminalFailed || rungReadFailed || tierSkippedForBudget
        ? {
            // The string stays (a client may key on it); one marker for three reads is why a failed RUNG read read as
            // "the tail again" when the tail never ran (owner, 17 Dec, via main). The field says which read it was.
            degraded: "tail-unavailable",
            // The budget comes first: when the tier budget was spent, no rung read was attempted, so a `rung` here
            // would name a read that never ran (28 Dec 2026). Every other name is a read that did run.
            degradedRead: tierSkippedForBudget ? "budget" : rungReadFailed ? "rung" : cursorTerminalFailed ? "continuation" : "tail",
            // "Retry this read" said explicitly (22 Dec). Until now the only way to say it was to hand back nothing
            // while promising more, and the client's own stall check reads that shape as the end of the list - two rules
            // that each looked right alone and together stop the feed with no Load More and no end marker. A field
            // cannot be mistaken for a stall, so this is the signal now.
            // Release-lane work, preserved through the 22 Dec port: this route was cut from main, which does not carry it.
            retryRead: tierSkippedForBudget ? "budget" : rungReadFailed ? "rung" : cursorTerminalFailed ? "continuation" : "tail",
          }
        : {}),
      // Null, not 0: with no count we do not know the total, and 0 would claim there are none.
      totalCount: feedNoCount ? null : totalCount,
      // Only when the continuation keeps the list going past the matched count (otherwise the body is unchanged).
      // The anchor for the next request. A dated page hands back its last dated row; when the dated segment runs out
      // it hands back a null anchor, so the next request reads the null-posted segment once instead of re-walking it.
      // A null-anchored page advances within that segment by id, so a full page of nulls cannot loop either.
      ...continuation,
      ...(dbPaging ? { hasNextPage: dbHasNext } : tailActive ? { hasNextPage: tailHasNext || (to + 1 < cappedJobs.length) } : !cachedIds && moreAfterMatches && !((page * pageSize) < totalCount) ? { hasNextPage: true } : {}),
      // Always present, always a boolean, on every path (QA live, 11 Dec). It used to be omitted unless one of three
      // branches set it, and the feed page reads it as `Boolean(res.hasNextPage)` (page.tsx:1357): an omitted field is
      // undefined, which is falsy, so a client that had a full page in hand concluded the list had ended. Derived from
      // the rows this response is actually returning - a full page means there may be more, a short page means there
      // is not - rather than from a flag being set. One extra empty request on a full last page is the price; an
      // absent field is not. Independent of the cursor above: the cursor is which rows the next tail request returns,
      // this is whether the client is told a tail exists, and a page can honestly have one without the other.
      // A page with no rows cannot claim another page exists. Whatever a branch thinks it has behind it, an empty page
      // that says `hasNextPage: true` invites the client to keep asking - measured live 13 Dec on the deployed build:
      // `page=500` answered 200, zero rows, `hasNextPage: true`, not degraded. A client that trusts the flag keeps
      // paging and an anonymous caller can do it forever, so the empty page decides this one on its own.
      hasNextPage: formattedJobs.length === 0
        // An empty page is the end ONLY when every read answered. When a read that could have filled it did not answer
        // (tail, terminal or rung), empty means "we could not read", not "there is nothing", and saying false here ends
        // the reader's list on a timeout (owner, 15 Dec, measured: 0 rows + degraded tail-unavailable + hasNextPage false).
        ? Boolean(searchParams.get("cursor")) && (tailFailed || cursorTerminalFailed || rungReadFailed)
        : dbPaging
          ? dbHasNext
          : tailActive
            ? tailHasNext || (to + 1 < cappedJobs.length)
            : cachedIds
              ? page * pageSize < cachedIds.length
              // Evidence, not arithmetic: a cursor page that came up short carries the terminal rows it continued with,
              // and strictContinuationHasNext is the probe row past them. Nothing here consults a cached list, because
              // a cached request never reaches the cursor path (the cache is only read when the ladder is off).
              // A page that ended short because a rung is still ahead of it is not the end of the list: the cursor it
              // carries says which rung the next request walks (owner, 15 Dec).
              // `rankedHandsOn` is the one term that makes the flag agree with the cursor this response mints (30 Dec
              // 2026). Measured live on 187b5868, guest, 25 pages: pages 2, 3 and 4 served 11, 16 and 22 rows, answered
              // false, and each handed back a cursor that produced more - 63 rows behind a flag that said the list was
              // over. Every other term here is a failure or a rung; none of them asks the question the cursor already
              // answered. THE CONTRACT, for whoever makes this flag stricter later: hasNextPage is true if and only if
              // this response minted a cursor. That is knowable at answer time; "will the next page actually have rows"
              // is not, and trying to compute it here is what produced two decisions from different evidence. The price
              // is a true followed by an empty page, which our client already tolerates by design - it proves the end
              // only when the same cursor comes back empty twice (page.tsx:2163-2166) - so do not tighten this without
              // changing the client.
              : tailFailed || cursorTerminalFailed || ladderTailHasNext || strictContinuationHasNext || formattedJobs.length >= pageSize || Boolean(rungWalkNext) || cursorCarriesRung || rankedHandsOn,
      // A stuck walk is the end of the list, whatever the branches above believed (owner, 15 Dec): no cursor, and no
      // promise of another page for a page that served the window it was already given.
      // A stuck cursor ends the list, except when the read that would have advanced it failed: a failed tail is not
      // evidence of the end, and the client's own press is what asks again (owner, 15 Dec).
      ...(cursorStuck && !(searchParams.get("cursor") && (tailFailed || cursorTerminalFailed || rungReadFailed))
        ? degradedReason === "continuation-timeout" && searchParams.get("cursor")
          // A continuation that did not answer is not evidence of NO PROGRESS either (owner, 16 Dec, measured on the live
          // 71-card stop). The page it leaves behind repeats rows the reader already has, the advance check reads that as
          // a stuck walk, and nulling the cursor left the client holding hasNextPage true with nothing to ask with - a
          // feed that can neither continue nor honestly end. Handing back the cursor it sent turns the stuck page into a
          // retry, which is exactly what the next press did when the read answered: same request, 50 fresh rows.
          // Only the cursor is decided here: hasNextPage is already forced true for this reason further down, and a
          // second assignment to it in this object is what the compiler refuses (and what would make the pair drift).
          ? { nextCursor: searchParams.get("cursor") as string }
          : { nextCursor: undefined, hasNextPage: false }
        : {}),
      // The rung walk reached the end of its last rung: that is the end of the list, whatever a full page would otherwise
      // have promised. The cursor and the promise are the same decision and are made once (owner, 15 Dec).
      ...(rungWalkNext === null ? { hasNextPage: false } : {}),
      // The probe above decided there is nothing left to widen to: the page that says so also says the list is over,
      // instead of promising a page that would come back empty.
      ...(mintedEnd ? { hasNextPage: false } : {}),
      // A continuation that never answered is the one case where we KNOW we do not know: hasNextPage false would say
      // "no more rows" to every consumer, including one that never reads the marker. So the marked answer carries true,
      // and the cursor the client holds stays a way to ask (owner, 15 Dec).
      ...(degradedReason === "continuation-timeout" ? { hasNextPage: true } : {}),
      // Row 444 (27 Dec): the pool-timeout fallback is the same "we do not know", on a continuation only - the read that
      // would have answered this page did not answer, so a short page from it is not evidence that the list ended.
      // Measured live on buildId 6b27029c5bda: country_code=IN with jobType=full-time, level=senior and
      // workModel=remote answered 200 in 4.75s with x-cm-degraded: pool-timeout-fallback and ONE row, no hasNextPage,
      // and the identical URL seventeen seconds later served 25. Gated on a cursor because that is what makes true a
      // promise the client can act on: it holds the cursor it sent. On a first page there is nothing to hand back - the
      // marker and the page's own notice (26 Dec) are the notice there, and minting a cursor from a fallback read is a
      // separate question this row does not answer.
      ...(degradedReason === "pool-timeout-fallback" && searchParams.get("cursor") ? { hasNextPage: true } : {}),
      // A ladder that was never walked because the budget was gone keeps the promise and the cursor, so the reader's own
      // press asks the same question again with a fresh budget (28 Dec 2026). Measured: without this the page came back
      // with no cursor at all, which is the "promise with nothing to ask with" shape this route already refuses
      // elsewhere. Nothing auto-fetches on it: a page that answered without growing pauses the client's automatic chain
      // (page.tsx:3008) and both observers are registered only when it is not paused (:3156-3179).
      ...(tierSkippedForBudget && searchParams.get("cursor")
        ? { hasNextPage: true, nextCursor: searchParams.get("cursor") as string }
        : {}),
      // Last word on the flag, and it belongs to the reads that did not answer: a tail, terminal or rung read that
      // failed is not evidence that the list ended, so nothing below may dress it as one (owner, 15 Dec). The answer is
      // still marked degraded; the client keeps its cursor and asks again.
      ...(searchParams.get("cursor") && (tailFailed || cursorTerminalFailed || rungReadFailed) ? { hasNextPage: true } : {}),
      // Which filters gave way to fill this page. Absent when every row is a strict match, so a filtered feed that
      // needed no widening answers exactly as it did before.
      ...(servedRelaxations.length > 0 ? { relaxed: { rungs: servedRelaxations, labels: rungLabels(servedRelaxations) } } : {}),
      // A floor is applied and this page came up short: rows below it may be the rest of the feed. The client offers
      // "show jobs below my floor", and only that control ever sends belowFloor=1.
      ...(salaryFloorActive && !belowFloor && formattedJobs.length < pageSize ? { belowFloorAvailable: true } : {}),
      personalized: isPersonalized || hasResume,
      isPro,
      // The same field the search route reports, from the same function, so a reader (or a test) can see what the
      // reader's own location eligibility removed rather than guessing why the list is shorter.
      ...(appliedEligibility ? { appliedEligibility } : {}),
      // Unknown entitlement is its own state, not a Free verdict (owner, 12 Dec): both reads failed, so the rows are
      // unscored and the client says so in one line rather than offering a Free "add a resume" prompt to a Pro reader.
      ...(entitlementUnknown ? { entitlementUnknown: true } : {}),
      page,
      pageSize,
      // Same windowed signal the search route emits (#1571): windowed + windowDays, one vocabulary for both routes.
      // One reference instant per response, from the scoredAt every score and revision above was computed at (row 43).
      // The card-vs-detail contract compares score, scoreRevision AND referenceInstant, and until this field existed no
      // surface served it, so surfaceConsistency() returned unknown/incomplete on pairs that were in fact consistent.
      referenceInstant: new Date(scoredAt).toISOString(),
      ...(degradedReason ? { degraded: degradedReason } : {}),
      ...(fallbackWindowDays ? { windowed: true, windowDays: fallbackWindowDays } : {}),
    };
    // The continuation and the promise are ONE decision, made here - after every override in the object above, not as
    // another participant in the chain (owner, 24 Dec 2026). A cursor present means there is a next page; a cursor
    // absent means the list has ended. The null-posted segment is the case that made the two disagree: a dated page
    // handed back the segment's head cursor while dbHasNext (false) said the list was over, so the client's
    // look-ahead - gated on res.hasNextPage (page.tsx:2422) - never asked, and every null-posted row was unreachable
    // to every signed-in reader. Both directions are the contract: the false one is what lets a reader stop at a real
    // end instead of paging for ever.
    //
    // The two "we do not know" answers keep their cursor OUT of the body and still promise a next page, because the
    // client holds the cursor it sent: a continuation that timed out, and a tail, terminal or rung read that failed,
    // are not evidence that the list ended (owner, 15 Dec).
    // THE RULE, in one place, because two cells assert different halves of it and a reader who takes either as the
    // whole rule will "fix" the other back into a bug:
    //   - hasNextPage true implies a cursor;
    //   - a cursor does NOT imply true (deliberate: a cursor with nothing behind it gives the client an endless
    //     spinner instead of a list that stops - companyCapPageParity asserts exactly this);
    //   - no cursor implies false.
    // So the flag stays whatever its own chain decided (dbHasNext, mintedEnd, the timeout and failed-read retries),
    // and the only thing this line adds is the one promise the route can prove: a null-segment head that a bounded
    // single-row probe has just confirmed has rows behind it. That probe is one extra read, on the last dated page of
    // a walk, paid to stop the route promising pages it cannot fill.
    payload.hasNextPage = handedNullHead ? true : payload.hasNextPage === true;
    if (degradedReason) logPoolDegradedAnswer(200, formattedJobs.length);
    // Row 537 (29 Dec 2026): a floor that could not reach a row must not be claimed by the page. Salary-less rows are
    // served on purpose (82.5% of active jobs carry none, and excluding them emptied the owner's own screen), so the
    // floor is not "applied" to them - and until now nothing on the wire said so: measured on build f6d195232171,
    // `?salaryMin=100000000` answered 25 rows, 0 of 25 with any salary, and `x-cm-relaxed: none`.
    // Built as its own typed record rather than inline: an optional property inlined in the header literal widens to
    // `undefined`, and the object then stops being assignable to HeadersInit (CI, 1 Jan: "x-cm-next-relaxed"?: undefined).
    const nextRelaxedHeader: Record<string, string> =
      continuationRung && !servedRelaxations.length && !ladderExhausted ? { "x-cm-next-relaxed": String(continuationRung) } : {};
    const salaryFloorUnappliedRows = salaryFloorActive && !belowFloor
      ? (paginatedJobs as any[]).filter((j) => salaryFloorUnapplied(j, salaryMinToUsdYearly(parseInt(salaryMinParam, 10), floorCurrencyOf()))).length
      : 0;
    return respond(payload, { headers: {
      // The floor's own disclosure, beside the relaxations: how many rows on THIS page the floor never reached. The card
      // face stays silent about it (owner, 15 Dec: the reason a row is here is data, not card copy).
      ...(salaryFloorUnappliedRows > 0 ? { "x-cm-salary-floor": "unapplied", "x-cm-salary-floor-rows": String(salaryFloorUnappliedRows) } : {}),
      // Always set, `none` when nothing relaxed: absence used to mean both "nothing gave way" and "the shared
      // cache served this and dropped the header", so a reader of the header could not tell the two apart.
      // A last-resort answer names the rung that gave way, and only that rung: the location filter is on the ladder, so
      // it is named when the reader had one. Skill exclusions are not a rung and are not named; the x-cm-degraded
      // marker is what says this answer is a slow one either way.
      // The filters that the cheap read dropped are named beside it.
      // Row 546 (1 Jan 2027): page one answered `x-cm-relaxed: none` while the t1|| continuation it handed out
      // relaxed job_type, so the reader learned what the feed gave up only after asking for page two - and the head
      // had already decided it. The rung the continuation will walk is named here, on the page that mints it, and it
      // is a separate header on purpose: this page's own rows did not relax, so `x-cm-relaxed` must keep telling the
      // truth about what the reader is looking at.
      ...nextRelaxedHeader,
      "x-cm-relaxed": lastResortWidened
        ? [locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all" ? "location" : "", ...(servedRelaxations.length > 1 ? servedRelaxations : [])].filter(Boolean).join(",") || "none"
        : servedRelaxations.length > 0 ? servedRelaxations.join(",") : ladderExhausted ? "exhausted" : "none",
      ...(degradedReason ? { "x-cm-degraded": degradedReason } : {}),
      // A rung read that did not answer already names itself in the body (`degraded: tail-unavailable`, `degradedRead:
      // "rung"`, `retryRead: "rung"`, 22 Dec) but nowhere in the headers, because this set was only ever written from
      // `degradedReason` and a failed rung read does not set one. Measured on build c53e1b142180: rare-city-trio
      // answered 200 with 0 rows and an empty header set while the body said `tail-unavailable`, so every header-only
      // reader - an operator's curl, the feed probe, a client gate - saw an empty page with no reason at all.
      ...(!degradedReason && rungReadFailed ? { "x-cm-degraded-reason": "rung-unavailable" } : {}),
      // Which serve this was, for the client's report. Not part of Server-Timing: that header carries one coarse
      // total for a reader whose session did not resolve, and a guest served from the cached degraded pool still has
      // to be able to say the degradation was not its own.
      ...(degradedReason ? { "x-cm-degraded-source": degradedSource ?? "fresh" } : {}),
      ...(fallbackWindowDays ? { "x-cm-windowed": String(fallbackWindowDays) } : {}),
      "Server-Timing": timingHeaderValue(Date.now() - strictStart),
    } });
  } catch (err: any) {
    baseLog.error("Unhandled error in /api/jobs/recommended", routeErrorContext("GET /api/jobs/recommended", err));
    return respond(
      { error: "Failed to generate recommended jobs", jobs: [], totalCount: null },
      { status: 500 }
    );
  } finally {
    timing.finish(responseStatus);
  }
} 

/**
 * Resolve `work` within `ms`, or answer null. The deadline answer runs after a budget has already been spent, so every
 * await it adds has to be bounded the same way the reads it replaced were: a fallback that can hang is not a fallback.
 */

/**
 * The answer when the whole handler outlives its deadline (the path #1678 added). It used to be jobs: [] with
 * x-cm-degraded: deadline, which the page renders as "Couldn't load jobs" over zero cards - the same false empty
 * the pool watchdog produced. Now it runs the same cheap recent read and answers with real masked cards; only a
 * cheap read that finds nothing answers non-2xx, so the page offers a retry instead of an empty list.
 *
 * Everything here is the masked shape on purpose: a Pro card would need the auth/entitlement reads that may be
 * exactly what hung, and a degraded page must never be the reason a paid field leaks.
 */

// Rows 45/74: the same route-level timing wrapper the search route has
// (span + time-budget warning). The handler body is unchanged.
export async function GET(req: Request) {
  // Platform kill switch (admin, runtime). Fail-open: a flag read problem leaves the feed serving.
  //
  // The clock starts before the read, and `flags` is appended to whatever this route returns, paused or not. Until
  // 15 Dec the read ran before any clock existed: it cost 345ms in the browser and 0.9-1.7s from an independent
  // client, on a route whose own handler reported 5-7ms, and no Server-Timing entry could show it. The read is still
  // awaited before anything is served, so a paused platform cannot answer from a cold isolate.
  const stopApp = startTiming();
  // The deadline's clock starts HERE, before the platform flag read, and not at the wrapper below.
  //
  // It used to start after this read: the flag was awaited at the top of GET, the wrapper armed its timer once the
  // read returned, and the read's cost was therefore outside the only bound the request has. Measured on the deadline
  // path (18 Dec): 6500ms of handler deadline produced an 8490ms wall, and the flag read's own note records 345ms
  // from a browser and 0.9-1.7s from an independent client. A deadline that starts after an unbounded await does not
  // bound the request; it bounds whatever happens to be left.
  let cfEnvEarly: Record<string, any> | undefined;
  try {
    const ctx: any = getRequestContext();
    if (ctx?.env) cfEnvEarly = ctx.env as Record<string, any>;
  } catch {}
  // A forced deadline, for proving the fallback on a live build (22 Dec). The search route has had this gate since
  // #3121 and this route never did, which means every "deadline page" observation made here was a natural one - worth
  // stating, because a forced page and a natural one are identical in the response. Two keys, both required, and the
  // window is the same 1ms the search route uses: SEARCH_DEADLINE_FORCE_DEBUG plus the x-cm-force-deadline: 1 header.
  // Either alone does nothing, which is what keeps a real reader - or a caller who guesses the header - off this path.
  const forcedDeadline = forceDeadlineRequested(req, (n) => getRuntimeEnv(n));
  const deadlineMs = forcedDeadline ? 1 : resolveResponseDeadlineMs(getRuntimeEnv(RECOMMENDED_DEADLINE_ENV, cfEnvEarly));
  const deadlineAt = Date.now() + deadlineMs;
  const stopFlagRead = startTiming();
  const paused = await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED");
  const flagMs = stopFlagRead();
  if (paused) return appendServerTiming(platformPausedResponse("PLATFORM_JOBS_API_PAUSED"), "flags", flagMs);
  // The handler's own wall time, and it has never measured serialisation (30 Dec 2026). This span starts BEFORE the
  // handler is invoked and stops when its response exists, so it brackets the whole handler and contains `pool`,
  // `builder` and `hydrate` rather than sitting beside them. It was called `serialized` until now, and a reader seeing
  // `serialized;dur=2993` beside `app;dur=3148` concludes that 95% of the answer is turning a body into bytes, which is
  // the opposite of what it means. The search route made the same rename on 28 Dec (`search/route.ts:3842-3852`, mark
  // `handler` at `:3926`); this is the sibling that was forgotten.
  const stopHandler = startTiming();
  // GET owns the post-handler marks, but the reader's verdict is decided inside the handler, so it is carried out here.
  let timingReader = false;
  // Marks that name a REASON rather than a phase duration, created in GET's scope because the post-handler marks below
  // are composed outside the handler's closure and a guest's answer must still carry the reason it was told about.
  const timingReasons: string[] = [];
  const response = await withRouteSpan("/api/jobs/recommended", req, () => {
    let cfEnv: Record<string, any> | undefined;
    try {
      const ctx: any = getRequestContext();
      if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
    } catch {}
    return measureRouteBudget("/api/jobs/recommended", () => {
        // One deadline for the whole handler, not one timeout per await: the auth, entitlement, preferences and
        // rate-limit reads above the pool watchdog can each wait forever, and a request that never settles leaves
        // the feed on skeletons. On expiry the answer is a cheap page of real jobs, never an empty list.
        const timing = recommendationTiming(req.headers.get("cf-ray"));
        // What is left of the request's deadline after the flag read, never a fresh one: the clock above is the
        // request's clock, and this is the part of it the handler may still spend.
        // A forced deadline spends 1ms here as well: the floor exists so a real reader's remaining budget never collapses
        // to nothing, but the instrument's whole purpose is to reach the expiry path, and a 500ms floor would leave a
        // request able to finish before it.
        const remainingMs = forcedDeadline ? 1 : Math.max(MIN_RESPONSE_DEADLINE_MS, deadlineAt - Date.now());
        // The race resolves with which side won; the fallback is async, so it runs after the race rather than
        // inside onExpire (which must return the same type the handler does).
        const resolved: { isPro: boolean | null; userId?: string | null; answers?: any; timingReader?: boolean } = { isPro: null };
        const abandoned: { value: boolean } = { value: false };
        // The marks collector lives here, in the wrapper's scope, and the handler fills it - so the expiry path can read
        // a snapshot of everything collected before the deadline fired without reaching into the handler.
        // The reasons list is created HERE, in GET's own scope, because the post-handler marks below are composed
        // outside this closure and a guest's answer must still carry a reason it was told about.
        const marks: { server: string[]; stage: string[]; on: boolean; requested?: boolean; reasons?: string[] } = {
          server: [],
          stage: [],
          on: false,
          reasons: timingReasons,
        };
        return withResponseDeadline<{ kind: "handler"; res: Response } | { kind: "expired"; elapsedMs: number }>(
          async () => ({ kind: "handler", res: await getHandler(req, timing, remainingMs, resolved, abandoned, marks) }),
          remainingMs,
          (elapsedMs) => {
            // The answer below is this request's answer. Whatever the handler is still doing is now abandoned.
            abandoned.value = true;
            return { kind: "expired", elapsedMs };
          },
        ).then((outcome) => {
          timingReader = Boolean(resolved.timingReader);
          return outcome.kind === "handler"
            ? outcome.res
            : cheapDegradedResponse(req, timing, outcome.elapsedMs, deadlineMs, cfEnv, resolved, marks, deadlineAt + FALLBACK_ALLOWANCE_MS);
        });
    });
  });
  // Counted here rather than where the header is set: every answer this route emits passes through this line, so a
  // degraded path added later is counted without anyone remembering to, and the deadline fallback is counted without
  // editing its own composition. Fire and forget, so the reader waits for nothing (see degradedCounter).
  countDegradedAnswer(response);
  // The `handler` mark is the point the handler returned a response whose body already exists, so route work can be
  // told apart from what happens to the response afterwards (15 Dec; the mark was called `serialized` until 30 Dec).
  // The post-handler marks are phases too (app, flags, middleware, handler), so they follow the same rule: only a
  // reader whose session resolved gets them.
  if (!timingReader) {
    if (!response.headers.get("Server-Timing")) {
      response.headers.set(
        "Server-Timing",
        [`total;dur=${Math.round(stopApp())}`, ...timingReasons].join(", "),
      );
    }
    return response;
  }
  appendServerTiming(response, "handler", stopHandler());
  const middlewareMs = middlewareTimingFrom(req.headers);
  if (middlewareMs !== null) appendServerTiming(response, "middleware", middlewareMs, "pre-handler");
  appendServerTiming(response, "app", stopApp());
  return appendServerTiming(response, "flags", flagMs);
}
