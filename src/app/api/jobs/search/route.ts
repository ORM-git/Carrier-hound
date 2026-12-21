import { withholdsSalary } from "@/lib/jobs/salaryWithhold";
import { isRangePastEndError } from "@/lib/jobs/rangePastEnd";
import { UUID_REGEX } from "@/lib/pagination/cursor";
import { applyLocationPoolFilter, filterRowsByLocation, locationAdmitsRow } from "@/lib/jobs/locationFilter";
import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { SEARCH_ESTIMATED_COUNT_FLAG, searchEstimatedCountEnabled, searchCountMode } from "@/lib/jobs/searchCountMode";
import { SEARCH_SKIP_VERIFIED_FIRST_FLAG, searchSkipVerifiedFirstEnabled, shouldSkipVerifiedFirst } from "@/lib/jobs/skipVerifiedFirst";
import { SEARCH_ID_FIRST_PAGE_FLAG, searchIdFirstPageEnabled } from "@/lib/jobs/idFirstPage";
import { loadDisplayScoreAnswers, preferredSkillsRankingOn, sharedDisplayBreakdown, sharedDisplayScore } from "@/lib/jobs/displayScore";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import { hasResumeSignals } from "@/lib/jobs/recommendations";
import { PRO_SELECT, PRO_SELECT_STAR, isUndefinedColumnError } from "@/lib/jobs/proSearchSelect";
import { loadJobDescriptionsMap, resolveDescription } from "@/lib/jobs/jobDescriptions";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { companyFilterAllowed } from "@/lib/jobs/companyFilterGate";
import { applyRequiredYears, parseExcludedSkillParams, excludedSkillsRpcReady, parseIndustryParams, parseCompanyTypeParams, industryFilterRpcReady, companyTypeFilterRpcReady, INDUSTRY_FILTER_RPC, requiredYearsFromParams } from "@/lib/preferences/advancedFilters";
import { jobHasAnySkill } from "@/lib/jobs/skillKey";
import { applyPreferenceExclusions, parsePreferenceExclusionParams, preferenceExclusionsActive, PREFERENCE_EXCLUSIONS_FLAG } from "@/lib/jobs/preferenceExclusions";
import { resolvePreferenceExclusionsForQuery } from "@/lib/jobs/preferenceExclusions.server";
import { isRequiredYearsRangeActive } from "@/lib/jobs/requiredYears";
import { applyFeedConstraints, companyConstraintsActive, datePostedCutoff, feedConstraintsFromParams, hasFeedConstraints } from "@/lib/preferences/feedConstraints";
import { leanProListFields } from "@/lib/jobs/leanList";
import { experienceFact } from "@/lib/jobs/jobFacts";
import { NextResponse } from "next/server";
import { isTransientUpstreamError } from "@/lib/jobs/transientUpstreamError";
import { verifyAdminSession } from "@/lib/admin/auth";
import { scoreInputRevision } from "@/lib/matcher/scoring";
import { OCCUPATION_FLAG, occupationSearchFields } from "@/lib/jobs/occupationClassifier";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import {
  cutReasonFor, forceDeadlineRequested, SEARCH_DEADLINE_ENV, SEARCH_LADDER_FLOOR_MS, SEARCH_SEND_RESERVE_MS, SEARCH_WINDOWED_MIN_BUDGET_MS, resolveResponseDeadlineMs, resolveWindowedBudgetMs, withResponseDeadline } from "@/lib/api/responseDeadline";
import { getServerEntitlement } from "@/lib/billing/serverEntitlement";
import { formatSalaryUnlessUnknown } from "@/lib/salary/parser";
import { LOCK_LOCATION_SALARY_FLAG, lockLocationSalaryEnabled, withLockedFields } from "@/lib/jobs/lockedFields";
import { enforceOpenRowCount, openRowIdsForPage } from "@/lib/jobs/openRows";
import { cardKey } from "@/lib/jobs/openingsByCard";
import { runtimeFlagOn, type FlagReadSource } from "@/lib/flags/flagOverrides";
import { platformPausedResponse } from "@/lib/flags/platformPause";
import { appendServerTiming, dbReadCountDesc, middlewareTimingFrom, startTiming } from "@/lib/observability/serverTiming";
import { JOB_FUNCTION_FILTER_FLAG, jobFunctionFilterEnabled, jobFunctionOrExpression } from "@/lib/jobs/jobFunctionFilter";
import { JOB_FUNCTION_CATEGORY_PARAM, JOB_FUNCTION_FILTER_RPC, JOB_FUNCTION_PILL_FILTER_FLAG, JOB_FUNCTION_PILL_PARAM, JOB_FUNCTION_SECTION_PARAM, jobFunctionArgsForReader, jobFunctionFilterArgs, jobFunctionFilterServable, jobFunctionPillFilterEnabled } from "@/lib/jobs/jobFunctionFilterV3";
import { EXPERIENCE_BANDS_FLAG, experienceBandsEnabled, parseYearsBands, yearsBandsOrExpression, YEARS_BANDS_PARAM } from "@/lib/jobs/yearsBands";
import { SALARY_MIN_NORMALIZED_FLAG, salaryMinNormalizedEnabled, applySalaryMin, salaryMinToUsdYearly, salaryBelowFloor } from "@/lib/salary/minFilter";
import { resolveFloorCurrency } from "@/lib/salary/floorCurrency";
import { feedNoCountEnabled } from "@/lib/jobs/feedNoCount";
import { getSupabaseAdminClient, getRuntimeEnv, getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit, FEED_RATE_LIMIT, searchRateLimitStore, type SharedLimitResult } from "@/lib/api/sharedRateLimit";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { loadTestBypass } from "@/lib/api/loadTestBypass";
import { COUNTRY_EQUALITY_FLAG, countryEqualityOnly, displayCountry, explicitCountryConstraint } from "@/lib/countries";
import { decodeCursor, encodeCursor, keysetAfterFilter } from "@/lib/pagination/cursor";
import { planRungs, rungLabels, RUNG_RELAXATION, LADDER_RUNGS, belowFloorRequested, BELOW_FLOOR_PARAM, SALARY_FLOOR_RELAXATION, MAX_RUNGS_PER_PAGE, type LadderRung } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";
import type { Relaxation } from "@/lib/checklist/tierContinuation";
import { FEED_SESSION_SECRET_ENV, MAX_MEMBERS, orderSurvivors, readFeedPage } from "@/lib/pagination/feedSession";
import { STABLE_SEARCH_FLAG, SESSION_HEADER, cursorPostedAt, openSearchSession, searchBinding, sessionSecret, type OpenedSearchSession } from "@/lib/pagination/searchSessionWire";
import { isFlagEnabled } from "@/lib/flags/flags";
import { buildCompanyGroupIdMap, COMPANY_GROUP_SECRET_ENV } from "@/lib/jobs/capping";
import { normalizeUserCountries, applyEligibilityFilter, isJobEligible } from "@/lib/jobs/eligibility";
import { eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import {
  detectCompanyCategory,
  detectRoleCategory,
  extractTopKeywords,
} from "@/lib/jobs/highVolumeEnrichment";
import { isContradictoryLevelExperience, isContradictoryLevelSearch } from "@/lib/jobs/contradictoryFilters";
import { applyExperienceLevelQuery, isExperienceLevelFilterActive } from "@/lib/jobs/experienceLevels";
import { jobTypeOrClause, workModelOrClause } from "@/lib/jobs/jobFilters";
import { rankByCompany } from "@/lib/jobs/companyOrder";
import { ftsOrClause, isFtsUnsupportedError, shouldAttemptFts } from "@/lib/jobs/searchFts";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";
import { signedInRowsCache } from "@/lib/cache/sharedResponseCache";

import { createLogger } from "@/lib/observability/logger";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { SPONSORSHIP_NOT_NO_FILTER, sponsorshipFilterActive } from "@/lib/jobs/sponsorshipFilter";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { relatedTitlePatterns, titleOrClause, titleTokenPatterns } from "@/lib/jobs/relatedTitles";
import { categoryFilterOrClause, categoryFilterSpec } from "@/lib/jobs/categoryTitleFallback";
import { otherCategoryClause } from "@/lib/jobs/otherCategory";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { orderByExactCategory } from "@/lib/jobs/exactCategory";
import { parseSourceTypeParam } from "@/lib/jobs/sourceTypeParam";
import { routeErrorContext } from "@/lib/observability/routeErrorContext";

const baseLog = createLogger({ context: { route: "/api/jobs/search" } });
/**
 * The single place this route derives a request-scoped logger, so every log line for one request carries the same
 * x-request-id as its Sentry tag and its response header. The correlation guard
 * (src/lib/__tests__/structuredLoggingRequestId.test.ts) requires exactly one derivation per handler: the deadline
 * machinery below added two more at its call sites, which the guard caught on #2687 (18 Dec). Call this, never
 * baseLog.child, anywhere else in the file.
 */
const requestLog = (req: Request | undefined) => baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });

export const runtime = "edge";
const MAX_API_PAGE_SIZE = 50;
// The hard ceiling on `ids=`: one request may name at most this many rows. Above it the request is refused rather
// than truncated, so a caller can never believe it read a set it did not. 60 is the tracker's own badge ceiling.
const MAX_BATCH_IDS = 60;



function sanitizeSearchQuery(input: string): string {
  if (!input) return "";
  return input
    .replace(/[%_(),"'`;\\$]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * GET /api/jobs/search
 * 
 * Safe server search endpoint for jobs corpus.
 * Searches title, company, location, category, and description across live active jobs.
 * Enforces server-level Pro gating:
 * - Guests receive preview-safe data (masked company, masked applyUrl, masked salary).
 * - Signed-in Free users additionally see salary (owner, 24 Nov); company/applyUrl/description/skills stay Pro-only.
 * - Pro subscribers receive full unlocked job attributes.
 * Raw jobs table is NEVER exposed to anonymous clients directly.
 */

/**
 * One search request's IP limit, started wherever the caller wants it to start.
 *
 * The call is a Supabase round trip (`check_rate_limit`): 0.26-0.8s measured live on 21 Dec, against an `app` time of
 * 1.8-2.6s for a 25-row page, and it was awaited before the handler did anything else - so every search paid for it in
 * series. The flag read that runs before the handler is another round trip and needs nothing from this one, so the
 * promise is started there and awaited in the handler before a single row is read: the verdict still gates the answer,
 * a limited caller still costs no list query, and the call is still made exactly once.
 */
function isLegacyLimiter(): boolean {
  return process.env.NODE_ENV === "test" && process.env.__CAREERMONKE_LEGACY_RATE_LIMIT === "true";
}

function startSearchIpLimit(req: Request): Promise<SharedLimitResult> {
  const clientIp = getClientIpFromRequest(req);
  return checkSharedRateLimit(
    `search:ip:${clientIp}`,
    FEED_RATE_LIMIT.maxRequests,
    FEED_RATE_LIMIT.windowSeconds,
    () => checkRateLimit(clientIp, searchRateLimitStore, FEED_RATE_LIMIT.maxRequests, FEED_RATE_LIMIT.windowSeconds * 1000)
  );
}

async function getHandler(req: Request, opts: { revalidate?: boolean; timing?: { dbMs: number; rateLimitMs?: number; dbQueries?: number }; deadlineAt?: number; handlerDeadlineAt?: number; abortSignal?: AbortSignal; debug?: DebugTrace | null; forcedDeadline?: boolean; limiterPromise?: Promise<SharedLimitResult> | null } = {}) {
  // The handler's own clock, so a response it builds at its deadline can say how long it took (18 Dec).
  const handlerStartedAt = Date.now();
  // Server-Timing's database side for this route: every awaited list query adds its wall time here, so a slow
  // search can be attributed to the database or to the work around it (15 Dec, the split the cheap endpoints have).
  const dbTiming = opts.timing ?? { dbMs: 0 };
  // The limiter's own share, kept beside the database's. It is a round trip to the database that the `db` mark does
  // not see, because it is not a list query (21 Dec: a warm one-row page spent 1.4s in the route, of which the list
  // query was 0.7s, and nothing said where the rest went). Diagnostic only - nothing branches on it.
  if (dbTiming.rateLimitMs === undefined) dbTiming.rateLimitMs = 0;
  if (dbTiming.dbQueries === undefined) dbTiming.dbQueries = 0;
  const withDbTiming = async <T,>(pending: T): Promise<Awaited<T>> => {
    const stop = startTiming();
    // The count matters as much as the duration: at ~210ms a round trip (one indexed row, measured 21 Dec), a handler's
    // cost is mostly how many times it asks the database, not how heavy any one question is. The number rides on the
    // `db` mark's description so one read of one page answers both.
    dbTiming.dbQueries = (dbTiming.dbQueries ?? 0) + 1;
    try {
      return (await pending) as Awaited<T>;
    } finally {
      dbTiming.dbMs += stop();
    }
  };
  const tStart = Date.now();
  const log = requestLog(req);
  try {
    const isLegacy = isLegacyLimiter();

    let cfEnv: Record<string, any> | undefined;
    try {
      const ctx = getRequestContext();
      if (ctx?.env) {
        cfEnv = ctx.env as Record<string, any>;
      }
    } catch {}

    // A revalidation run is internal (spawned by a request that already passed the limiter): it is not counted again.
    if (!isLegacy && !opts.revalidate && !loadTestBypass(req)) {
      const stopRateLimit = startTiming();
      // The promise the caller already started (the flag read is running under it), or one started here for a caller
      // that has none. Either way this is the only place the verdict is read, and it is read before the scan.
      const ipLimit = await (opts.limiterPromise ?? startSearchIpLimit(req));
      dbTiming.rateLimitMs = (dbTiming.rateLimitMs ?? 0) + stopRateLimit();

      if (!ipLimit.allowed) {
        return NextResponse.json(
          {
            error: "Rate limit exceeded. Please try again shortly.",
            retryAfter: ipLimit.retryAfter,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(ipLimit.retryAfter),
            },
          }
        );
      }
    }

    const { searchParams } = new URL(req.url);
    const rawInput = searchParams.get("q") || searchParams.get("search") || "";
    const rawQuery = isLegacy ? rawInput : rawInput.slice(0, 100);
    const category = searchParams.get("category") || "";
    // The UI sends slugified DISPLAY names ("marketing-and-growth" for "Marketing & Growth"); the taxonomy slug is
    // "marketing". Resolve by slug, name and alias, and answer an unrecognised value with an explicit 400 rather than a
    // wildcard ILIKE that quietly returns nothing (owner, 11 Dec).
    const categoryResolution = resolveCategoryParam(sanitizeSearchQuery(category));
    if (categoryResolution.kind === "unknown") {
      return NextResponse.json({ error: "Unknown category", code: "UNKNOWN_CATEGORY", category: categoryResolution.raw, jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null }, { status: 400 });
    }
    const remoteOnly = searchParams.get("remoteOnly") === "true";
    const locationParam = searchParams.get("location") || "";
    // `countryCode` is a name this route used to ignore. The recommended route reads it first
    // (recommended/route.ts:689), so a caller that talks to both feed routes spells it that way here too - and on this
    // route that spelling meant no country filter at all. Measured live on d382e31b: search?countryCode=US returned
    // rows from EG, IL, IN and US, identical to the no-parameter answer, while search?country_code=US returned US only
    // and the recommended route answered US-only for either spelling. Every sibling parameter on this line already
    // takes both spellings (salaryMin/salary_min, sourceType/source_type, exp/experience); country was the one that did
    // not. The order is unchanged for the two names that already worked, so nothing that parses today parses
    // differently - `countryCode` is appended where it previously matched nothing.
    const countryCodeParam = searchParams.get("country_code") || searchParams.get("country") || searchParams.get("countryCode") || "";
    const levelParam = searchParams.get("level") || "";
    const jobTypeParam = searchParams.get("jobType") || "";
    const dateParam = searchParams.get("datePosted") || searchParams.get("date") || "";
    const workModelParam = searchParams.get("workModel") || "";
    const experienceParam = searchParams.get("experience") || searchParams.get("exp") || "";
    const salaryMinParam = searchParams.get("salaryMin") || searchParams.get("salary_min") || "";
    const sourceTypeParam = searchParams.get("sourceType") || searchParams.get("source_type") || "";
    const companyParam = searchParams.get("company") || "";
    const cursorParam = searchParams.get("cursor") || "";
    // `page` is an offset multiplier (see `from` below), so it has to stay an integer the offset can carry. Measured live
    // on 21 Dec: `page=999999999999999999999` made `from` a float (2.5e22) and the read answered a single row with
    // hasNextPage false - an answer nothing in the data supports. A page whose offset would not be a safe integer is past
    // anything this route can address, so it clamps to the last one that can be, where the honest answer is the empty page.
    const rawPage = parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(rawPage)
      ? Math.min(Math.floor(Number.MAX_SAFE_INTEGER / MAX_API_PAGE_SIZE), Math.max(1, rawPage))
      : 1;
    const rawPageSize = parseInt(searchParams.get("pageSize") || "25", 10);
    // Server-side cap: 50 rows per page, whatever the client asks. A non-numeric value falls back to 25.
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(MAX_API_PAGE_SIZE, Math.max(1, rawPageSize)) : 25;

    // Owner decision 5 Dec: location and salary withheld from guests and Free (flag OFF = unchanged payloads).
    const lockOn = lockLocationSalaryEnabled(getRuntimeEnv(LOCK_LOCATION_SALARY_FLAG, cfEnv));
    const tAfterCache = Date.now();

    const cleanQuery = isLegacy ? sanitizeSearchQuery(rawQuery) : sanitizeSearchQuery(rawQuery).slice(0, 100);
    const clientStartedAt = Date.now();
    const supabaseAdmin = getSupabaseAdminClient(cfEnv, true);
    debugMark(opts.debug, "t_client_created", Date.now() - clientStartedAt);

    const hasServiceKey = Boolean(
      getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) ||
      getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv)
    );
    const targetTable = hasServiceKey ? "jobs" : "jobs_public";
    const sponsorshipFilterOn = sponsorshipFilterActive(searchParams, process.env, targetTable);

    // Check optional Pro entitlement and user preferences via Bearer token
    let isPro = false;
    // Owner, 14 Dec: a token was presented and the entitlement read failed - that is "unknown", not Free. The body says
    // so and the card renders the honest state instead of telling a paying reader they are not Pro.
    let entitlementUnknown = false;
    let userId: string | null = null;
    // The reader's preferences row, read once here and handed to the answers builder below. It used to be read twice:
    // once for the eligibility filter and currency, then again inside loadDisplayScoreAnswers for the score inputs. Two
    // sequential round trips to the same table, in a request whose fixed per-reader cost (1853-2704ms at pageSize=1,
    // 1835-1843ms at pageSize=50, measured on ac2a81ec61c1) is what makes the signed-in feed slow.
    let prefsRow: any = null;
    let prefsUsableForScore = false;
    let preloadedAnswers: { row: any; resumeProfile?: any } | undefined;
    let userLocations: string[] = [];
    let userSalaryCurrency: string | undefined;
    // The floor's currency needs the saved value even when it is USD, and the country for when there is no saved value
    // at all (18 Dec). userSalaryCurrency above drops USD on purpose, because it is a display override.
    let userSalaryCurrencyRaw: string | undefined;
    let userCountryCode: string | undefined;
    let userEligibilityPref = true;

    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    const bearerToken = authHeader && authHeader.startsWith("Bearer ") ? authHeader.replace("Bearer ", "").trim() : "";
    // The reader is the bearer's user OR the user of the session cookie the browser is holding. This route used to know
    // only the bearer, so a request that carried the cookie alone was answered as a guest: isPro false, userId null,
    // "Verified Employer" and an empty salary on every row. Main, 20 Dec 2026, found it on a Pro account reading masked
    // rows from this endpoint while the page in the same session rendered real company names. The cookie is the
    // reader's own session, so reading it can only make this route see the person the page already sees - it does not
    // widen who may see what.
    if (hasServiceKey && (bearerToken || hasSessionCookie(req))) {
      try {
        const { data: { user } } = bearerToken
          ? await supabaseAdmin.auth.getUser(bearerToken)
          : { data: { user: await readCookieSessionUser() } };
        if (user) {
          userId = user.id;
          if (opts.debug) opts.debug.signedIn = true;

          // Entitlement, the preferences row and the resume profile are three independent reads about the same reader,
          // and they used to run one after another: entitlement, then preferences, then the resume inside the answers
          // builder. Running them together is the whole of this change. The search query itself stays where it is,
          // because its shape depends on the reader (eligibility, currency, salary floor, countries).
          const prefsSelect = "locations, eligibility_filter, salary_currency, country_code, roles, experience_level, "
            + "remote_preference, employment_types, categories, min_salary"
            + (preferredSkillsRankingOn(cfEnv) ? ", preferred_skills" : "");
          const step2On = isOnboardingStep2EnabledServer(cfEnv);
          // The resume read swallows its own failure, exactly as the answers builder did: it sits inside the builder's
          // try/catch today, so a throwing resume read has never been able to drop the reader to the safe preview and
          // must not start doing so now that it runs out here.
          const resumePromise = step2On
            ? loadResumeProfileForRanking(supabaseAdmin, user.id).catch(() => null)
            : Promise.resolve(null);
          // The preferences read is deliberately NOT settled on its own. Today a preferences read that rejects reaches
          // the catch below and marks the entitlement unknown, while one that resolves with an error object is
          // swallowed; running it inside this Promise.all keeps both of those behaviours exactly as they are.
          const [entitlement, prefsResult, resumeProfile] = await Promise.all([
            getServerEntitlement(user.id),
            supabaseAdmin
              .from("user_preferences")
              .select(prefsSelect)
              .eq("user_id", user.id)
              .maybeSingle(),
            resumePromise,
          ]);
          isPro = Boolean(entitlement?.isPro);
          const { data: prefs, error: prefsErr } = (prefsResult ?? {}) as { data: any; error: any };
          // Hand it over only when the read actually succeeded. A failed read must keep today's behaviour, where the
          // builder makes its own attempt, rather than being papered over with an empty row.
          prefsRow = prefs ?? null;
          prefsUsableForScore = !prefsErr && Boolean(prefs);
          // The resume travels with it, so the builder issues no read of its own. The key is present only when the
          // step-2 gate is on, which is the same condition the builder applies when it reads the profile itself.
          preloadedAnswers = prefsUsableForScore
            ? (step2On ? { row: prefsRow, resumeProfile: resumeProfile ?? null } : { row: prefsRow })
            : undefined;

          if (prefs) {
            userLocations = Array.isArray(prefs.locations) ? prefs.locations : [];
            userSalaryCurrency = (prefs.salary_currency && prefs.salary_currency.trim().toUpperCase() !== "USD")
              ? prefs.salary_currency.trim().toUpperCase()
              : undefined;
            userSalaryCurrencyRaw = (prefs.salary_currency || "").trim().toUpperCase() || undefined;
            userCountryCode = (prefs.country_code || "").trim().toUpperCase() || undefined;
            userEligibilityPref = prefs.eligibility_filter !== false;
          }
        }
      } catch (_authErr) {
        // Fall back to safe preview, and say the answer is unknown rather than a Free verdict: the request carried a
        // session, so "not Pro" is a claim about the reader that this path cannot make.
        isPro = false;
        entitlementUnknown = true;
      }
    }

    // Owner, 13 Dec 15:04: "login jaroori he" is enforced on the /jobs page (middleware PROTECTED_ROUTES), not here.
    // This route stays the guest-capable API it was: a request without a session still gets the masked body the paid-gating
    // matrix and the privacy identity matrix assert, so that owner policy keeps its coverage. A 401 here would make every
    // guest branch below unreachable and retire those suites.

    const eligibilityQueryParam = searchParams.get("eligibility");
    let isEligibilityActive = userEligibilityPref;
    if (eligibilityQueryParam === "off") {
      isEligibilityActive = false;
      if (userId) {
        // Persist opt-out to user_preferences
        try {
          await supabaseAdmin.from("user_preferences").update({ eligibility_filter: false }).eq("user_id", userId);
        } catch {}
      }
    } else if (eligibilityQueryParam === "on") {
      isEligibilityActive = true;
      if (userId) {
        // Persist opt-in to user_preferences
        try {
          await supabaseAdmin.from("user_preferences").update({ eligibility_filter: true }).eq("user_id", userId);
        } catch {}
      }
    }

    const preferredCurrency = searchParams.get("currency") || userSalaryCurrency || undefined;
    // A country the request names beats the saved locations. They used to narrow eligibility regardless, so a reader
    // who picked United States on the bar was still scoped to their saved India and got an empty list under a bar that
    // said US - the filter reported success while doing nothing. The saved row is untouched; it is simply not the
    // scope of a request that says which country it means.
    // Only when there is a saved scope to override: a request that names a country and has no saved locations behaves
    // exactly as it did, which is what keeps this a fix for the conflict rather than a change to eligibility.
    const explicitCountryScope = countryCodeParam && !/^(all|any)$/i.test(countryCodeParam.trim()) && userLocations.length > 0
      ? [countryCodeParam.trim()]
      : null;
    const normalizedUserCountries = normalizeUserCountries(explicitCountryScope ?? userLocations);

    // The non-Pro list mapper hardcodes company "Verified Employer" and logoUrl null, so it never reads the companies join: only Pro selects it.
    // description is selected server-side only, to derive the card's experience chip from the job's own text
    // (experienceFact). It is still never sent to a non-Pro client: the response sets description: "".
    // Pro asks for the columns its payload reads instead of `*` (src/lib/jobs/proSearchSelect.ts derives the list from
    // the reads, not from the table). The list is a guess about the schema in exactly one direction: a column it names
    // that `jobs` does not have answers Postgres 42703, and the ladder below retries once with PRO_SELECT_STAR, so a
    // wrong name costs one extra query and a warning rather than a blank field or a broken feed for every Pro reader.
    let proSelectFellBack = false;
    const proSelect = () => (proSelectFellBack ? PRO_SELECT_STAR : PRO_SELECT);
    const selectColumns = (isPro && hasServiceKey)
      ? proSelect()
      : hasServiceKey
      ? "id, title, company, location, category, remote, remote_scope, remote_eligibility, country_code, country, job_type, verified, posted_at, created_at, first_seen_at, salary_min, salary_max, currency, salary_period, salary_text, source_type, source, company_id, role_category, top_keywords, is_remote, description"
      : "id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type, verified, posted_at, created_at, first_seen_at, role_category, top_keywords, is_remote";

    // preloaded: the row read above, so the builder issues no user_preferences read of its own. The builder's contract
    // says that row must carry the display columns plus preferred_skills; prefsSelect above is exactly that union, and
    // prefsUsableForScore is false whenever the read failed or found nothing, which keeps the old path intact.
    const displayAnswers = await loadDisplayScoreAnswers(supabaseAdmin, userId, cfEnv, preloadedAnswers);
    // One reference instant per response: every score and revision below is computed at it.
    const scoredAt = Date.now();
    const idParam = searchParams.get("id");
    // A bounded batch read for the tracker: one request for the rows it tracks instead of one request per row
    // (src/components/tracker/TrackerPageInner.tsx used to fan out up to 60 single-id reads on every load).
    const idsParam = searchParams.get("ids");
    if (idParam || idsParam) {
      const requestedIds = idParam
        ? [idParam]
        : String(idsParam).split(",").map((value) => value.trim()).filter(Boolean);
      if (requestedIds.length > MAX_BATCH_IDS) {
        // The cap travels in the message, not as a second field: an error body is { error } plus the sanctioned
        // extras (docs/error-shape.md), and a caller still learns both numbers it needs to correct itself.
        return NextResponse.json(
          { error: `too many ids: ${requestedIds.length} sent, the maximum is ${MAX_BATCH_IDS}` },
          { status: 400 }
        );
      }
      const cleanIds = requestedIds.map((value) => sanitizeSearchQuery(value).trim());
      // An id that is not a UUID cannot name a row: jobs.id is a uuid column, so asking the database for one is a query
      // error, and this path answered that error as 503 "degraded" (measured 17 Dec on build bf6a53a0d144:
      // /api/jobs/search?id=not-a-uuid, 503 in 3.1s). A 503 tells the page to try again, so a reader who arrived with a
      // truncated or hand-edited link sat in a retry loop for a job that cannot exist. Answer the definitive marker
      // instead - the same shape the route already uses for an id it read and did not find.
      if (cleanIds.some((candidate) => !UUID_REGEX.test(candidate))) {
        // A single malformed id is a job that cannot exist, which the page already knows how to show. A malformed
        // member of a batch is a broken request, so it is refused rather than silently dropped.
        if (!idParam) return NextResponse.json({ error: "ids must be job UUIDs" }, { status: 400 });
        return NextResponse.json({
          jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null,
          jobLookup: "not-found",
        });
      }
      // description is read server-side for the experience chip and never returned (the response sets description: "").
      const singleColumns = (isPro && hasServiceKey)
        ? "*, companies(name, logo_url, category, industry, canonical_domain, domain)"
        : hasServiceKey
        ? "id, title, company, location, category, remote, remote_scope, remote_eligibility, country_code, country, job_type, verified, posted_at, created_at, first_seen_at, salary_min, salary_max, currency, salary_period, salary_text, status, is_active, company_id, companies(name, logo_url), role_category, top_keywords, is_remote, description, skills"
        : "id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type, verified, posted_at, created_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote";

      const { data: rawRows, error: singleError } = await (supabaseAdmin
        .from(targetTable)
        .select(singleColumns as any).or(VISIBLE_SOURCE_FILTER) as any)
        .in("id", cleanIds);

      if (singleError) {
        log.error("single query error", { error: singleError.message || singleError });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503 }
        );
      }

      // The posting body lives in job_descriptions.description_text; jobs.description is empty for almost every row
      // (measured 14 Dec: 60 of 60 newest rows). One read for this id, the same pair the pro route uses, so the score
      // and the payload read the text the pro route reads. Pro only: a non-Pro payload masks description to "" by
      // design, so reading 60KB of text for that reader buys nothing and costs a round trip on the majority of search
      // traffic (owner, 14 Dec: gate the read on the same entitlement that decides the masking).
      // Owner, 15 Dec: the score is computed over the posting's skills and text for every signed-in reader, so the
      // detail read has to fetch the same columns the feed fetched, or the card and the detail disagree about one job.
      // A reader with a parsed resume gets the description read too (the feed already selects it for them); the payload
      // still masks both, so nothing paid is displayed.
      const readsScoreInputs = isPro || Boolean(displayAnswers?.resumeProfile);
      const rowsRead = (rawRows || []) as any[];
      if (rowsRead.length > 0 && readsScoreInputs) {
        const descMap = await withDbTiming(loadJobDescriptionsMap(supabaseAdmin, rowsRead.map((row) => row.id)));
        for (const row of rowsRead) row.description = resolveDescription(row.description, descMap.get(row.id));
      }

      if (rowsRead.length === 0) {
        // A definitive answer when the route can give one. With the service key this reads the base jobs table
        // (targetTable === "jobs"), so "no row" means the job does not exist for any reader: inactive and expired
        // rows live in that table, and the client's own fallback queries cannot see them anyway (anon holds no grant
        // on public.jobs). Without the key the read is the jobs_public view, which filters to active rows, so an
        // empty answer there may still be an inactive job and the marker stays null.
        return NextResponse.json({
          jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null,
          // The marker is a statement about one id. A batch that found none of its ids answers an empty list.
          jobLookup: idParam && hasServiceKey ? "not-found" : null,
        });
      }

      // One HMAC read for every company on the page rather than one per row: the single-id path did one, and a batch
      // of 60 would otherwise do 60.
      let groupIdsByCompany = new Map<string, string>();
      if (!isPro) {
        try {
          const companyIds = Array.from(new Set(rowsRead.map((row) => row.company_id).filter(Boolean))) as string[];
          groupIdsByCompany = companyIds.length > 0
            ? await buildCompanyGroupIdMap(companyIds, getRuntimeEnv(COMPANY_GROUP_SECRET_ENV, cfEnv))
            : new Map<string, string>();
        } catch (groupErr: any) {
          log.error("company group secret unavailable; refusing non-Pro response", { error: groupErr?.message || String(groupErr) });
          return NextResponse.json(
            { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
            { status: 503 }
          );
        }
      }
      const jobsOut: any[] = [];
      for (const jobRow of rowsRead) {

      // Non-Pro responses never carry the real company_id: they get an opaque keyed hash instead (fails closed).
      const singleGroupId: string | null = !isPro && jobRow.company_id ? groupIdsByCompany.get(jobRow.company_id) ?? null : null;

      const isInactive = Boolean(jobRow.is_active === false || jobRow.status === "expired" || jobRow.status === "closed");
      const resolvedLogo = jobRow.logo_url || jobRow.logoUrl || jobRow.companies?.logo_url || null;
      const originalSalary = formatSalaryUnlessUnknown(jobRow.salary_min, jobRow.salary_max, jobRow.currency, jobRow.salary_period) || jobRow.salary_text || null;
      const displaySalary = preferredCurrency
        ? (formatSalaryUnlessUnknown(jobRow.salary_min, jobRow.salary_max, jobRow.currency, jobRow.salary_period, { displayCurrency: preferredCurrency }) || jobRow.salary_text || null)
        : originalSalary;

      // Stored top_keywords are derived from the locked description: non-Pro gets title-only keywords.
      const singleTopKeywords = isPro && Array.isArray(jobRow.top_keywords) && jobRow.top_keywords.length > 0
        ? jobRow.top_keywords.slice(0, 8)
        : extractTopKeywords(
            jobRow.title,
            isPro && !isInactive ? jobRow.description : null,
            isPro && !isInactive ? jobRow.skills : null,
            8
          );
      const singleRoleCategory =
        jobRow.role_category || detectRoleCategory(jobRow.title, jobRow.category, isPro ? jobRow.skills : null);
      // The company's industry (the sector axis). No heuristic fallback: unlike category, there is no
      // name-based detector for 24 sectors, and a guess here would be shown to the reader as fact.
      const singleCompanyIndustry = isPro && !isInactive ? (jobRow.companies?.industry ?? null) : null;
      const singleCompanyCategory =
        isPro && !isInactive
          ? (jobRow.companies?.category ||
             detectCompanyCategory(
               jobRow.company || jobRow.companies?.name,
               jobRow.company_slug,
               jobRow.companies?.canonical_domain || jobRow.companies?.domain,
               jobRow.country_code
             ))
          : null;

      const singleDomain =
        jobRow.canonical_domain ||
        jobRow.companies?.canonical_domain ||
        jobRow.companies?.domain ||
        null;

      const withholdPay = withholdsSalary({ isInactive, isPro, userId });

      const formatted = {
        id: jobRow.id,
        title: jobRow.title || "Untitled Position",
        company: isPro && !isInactive ? (jobRow.company || "") : "Verified Employer",
        ...(isPro
          ? { companyId: jobRow.company_id || null, company_id: jobRow.company_id || null }
          : { companyGroupId: singleGroupId }),
        location: jobRow.location || (jobRow.remote ? "Remote (Worldwide)" : "Remote"),
        category: jobRow.category || "other",
        role_category: singleRoleCategory,
        company_category: singleCompanyCategory,
        company_industry: singleCompanyIndustry,
        ...(isPro && !isInactive ? {
          company_domain: singleDomain,
          canonical_domain: singleDomain,
          domain: singleDomain,
        } : {}),
        top_keywords: singleTopKeywords,
        remote: Boolean(jobRow.remote),
        is_remote: Boolean(jobRow.is_remote ?? jobRow.remote),
        remoteScope: jobRow.remote_scope || undefined,
        remoteEligibility: jobRow.remote_eligibility || undefined,
        country: displayCountry(jobRow.country_code, jobRow.country),
        type: wireJobType(jobRow.job_type),
        directSource: Boolean(jobRow.verified),
        applyUrl: isInactive || !isPro ? "" : (jobRow.apply_url || ""),
        applyDestination: classifyApplyDestination(isInactive || !isPro ? "" : (jobRow.apply_url || "")),
        // One derivation for all three fields (see salaryWithhold.ts): a guest or an inactive row withholds the pay,
        // and salary, salary_display and salary_original must agree about it.
        salary: withholdPay ? "" : (displaySalary || originalSalary || ""),
        salary_display: withholdPay ? null : displaySalary,
        salary_original: withholdPay ? null : originalSalary,
        description: isInactive || !isPro ? "" : (jobRow.description || ""),
        // The card's experience chip: one derivation, from the full text the server just read.
        experience: experienceFact(jobRow),
        sponsorLikely: jobRow.work_authorization_requirements?.sponsorship?.status === "stated_yes",
        applicantCount: typeof jobRow.applicant_count === "number" ? jobRow.applicant_count : undefined,
        // 21 Dec 2026 (#3068): the revision hashes the inputs a score was computed from, so a row served with no score
        // carries none. This is the search lane's half of the same rule the recommended route follows - a guest was
        // carrying "14.f.7dd2f948.a-none" next to a null score, which is the shape that makes "revision present"
        // unreadable as evidence for which case a read was in.
        scoreRevision:
          (isPro || userId) && sharedDisplayScore(jobRow, displayAnswers, isPro, scoredAt) !== null
            ? scoreInputRevision(jobRow, isPro, scoredAt, displayAnswers)
            : null,
        // Numeric score is paid-only (owner, 24 Nov): never sent to guest/Free.
        // Signed-in Free: score from non-paid inputs only (owner, 28 Nov). Guests stay null.
        matchScore: (isPro || userId) ? sharedDisplayScore(jobRow, displayAnswers, isPro, scoredAt) : null,
        matchBreakdown: (isPro || userId) ? sharedDisplayBreakdown(jobRow, displayAnswers, isPro, scoredAt) : null,
        skills: isPro ? (jobRow.skills || []) : [],
        postedAt: jobRow.posted_at || jobRow.created_at,
        firstSeenAt: jobRow.first_seen_at ?? null,
        isExpired: isInactive,
        status: isInactive ? "expired" : (jobRow.status || "active"),
        companyDomain: (isPro && !isInactive) ? (jobRow.companies?.domain || null) : null,
        companyLogoUrl: (isPro && !isInactive) ? (jobRow.companies?.logo_url || null) : null,
        logoUrl: (isPro && !isInactive) ? resolvedLogo : null,
        logo_url: (isPro && !isInactive) ? resolvedLogo : null,
      };

        jobsOut.push(withLockedFields(formatted, lockOn, isPro));
      }

      return NextResponse.json({
        jobs: jobsOut,
        totalCount: jobsOut.length,
        hasNextPage: false,
        hasMore: false,
        nextCursor: null,
        appliedEligibility: null,
        // The single-id marker keeps its meaning. A batch answers an empty list without it: it named a set, and
        // "none of these exist" is the list being empty, not a property of one id.
        ...(idParam && jobsOut.length === 0 ? { jobLookup: hasServiceKey ? "not-found" : null } : {}),
      });
    }

    // Level and Experience that exclude each other (e.g. level=senior with experience 3-5) can never match a row:
    // answer the empty page now instead of waiting for the database to find nothing.
    if (isContradictoryLevelExperience(levelParam, experienceParam)) {
      return NextResponse.json({
        ...occupationSearchFields([], getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),
        totalCount: 0, totalCountScope: "matched", nextCursor: null, hasNextPage: false, hasMore: false,
        page, pageSize, isPro: Boolean(isPro && hasServiceKey), appliedEligibility: null,
      });
    }

    // A search term naming a level the facet excludes is the same kind of contradiction: "Senior Software Engineer"
    // with level=entry has no row that satisfies both. Answer the empty page and say which conflict emptied it, rather
    // than serving the rows that satisfied only the level half.
    if (isContradictoryLevelSearch(levelParam, rawQuery)) {
      return NextResponse.json({
        ...occupationSearchFields([], getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),
        totalCount: 0, totalCountScope: "matched", nextCursor: null, hasNextPage: false, hasMore: false,
        page, pageSize, isPro: Boolean(isPro && hasServiceKey), appliedEligibility: null,
        emptyReason: "level-search-conflict",
      });
    }

    // Saved feed constraints (Preferences sheet). Company ones need jobs.company: fail rather than broaden.
    const feedConstraints = feedConstraintsFromParams(searchParams);
    // Owner, 6 Dec: include-company (like the company filter) unmasks a locked employer, so it is paid-only.
    // For guests and Free the server drops it and the UI shows a lock. COMPANY_FILTER_REQUIRES_PRO is the one
    // gate both routes and both clients read, and it is ON: do not read this branch as dead code.
    if (!companyFilterAllowed(isPro)) feedConstraints.includedCompanies = [];
    if (companyConstraintsActive(feedConstraints) && !hasServiceKey) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }

    const requiredYears = requiredYearsFromParams(searchParams);
    // Experience bands (multi-select) as a years-overlap predicate. Flag OFF: param ignored. Same prerequisites as yearsMin/yearsMax.
    const yearsBandsExpr = experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))
      ? yearsBandsOrExpression(parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)))
      : null;
    if (yearsBandsExpr && !hasServiceKey) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }
    // Job Function v2: multi-select, resolved slugs, whole-word short hints. Flag OFF: the old single-slug branches below.
    if (isRequiredYearsRangeActive(requiredYears) && !hasServiceKey) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }

    // Preference exclusions (owner 9 Dec): clearance / citizen-only / IC-vs-manager / staffing agencies, applied as
    // SQL filters before paging so counts and cursors stay exact. Unknown/unclear rows stay visible. Flag OFF: params
    // ignored. Requires the service key (jobs_public lacks the columns), same as the other saved-constraint filters.
    const prefExclusionsRaw =
      getRuntimeEnv(PREFERENCE_EXCLUSIONS_FLAG, cfEnv) === "true" && hasServiceKey
        ? parsePreferenceExclusionParams(searchParams)
        : {};
    // Clearance/citizen read jobs.work_authorization_requirements (20261204e, owner-applied). While the column is
    // missing those two exclusions degrade to no-ops - never an error (QA2 r397). Title/staffing are unaffected.
    const prefExclusions = await resolvePreferenceExclusionsForQuery(supabaseAdmin, prefExclusionsRaw);

    const excludedParse = parseExcludedSkillParams(searchParams);
    if (!excludedParse.ok) {
      return NextResponse.json({ ok: false, error: "Invalid excluded skills" }, { status: 400 });
    }
    // Owner 9 Dec: until the service key + owner readiness flag are in place the saved excluded skills are IGNORED
    // (never a 503): a saved preference must not degrade anyone's feed. Same rule as industries below.
    // PARTIAL REVERT of #2299, search route only (owner 14 Dec, live measurement at ef04af16): this route answers
    // 500 for any excludedSkills value while the recommended route answers 200 on the same param. Its in-memory
    // exclusion path has never run cleanly in production - with the flag on it died at a packaging error, with the
    // flag off the keys were empty and the path was skipped - so the ungated version throws on something the local
    // tests' mocked env does not reproduce. Restoring the gate returns this route to inert: no filter, but no error
    // card for a reader who saved an exclusion. The flag-gates-the-RPC-not-the-filter rule still holds on the
    // recommended route, where it is proven; the search route gets it back once the throw is fixed with a test that
    // reproduces it under production-shaped env.
    // Owner, 15 Dec: the flag decides whether the database RPC may run, and this route does not use that RPC at all -
    // it filters the rows it already fetched. Gating the KEYS on it made a saved exclusion silently inert in
    // production (measured 14 Dec: excluding ["Python"] returned the same 25 ids as no exclusion, three of them
    // carrying Python). The keys are kept whenever the request can be filtered at all.
    // 15 Dec, live on build a0b9b090e628: the ungated version answers 500 for ANY excludedSkills value - a nonsense
    // skill as much as a real one - while the same request without the param answers 200. That is the ef04af16 throw
    // again, and the per-row fail-open wrapper does not catch it, so it is not in the filter: it is somewhere else
    // that only runs when the keys are non-empty. Until that is identified, the gate is back and the route is inert
    // for a saved exclusion, which is a wrong list but not an error card. The wrapper stays: when the gate is lifted
    // again the filter still cannot 500 on a row.
    const excludedSkillKeys =
      hasServiceKey && excludedSkillsRpcReady(getRuntimeEnv("CM_EXCLUDED_SKILLS_RPC", cfEnv)) ? excludedParse.keys : [];
    // The throw that made this route answer 500 for any excludedSkills value on 14 Dec (ef04af16) was never
    // reproduced, and a filter must never turn a feed into an error card. So the exclusion runs behind this wrapper:
    // if it throws on a row shape we have not seen, the row is kept and the route still answers.
    let exclusionFilterThrew = false;
    const excludesSkill = (row: any): boolean => {
      if (excludedSkillKeys.length === 0) return false;
      try {
        return jobHasAnySkill(row?.skills, excludedSkillKeys);
      } catch (error) {
        if (!exclusionFilterThrew) {
          exclusionFilterThrew = true;
          log.warn("Skill exclusion threw on a row; keeping the row rather than failing the request", { error: String(error) });
        }
        return false;
      }
    };
    // Excluded skills are applied to the rows this route already fetched, never by swapping the base relation for
    // the jobs_without_excluded_skills RPC. Owner report 13 Dec, measured live on an onboarded Free account: the
    // RPC read answered 3.6-4.4 s for 25 rows against ~0.3 s for the same read on the table, because PostgREST wraps
    // a set-returning function in a LATERAL and the ordered, limited outer query can no longer be pushed into it
    // (pg_stat_statements: 110 calls, 3,127 ms mean, 12,573 ms max). The windowed page loop below then starved on
    // that latency and served a partial page: with excludedSkills=["zzzznotaskill"], a set that matches nothing,
    // the route answered 1 job in 11.5 s where no exclusion answered 8 jobs in 4.9 s. Same rule as the recommended
    // route (route.ts:520-523 there): keep the table relation, carry `skills`, filter in memory.
    const needsSkillsForExclusion = excludedSkillKeys.length > 0;
    // A filtered page can come back short, so the read asks for this many extra rows. The windowed branch below
    // fills a page from successive windows and needs no slack; this is for the single-read branches.
    const EXCLUSION_OVERFETCH_ROWS = 100;
    // The displayed score reads the posting's skills (src/lib/jobs/displayScore.ts: the paywall is the skills list, not
    // the arithmetic), and the by-id path selects them. This list did not, unless a skill exclusion happened to need
    // them, so the same job scored one number on the card and another in the detail and the Tracker. Measured on build
    // c415ad595fc4 as a Free reader with a parsed resume: 13 of 50 rows disagreed between the feed and the by-id answer
    // in the same minute, with an identical matchBreakdown on both - the tiles were equal because the breakdown still
    // strips paid inputs, while the number was computed over the skills one path had and the other did not.
    // A reader whose card prints a number is a reader whose score reads skills, so the read asks for them.
    // The exact predicate the score itself uses (src/lib/jobs/displayScore.ts: sharedRawScore returns null without
    // resume signals), not a looser "a resume row exists": a parsed-but-empty profile prints no number, so it must not
    // pay for the column.
    const scoreReadsSkills = hasResumeSignals(displayAnswers?.resumeProfile);
    // Read per query rather than once, so the 42703 fallback can swap the Pro list for `*` on the retry.
    const selectColumnsWithSkills = () => {
      const base = isPro && hasServiceKey ? proSelect() : selectColumns;
      return (needsSkillsForExclusion || scoreReadsSkills) && !base.includes("skills") ? `${base}, skills` : base;
    };

    // Industry include/exclude (the 24-sector axis over companies.industry) and company type include/exclude (the
    // four-bucket axis over companies.category): decided in the database before paging, by one RPC that takes both.
    // While the owner flag / gate / service key is not ready the saved params are IGNORED (never a 503): a saved
    // filter must not degrade anyone's feed, and the sheet already says it is "saved, not applied". Excluded skills
    // is a second relation RPC and cannot be combined with this one, so the pair fails closed (retryable).
    const industryParse = parseIndustryParams(searchParams);
    if (!industryParse.ok) {
      return NextResponse.json({ ok: false, error: "Invalid industries" }, { status: 400 });
    }
    const companyTypeParse = parseCompanyTypeParams(searchParams);
    if (!companyTypeParse.ok) {
      return NextResponse.json({ ok: false, error: "Invalid company types" }, { status: 400 });
    }
    const industryReady = hasServiceKey && industryFilterRpcReady(getRuntimeEnv("CM_INDUSTRY_FILTER_RPC", cfEnv));
    const companyTypeReady = hasServiceKey && companyTypeFilterRpcReady(getRuntimeEnv("CM_COMPANY_TYPE_FILTER_RPC", cfEnv));
    const industryInclude = industryReady ? industryParse.include : [];
    const industryExclude = industryReady ? industryParse.exclude : [];
    const companyTypesInclude = companyTypeReady ? companyTypeParse.include : [];
    const companyTypesExclude = companyTypeReady ? companyTypeParse.exclude : [];
    const industryActive = industryInclude.length > 0 || industryExclude.length > 0 || companyTypesInclude.length > 0 || companyTypesExclude.length > 0;
    if (industryActive && excludedSkillKeys.length > 0) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }

    // Job function section/pill filter (Jobright taxonomy). Parsed here so the degraded answer is decided before any
    // query is built: the relation function replaces the query source, and it cannot share that slot with the industry
    // function. Answering degraded is the same shape the industry filter already uses when it cannot compose, and it
    // is better than dropping one of the two filters silently.
    const jobFunctionArgs = jobFunctionFilterArgs({
      category: searchParams.get(JOB_FUNCTION_CATEGORY_PARAM),
      section: searchParams.get(JOB_FUNCTION_SECTION_PARAM),
      pill: searchParams.get(JOB_FUNCTION_PILL_PARAM),
    });
    const jobFunctionFlagOn = jobFunctionPillFilterEnabled(getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, cfEnv));
    // The args a reader may actually use: a guest gets null here, explicitly, because jobs_public has no
    // job_function columns and a passed-through pill would answer an unfiltered feed that looks filtered.
    const jobFunctionArgsForQuery = jobFunctionArgsForReader({ args: jobFunctionArgs, hasServiceKey });
    const jobFunctionFilter = jobFunctionFilterServable({
      flagOn: jobFunctionFlagOn,
      hasServiceKey,
      args: jobFunctionArgsForQuery,
      industryActive,
    });
    if (jobFunctionFlagOn && jobFunctionArgs && jobFunctionFilter.reason === "industry-conflict") {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }
    const jobFunctionRelation = jobFunctionFilter.servable && jobFunctionArgsForQuery ? jobFunctionArgsForQuery : null;

    const hasActiveFilter = Boolean(
      industryActive ||
      hasFeedConstraints(feedConstraints) ||
      isRequiredYearsRangeActive(requiredYears) ||
      Boolean(yearsBandsExpr) ||
      excludedSkillKeys.length > 0 ||
      (category && category !== "all") ||
      remoteOnly ||
      (countryCodeParam && countryCodeParam.trim() && countryCodeParam.toLowerCase() !== "all") ||
      (locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all") ||
      (jobTypeParam && jobTypeParam.trim() && jobTypeParam.toLowerCase() !== "all") ||
      isExperienceLevelFilterActive(levelParam) ||
      (workModelParam && workModelParam.trim() && workModelParam.toLowerCase() !== "all") ||
      (dateParam && dateParam.trim() && dateParam.toLowerCase() !== "all") ||
      (companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") ||
      (salaryMinParam && parseInt(salaryMinParam, 10) > 0) ||
      (sourceTypeParam && sourceTypeParam.trim() && sourceTypeParam.toLowerCase() !== "all") ||
      (experienceParam && experienceParam.trim() && experienceParam.toLowerCase() !== "all" && experienceParam.toLowerCase() !== "all experience") ||
      cleanQuery
    );

    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    // The filter-bar values as one object, so the relaxation ladder can hand the SAME builder a set with one filter
    // cleared without a second query builder existing (owner, 13 Dec). Strict unless a rung is being read.
    const strictFilterBar = {
      category, remoteOnly, countryCode: countryCodeParam, location: locationParam, jobType: jobTypeParam,
      level: levelParam, experience: experienceParam, workModel: workModelParam, date: dateParam, salaryMin: salaryMinParam,
    };
    type FilterBar = typeof strictFilterBar;
    // The salary floor is hard (owner, 13 Dec): it is not a rung, so no widened query drops it. The only way past it is
    // the reader asking, `belowFloor=1`, and the rows that answer that ask are marked like any other widened row.
    const salaryFloorActive = Boolean(salaryMinParam && parseInt(salaryMinParam, 10) > 0);
    const belowFloor = salaryFloorActive && belowFloorRequested(searchParams.get(BELOW_FLOOR_PARAM));
    if (belowFloor) strictFilterBar.salaryMin = "";
    let filterBar: FilterBar = strictFilterBar;
    // One question for every place this route has to apply the location authority: the scan below, and the single guard
    // before the payload is built. The clause is a prefilter, not the answer (see locationFilter.ts). It reads
    // `filterBar` at the moment it is asked, because a relaxed rung may clear the place - a flag computed before the
    // ladder would say "filter on" for a page the ladder deliberately widened.
    const locationFilterActive = () => Boolean(filterBar.location && filterBar.location.trim() && filterBar.location.toLowerCase() !== "all");

    // Keyset cursor decoding
    const cursor = decodeCursor(cursorParam);
    const isEligibilityFilterActive = Boolean(isEligibilityActive && normalizedUserCountries.codes.length > 0);
    // A keyword search ORs unindexed substring branches, so an exact count scans every row and runs into the
    // 15s statement timeout (then re-runs). Keyword searches take the planner estimate; the page itself is still exact.
    const estimatedCountFlagOn = searchEstimatedCountEnabled(getRuntimeEnv(SEARCH_ESTIMATED_COUNT_FLAG, cfEnv));
    const hasUnindexedFilter = Boolean(
      (jobTypeParam && jobTypeParam.trim() && jobTypeParam.toLowerCase() !== "all") ||
      (workModelParam && workModelParam.trim() && workModelParam.toLowerCase() !== "all") ||
      (locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all") ||
      (companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") ||
      (sourceTypeParam && sourceTypeParam.trim() && sourceTypeParam.toLowerCase() !== "all") ||
      (experienceParam && experienceParam.trim() && experienceParam.toLowerCase() !== "all" && experienceParam.toLowerCase() !== "all experience") ||
      isRequiredYearsRangeActive(requiredYears) ||
      Boolean(yearsBandsExpr) ||
      industryActive ||
      excludedSkillKeys.length > 0
    );
    // FEED_NO_COUNT: no count is requested at all, and totalCount is answered as null rather than 0.
    const feedNoCount = feedNoCountEnabled();
    const initialCountMode: "exact" | "estimated" | null = feedNoCount ? null : searchCountMode(
      { hasActiveFilter, eligibilityActive: isEligibilityFilterActive, hasQuery: Boolean(cleanQuery), hasUnindexedFilter },
      estimatedCountFlagOn
    );
    // fetch 1 extra to determine hasNextPage, plus slack when rows can be dropped after the read
    const fetchLimit = pageSize + 1 + (needsSkillsForExclusion ? EXCLUSION_OVERFETCH_ROWS : 0);
    const isMultiWord = cleanQuery && cleanQuery.includes(" ");

    const sortByParam = searchParams.get("sortBy") || "match";
    // Only the match sort leads with verified, so only its cursor carries that key.
    // Timeout-only fallback (guest/Free list path): set when the verified-first query hit a statement timeout (57014) and the
    // query is re-issued in plain date order. Never set on a normal search, so normal ordering and cursors are unchanged.
    let verifiedOrderDropped = false;
    // Statement-timeout ladder: the number of days the retry window used, or null when no retry happened.
    let windowDaysApplied: number | null = null;
    // Set when the windowed branch ran out of budget with rows already accumulated: the page is real rows from the
    // reader's own filter, cut short. It answers as a short page with a cursor, never as an empty failure (17 Dec).
    let budgetCutPage = false;
    // The scan's own deadline and signal, captured so the relaxation ladder below runs under the SAME budget as the scan
    // instead of a fresh one (18 Dec). A rung clears the reader's location filter at the deep anchor, which is exactly
    // where the unfiltered read costs seconds, and the only bound was a between-rungs check that a single query never
    // returns to.
    let scanDeadlineAt: number | null = null;
    let scanAbortSignal: AbortSignal | undefined;
    // Set when a rung or the tail was dropped because the scan's budget was spent. A short page from that is not the end
    // of the feed, and hasNextPage has to say so.
    let ladderBudgetDropped = false;
    // The last raw row the scan read, kept for one reason: a page whose rows were all filtered out can still carry a real
    // position to continue from, and the cursor for it is this row. Without it a dropped rung would either end the walk or
    // claim a next page with no cursor to ask for (18 Dec).
    let scanLastRawCursor: { posted_at: string | null; id: string | number; verified?: boolean | null } | null = null;
    const ladderBudgetLeftMs = () =>
      scanDeadlineAt !== null
        ? scanDeadlineAt - Date.now()
        : typeof opts.handlerDeadlineAt === "number"
          ? opts.handlerDeadlineAt - Date.now() - SEARCH_SEND_RESERVE_MS
          : Number.POSITIVE_INFINITY;
    /**
     * A ladder query - one rung, or the tail - under the scan's abort signal and whatever is left of the scan's budget.
     * No timeout number of its own: a second number to tune is how this went wrong. If the budget is spent the query is
     * not attempted at all, and a query that does not answer in the time left is abandoned rather than awaited, because an
     * abort cancels the request but does not necessarily settle the promise waiting on it.
     */
    const boundedLadderQuery = async (q: any, label: string): Promise<{ ok: boolean; value?: any }> => {
      const left = ladderBudgetLeftMs();
      if (left <= 0) {
        debugMark(opts.debug, `${label}_skipped_budget`);
        return { ok: false };
      }
      const withSignal = scanAbortSignal && typeof q?.abortSignal === "function" ? q.abortSignal(scanAbortSignal) : q;
      const settled = Promise.resolve(withSignal);
      settled.catch(() => undefined);
      debugMark(opts.debug, `${label}_issued`);
      const started = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const raced = await Promise.race([
          settled.then((value: any) => ({ kind: "settled" as const, value })),
          new Promise<{ kind: "timeout" }>((resolve) => { timer = setTimeout(() => resolve({ kind: "timeout" }), left); }),
        ]);
        if (raced.kind === "timeout") {
          debugMark(opts.debug, `${label}_unresolved`);
          return { ok: false };
        }
        debugMark(opts.debug, `${label}_resolved`, Date.now() - started);
        return { ok: true, value: raced.value };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    // A page the handler's own deadline cut short, as opposed to the scan's budget (18 Dec). Separate because the two
    // mean different things to a reader and to whoever reads the header: the budget ran out inside the scan, the
    // deadline ran out around the whole request.
    let deadlineCutPage = false;
    const matchLeadsWithVerified = () => sortByParam === "match" && !verifiedOrderDropped;
    // The cursor says which order minted it, not only where it stops (22 Dec). `verified: null` used to stand for two
    // different things - "this row's verified is NULL" and "this page was in date order" - and a rung cursor, which
    // always carries a third element, was read as the first. A date-ordered page then handed the next hop a null-verified
    // anchor, that hop ran the verified-first query, and the null arm of keysetAfterFilter admits every row, so the anchor
    // was lost and page one came back again. Measured live on 17c12e6c, `location=Kohima`: page 1's cursor pointed at
    // 17:06:59 and hop 2 served the same 25 rows, row for row, while the unfiltered walk was clean. `dateOrder` is that
    // statement made explicitly, and a date-ordered page with no rung still mints the same 2-part cursor it always did.
    const cursorKeyOpts = (r: { verified?: boolean | null }) => (matchLeadsWithVerified() ? { verified: r.verified ?? null } : { dateOrder: true });
    // Stable pagination (#1147 decision), flag OFF by default: OFF leaves every key and query below unchanged.
    const stableEnv = { [STABLE_SEARCH_FLAG]: getRuntimeEnv(STABLE_SEARCH_FLAG, cfEnv), [FEED_SESSION_SECRET_ENV]: getRuntimeEnv(FEED_SESSION_SECRET_ENV, cfEnv) };
    const stableOn = isFlagEnabled(STABLE_SEARCH_FLAG, stableEnv);
    const cursorTs = (v: string | null | undefined) => cursorPostedAt(v, stableOn) as string | null | undefined;
    const sessionKey = isMultiWord ? null : sessionSecret(stableEnv, FEED_SESSION_SECRET_ENV);
    const binding = sessionKey ? searchBinding(searchParams, userId, isPro ? "pro" : userId ? "free" : "guest", pageSize) : null;

    let ftsDisabled = false;
    let relatedAppended = false;
    // Which of the four query shapes below actually ran. Only read by the ?diag=1 line further down, which exists so a
    // feed anomaly can be pinned from one load instead of from guesswork.
    let queryShape = "unset";

    const buildSearchQuery = (
      countMode: "exact" | "estimated" | null,
      activeCursor?: { posted_at: string | null; id: string | number } | null,
      activeFrom?: number,
      activeLimit?: number,
      selectOverride?: string,
      titleOnlyOr?: string,
      postedAfter?: string | null,
      // Rows to skip BELOW an anchor. Only a page-number request passes one (the ladder's continuation from the strict
      // set's last row); every cursor read leaves it at 0 and keeps its plain limit, because its anchor has already
      // advanced the position.
      anchorOffset = 0
    ) => {
      const relationRpc = industryActive || Boolean(jobFunctionRelation);
      let query = (industryActive
        ? (supabaseAdmin as any).rpc(
            INDUSTRY_FILTER_RPC,
            { p_include: industryInclude, p_exclude: industryExclude, p_type_include: companyTypesInclude, p_type_exclude: companyTypesExclude },
            countMode ? { count: countMode } : undefined
          )
        : jobFunctionRelation
          ? (supabaseAdmin as any).rpc(
              JOB_FUNCTION_FILTER_RPC,
              jobFunctionRelation,
              countMode ? { count: countMode } : undefined
            )
          : supabaseAdmin.from(targetTable))
        .select(selectOverride ?? selectColumnsWithSkills(), countMode && !relationRpc ? { count: countMode } : undefined).or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active");

      if (yearsBandsExpr) query = query.or(yearsBandsExpr);

      // Category filter matching getLiveJobs logic. Read from filterBar so a relaxed rung can clear it; the rung's
      // own resolution is computed here rather than reused from the strict request.
      const rungCategory = filterBar.category;
      const rungCategoryResolution = resolveCategoryParam(sanitizeSearchQuery(rungCategory));
      // The expression is built from the value the taxonomy RESOLVED, not from the raw one (owner report, 16 Dec, via
      // main). A display slug - "marketing-and-growth", the spelling the chip's label slugifies to and the one a shared
      // link carries - is a single unknown token to the tokenizer, so its expression was an exact-category clause no row
      // carries plus a whole-word title phrase: it matched nothing, and because a non-null expression REPLACES the
      // category filter below, it took the filter down with it. Measured live on 0fb57db2, same filters, same six
      // resolved category values: category=marketing gave 50 strict rows and no relaxation, category=marketing-and-growth
      // gave 0 strict rows and a page spread across marketing, engineering, ai, data, design, hospitality and sales.
      // The rule is additivity: the expression may only narrow a filter that is already there, never stand in for it.
      const exprSource = rungCategoryResolution.kind === "resolved" && rungCategoryResolution.key !== rungCategory.trim().toLowerCase()
        ? rungCategoryResolution.key
        : rungCategory;
      const rungJobFunctionExpr = jobFunctionFilterEnabled(getRuntimeEnv(JOB_FUNCTION_FILTER_FLAG, cfEnv)) && rungCategory && rungCategory !== "all"
        ? jobFunctionOrExpression(exprSource)
        : null;
      if (rungJobFunctionExpr) {
        query = query.or(rungJobFunctionExpr);
      } else if (rungCategory && rungCategory !== "all") {
        const c = rungCategoryResolution.key;
        const categorySpec = categoryFilterSpec(c);
        if (categorySpec) {
          // One definition, shared with the catalog that counts this chip (categoryTitleFallback.categoryFilterSpec):
          // the stored category values it selects, then the whole-word title terms that also belong to it.
          query = categorySpec.terms.length
            ? query.or(categoryFilterOrClause(categorySpec))
            : query.in("category", categorySpec.categories);
        } else if (c === "internships") {
          query = query.or("job_type.eq.internship,title.ilike.%internship%,title.ilike.%internships%,title.ilike.% intern %,title.ilike.intern %,title.ilike.% intern,title.ilike.%-intern%,title.ilike.%(intern)%,title.ilike.%co-op%,title.ilike.%coop%");
        } else if (c === "remote") {
          query = query.eq("remote", true);
        } else if (c === "fresher") {
          query = query.or("title.ilike.%junior%,title.ilike.%entry%,title.ilike.%associate%,title.ilike.%internship%,title.ilike.% intern %,job_type.eq.internship");
      } else if (c === "other") {
        // A title ilike '%other%' would match 'Mother'/'Brother', so this never matches on the title. It is the
        // REMAINDER: a null category, an empty one, or a value the list does not represent (owner report, 12 Dec -
        // Other held exactly one job). Falls back to the exact value when the catalog could not be read.
        const otherClause = otherCategoryClause(null);
        query = otherClause ? query.or(otherClause) : query.eq("category", "other");
      } else {
        // Resolved category: exact values only. The wildcard on the category column was the accidental match
        // ("Mobile, AL" for the mobile chip, "Production" for product) and the expensive plan.
        query = rungCategoryResolution.kind === "resolved"
          ? query.in("category", rungCategoryResolution.values)
          : query.or(`category.ilike.%${c}%,title.ilike.%${c}%`);
      }
    }

    if (filterBar.remoteOnly) {
      query = query.eq("remote", true);
    }

    if (filterBar.countryCode && filterBar.countryCode.trim() && filterBar.countryCode.toLowerCase() !== "all") {
      // Accept both ISO codes ("IN") and full names ("India"). This route uppercased the raw value and matched
      // country_code, so a country NAME matched nothing and the page came back empty - measured live on 19 Dec:
      // /api/jobs/search?country=India returned 0 rows and hasMore false, the same call with country=IN returned 25,
      // while /api/jobs/recommended?countryCode=India already normalised and returned 25. One helper, both callers, so
      // the two routes cannot answer the same request differently.
      const rawCountry = sanitizeSearchQuery(filterBar.countryCode).trim();
      if (rawCountry) {
        const resolvedCodes = normalizeUserCountries([rawCountry]).codes;
        // Owner flag CM_COUNTRY_EQUALITY_ONLY (strict "true"): the picked country code plus XX in one country_code
        // list, where XX is the reserved remote-anywhere sentinel written at ingest. A null country_code matches
        // nothing. No location text is compared. OFF keeps the historical OR clause unchanged.
        const pickedCountry = explicitCountryConstraint(
          resolvedCodes,
          rawCountry,
          countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) }),
        );
        if (pickedCountry.kind === "or") {
          query = query.or(pickedCountry.expr);
        } else {
          query = query.eq("country_code", pickedCountry.code);
        }
      }
    }

    if (filterBar.location && filterBar.location.trim() && filterBar.location.toLowerCase() !== "all") {
      // Pool query through the shared resolver: a bare ilike on the typed term kept the other spellings out of the
      // pool entirely, so "Gurgaon" could not return "Gurugram" rows however the filter below resolved them.
      query = applyLocationPoolFilter(query, filterBar.location);
    }

    const jobTypeClause = jobTypeOrClause(filterBar.jobType);
    if (jobTypeClause) query = query.or(jobTypeClause);

    if (filterBar.level && filterBar.level.trim() && filterBar.level.toLowerCase() !== "all") {
      query = applyExperienceLevelQuery(query, filterBar.level);
    }

    if (filterBar.experience && filterBar.experience.trim() && filterBar.experience.toLowerCase() !== "all" && filterBar.experience.toLowerCase() !== "all experience") {
      const exp = filterBar.experience.trim().toLowerCase();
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
          .or("title.ilike.%junior%,title.ilike.%entry%,title.ilike.%associate%")
          .not("title", "ilike", "%senior%")
          .not("title", "ilike", "%sr.%")
          .not("title", "ilike", "%staff%")
          .not("title", "ilike", "%principal%")
          .not("title", "ilike", "%lead%");
      } else if (exp.includes("5") || exp.includes("senior") || exp.includes("sr")) {
        query = query.or("title.ilike.%senior%,title.ilike.%sr.%");
      }
    }

    const workModelClause = workModelOrClause(filterBar.workModel);
    if (workModelClause) query = query.or(workModelClause);

    // 24h / 3d / 7d / 30d. A NULL posted_at (unknown source date) never passes an active window.
    const postedCutoff = datePostedCutoff(filterBar.date);
    // Statement-timeout retry window (see the ladder below). Only ever set on a retry after a 57014.

    if (postedCutoff) query = query.gte("posted_at", postedCutoff);
    // Retry-only window floor: set by the statement-timeout ladder, never on a normal search.
    if (postedAfter) query = query.gte("posted_at", postedAfter);

    query = applyFeedConstraints(query, feedConstraints);
    query = applyRequiredYears(query, requiredYears);
    // Owner 9 Dec preference exclusions: SQL-side so paging/counts stay exact; unknown rows stay visible.
    if (preferenceExclusionsActive(prefExclusions)) query = applyPreferenceExclusions(query, prefExclusions);

    // Company filter (server-side). Paid-only (owner, 6 Dec): COMPANY_FILTER_REQUIRES_PRO is ON, so a guest or
    // Free account's company param is dropped here and the drawer shows a lock instead of a control that
    // cannot change the feed. One gate, one line to change the policy.
    if (companyFilterAllowed(isPro) && companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") {
      if (hasServiceKey) {
        const cleanComp = sanitizeSearchQuery(companyParam).trim();
        if (cleanComp) {
          // Filter on `company`, the column `jobs` actually has. The old clause also asked for `company_slug`, which
          // lives on job_postings (and the jobs_public view exposes it as a NULL literal), so PostgREST rejected the
          // whole request as an unknown column and the catch below turned it into the degraded 503 - every Pro company
          // filter came back as "Couldn't load jobs" with zero rows. Callers pass the company's display name
          // (?company=Ensono), so matching the name is the whole filter; nothing in the app sends a slug.
          query = query.ilike("company", `%${cleanComp}%`);
        }
      }
    }

    // Salary Min filter (only where salary exists). The threshold is converted to USD-yearly first, because the number
    // the user chose carries their own currency (Preferences target salary) and comparing an INR target as if it were
    // USD let almost every rupee row through. A request that names no currency reads the profile's, then its country's,
    // then USD - see resolveFloorCurrency.
    if (filterBar.salaryMin) {
      if (hasServiceKey) {
        const minVal = parseInt(filterBar.salaryMin, 10);
        if (!isNaN(minVal) && minVal > 0) {
          // What the request said, then what the profile saved, then the profile's country, then USD (18 Dec): a
          // profile with a floor and no currency used to reach here as null and be read as dollars, which is the case
          // #1477 exists for.
          const floorCurrency = resolveFloorCurrency({
            requested: searchParams.get("salaryMinCurrency") || searchParams.get("salaryCurrency"),
            saved: userSalaryCurrencyRaw,
            countryCode: userCountryCode,
          });
          const minUsdYearly = salaryMinToUsdYearly(minVal, floorCurrency);
          query = applySalaryMin(query, minUsdYearly, salaryMinNormalizedEnabled(getRuntimeEnv(SALARY_MIN_NORMALIZED_FLAG, cfEnv)));
        }
      }
    }

    // Source Type filter (ats, direct, aggregator). One parse rule with the recommended route: a value outside the
    // three the UI offers is a 400, never a substring OR that quietly matches something else.
    const sourceTypeParse = parseSourceTypeParam(sourceTypeParam);
    if (sourceTypeParse.kind === "unknown") {
      return NextResponse.json({ error: `Unknown source type: ${sourceTypeParse.raw}`, code: "UNKNOWN_SOURCE_TYPE" }, { status: 400 });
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


    if (sponsorshipFilterOn) query = query.or(SPONSORSHIP_NOT_NO_FILTER);

    // Search query matching: company and description guarded when jobs_public is used
    if (titleOnlyOr) {
      // Smarter-search stages B/C: title-only (never company/description/location, so no new oracle for any tier).
      query = query.or(titleOnlyOr);
    } else if (cleanQuery) {
      const parts = cleanQuery.split(" ").filter((p) => p.length >= 2);
      if (hasServiceKey) {
        // Owner, 6 Dec: company matching in free-text search unmasks a locked employer, so it is
        // paid-only. For guests/Free the company term (and the FTS vector, which embeds company)
        // is dropped. The non-Pro clause keeps the effective FTS-era behavior minus company:
        // title/location substring matching only (search-perf-A already dropped the unindexed
        // description/category ILIKE from the non-Pro keyword path; re-adding them would reopen
        // the description identity oracle, privacyIdentityMatrix F2).
        const legacyOr = (term: string) =>
          isPro
            ? `title.ilike.%${term}%,company.ilike.%${term}%,location.ilike.%${term}%,category.ilike.%${term}%,description.ilike.%${term}%`
            : `title.ilike.%${term}%,location.ilike.%${term}%`;
        if (isPro && shouldAttemptFts({ cleanQuery, targetTable, hasServiceKey, excludedSkillCount: excludedSkillKeys.length + (industryActive ? 1 : 0), ftsDisabled })) {
          // Rows 63/64: indexed FTS match ORed with the full legacy substring predicate
          // (zero recall regression). One-shot legacy fallback below if the column is absent.
          query = query.or(ftsOrClause(cleanQuery));
        } else if (parts.length > 1) {
          for (const p of parts) {
            query = query.or(legacyOr(p));
          }
        } else {
          query = query.or(legacyOr(cleanQuery));
        }
      } else {
        // jobs_public lacks company and description columns
        if (parts.length > 1) {
          for (const p of parts) {
            query = query.or(
              `title.ilike.%${p}%,location.ilike.%${p}%,category.ilike.%${p}%`
            );
          }
        } else {
          query = query.or(
            `title.ilike.%${cleanQuery}%,location.ilike.%${cleanQuery}%,category.ilike.%${cleanQuery}%`
          );
        }
      }
    }

    const winLimit = activeLimit ?? fetchLimit;
    const winCursor = activeCursor !== undefined ? activeCursor : cursor;
    if (shouldSkipVerifiedFirst({
      flagOn: searchSkipVerifiedFirstEnabled(getRuntimeEnv(SEARCH_SKIP_VERIFIED_FIRST_FLAG, cfEnv)),
      sortBy: sortByParam, isMultiWord: Boolean(isMultiWord), hasUnindexedFilter, excludedSkills: excludedSkillKeys.length > 0,
      industryActive, stableSessionActive: Boolean(sessionKey), cursor: winCursor as { verified?: boolean | null } | null | undefined, page, hasCursorParam: Boolean(cursorParam),
    })) {
      verifiedOrderDropped = true; // date-order query now; verified rows go first inside the window below (same as the timeout fallback)
    }
    const winFrom = activeFrom !== undefined ? activeFrom : from;

    if (isMultiWord) {
      queryShape = "multi-word-limit-200";
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).limit(200);
    } else if (winCursor) {
      queryShape = "keyset-cursor";
      // Keyset cursor pagination (no OFFSET, 0ms on 100k+ rows). The predicate follows the exact sort order:
      // the match sort leads with verified, so its cursor carries verified (legacy 2-part cursors keep the old predicate).
      const kc = { ...winCursor, id: String(winCursor.id) };
      query = query.or(keysetAfterFilter(matchLeadsWithVerified() ? kc : { ...kc, verified: undefined }));
      if (matchLeadsWithVerified()) {
        query = query.order("verified", { ascending: false });
      }
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false });
      // The rows below an anchor are the list's continuation, and a page-number request asks for a position inside it.
      query = anchorOffset > 0
        ? query.range(anchorOffset, anchorOffset + winLimit - 1)
        : query.limit(winLimit);
    } else if (page > 1 && !cursorParam && winFrom > 0) {
      queryShape = "offset-range";
      // Legacy offset pagination fallback for backward compatibility
      if (matchLeadsWithVerified()) {
        query = query.order("verified", { ascending: false });
      }
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).range(winFrom, winFrom + winLimit - 1);
    } else {
      queryShape = "page-1-keyset";
      // Page 1 initial keyset query
      if (matchLeadsWithVerified()) {
        query = query.order("verified", { ascending: false });
      }
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(winLimit);
    }

      return query;
    };

    let rows: any[] = [];
    let hasNextPage = false;
    let nextCursor: string | null = null;
    let appliedEligibility: { countries: string[]; filteredOut: number } | null = null;
    // With FEED_NO_COUNT there is no total to report: null, never 0. The response line keeps its shape.
    let approximateTotalCount: number | null = feedNoCount ? null : 0;
    let totalCountScope: "matched" | "unfiltered_estimate" = "matched";

    // Session page k: only the ids its signed continuation holds, under every current filter, in frozen order.
    let sessionServed: number | null = null;
    const sessionToken = sessionKey && binding && cursorParam ? req.headers.get(SESSION_HEADER) : null;
    const sessionRead = sessionToken
      ? await readFeedPage({ token: sessionToken, binding: binding!, secret: sessionKey!, pageSize, now: Date.now() })
      : null;
    if (sessionRead?.ok) {
      const { data: sData, error: sErr } = await withDbTiming(buildSearchQuery(null, null, 0, sessionRead.ids.length).in("id", sessionRead.ids));
      if (!sErr) {
        let survivors: any[] = orderSurvivors(sessionRead.ids, (sData || []) as any[]);
        // A frozen page must honour the current exclusions too, or a session page shows a row the reader excluded.
        if (needsSkillsForExclusion) survivors = survivors.filter((r) => !excludesSkill(r));
        if (isEligibilityFilterActive) {
          const kept = survivors.filter((r) => isJobEligible(r, normalizedUserCountries.codes, { filterEnabled: true }));
          appliedEligibility = { countries: normalizedUserCountries.names, filteredOut: survivors.length - kept.length };
          totalCountScope = "unfiltered_estimate";
          survivors = kept;
        }
        rows = survivors;
        // A capped session's last page hands over to today's keyset cursor, so search stays unbounded.
        hasNextPage = sessionRead.page < sessionRead.pageCount || sessionRead.capped;
        const last = rows[rows.length - 1];
        // shortcut: a session page whose every id dropped out ends paging here; rare, upgrade by signing a boundary key.
        nextCursor = hasNextPage && last ? encodeCursor(cursorTs(last.posted_at), last.id, cursorKeyOpts(last)) : null;
        sessionServed = sessionRead.page;
      }
    }

    // Task 10: signed-in shared cache of the user-independent ranked rows (SIGNED_IN_SHARED_CACHE_ENABLED, OFF).
    // Every per-user field (matchScore, currency, masking) is computed below from these rows, hit or miss.
    // A session page serves its own frozen ids: it neither reads nor writes the shared rows cache (its rows are not the keyset page for this query).
    // The shared rows cache holds rows fetched by whoever filled it, and those rows may carry no `skills` column, so
    // an exclusion could not be applied to them. A request with exclusions neither reads nor writes it.
    const rowsCache = sessionServed !== null || needsSkillsForExclusion ? { hit: null, store: async () => {} } as Awaited<ReturnType<typeof signedInRowsCache>> : await signedInRowsCache(req, (n) => getRuntimeEnv(n, cfEnv), {
      tier: userId ? (isPro && hasServiceKey ? "pro" : "free") : null,
      eligibilityActive: isEligibilityFilterActive,
    });
    if (sessionServed !== null) {
      // served above; totalCount stays 0 so the client keeps page 1's total (it ignores a 0 total on later pages)
    } else if (rowsCache.hit) {
      rows = rowsCache.hit.rows as any[];
      ({ hasNextPage, nextCursor, approximateTotalCount } = rowsCache.hit);
      if (feedNoCount) approximateTotalCount = null;
      totalCountScope = rowsCache.hit.totalCountScope as typeof totalCountScope;
    // A location filter joins this branch (17 Dec): its row match is a real in-memory filter, so it needs the same
    // over-fetch the eligibility and skill filters get. Without it the row match ran after the page was cut, and a
    // San Francisco page of 25 came back as the handful of rows that survived "Mansfield" being dropped - the reader
    // pushed into the relaxation ladder for a reason that was never theirs. The rows are decided by locationAdmitsRow
    // in the accumulation loop below, the same authority the post-page filter uses.
    } else if ((isEligibilityFilterActive || needsSkillsForExclusion || locationFilterActive()) && !isMultiWord) {
      // (1) Search windowed fetching: keep fetching windows until pageSize eligible rows or a 5-window cap
      let accumulatedEligible: any[] = [];
      // One id, one card. The scan below appends whatever a window returns, so a window that hands back rows already on
      // the page puts the same job on it twice: measured on the rungBudget fixture, ten cards made of two ids. The live
      // shape of the same thing is an anchor that does not advance (ties on posted_at, a stale cursor, a cached read),
      // which is the duplicate-rows family already seen in production. This dedupes the PAGE, not the pool: the pool
      // read is a candidate set and scoring may legitimately see one job twice from two sources.
      const scannedIds = new Set<string>();
      let totalFilteredOut = 0;
      let curCursor = cursor;
      let curFrom = from;
      let windowCount = 0;
      let rawHasMore = false;
      let estimatedCountVal: number | null = null;

      // Bounded scan: each window reads at least 100 raw rows (not just pageSize), 5 windows max.
      // A small page after many ineligible rows no longer comes back empty.
      // One window reads at least 100 raw rows and the loop runs to five (500 raw). San Francisco's measured survival
      // under the boundary match is 298 of 1,328 rows, about one in 4.5, so a 25-row page needs roughly 113 raw rows
      // and a 100-row page about 450: both fit inside the existing five-window cap, which is the ceiling. A bounded
      // multiplier, never an unbounded scan.
      const scanSize = isEligibilityFilterActive || needsSkillsForExclusion || locationFilterActive() ? Math.max(pageSize, 100) : pageSize; // this branch only runs when an in-memory filter is active; the guard keeps any other caller at pageSize
      // A total budget for this branch, not a per-query one. The window loop below can stack a first window, an
      // estimated-count fallback and up to three narrower retries, and each of those is a round trip to a slow
      // query. Without a deadline the worst case is unbounded and the caller gets no status code at all. 8000ms
      // and the same degraded body the recommended route already proves in production.
      const configuredBudgetMs = Math.max(
        500,
        parseInt(getRuntimeEnv("SEARCH_QUERY_BUDGET_MS", cfEnv) || "8000", 10) || 8000
      );
      // The request deadline is what the reader actually waits for, and it sits BELOW this branch's own budget (6500
      // against 8000 by default), so a scan that ran to its own budget could never answer: the wrapper answered first
      // and the rows already found were thrown away with an empty 503 - measured at 6.6s on 17 Dec, which is how the
      // partial-page answer below stayed dead code until it was checked on the live build. The derived budget holds
      // back the ladder's floor and the send, so what follows the expiry can still happen inside the deadline.
      // Forced (debug only, two keys required): spend the scan budget at once so the fallback runs on a live read. Every
      // normal request keeps exactly the budget it had.
      const searchBudgetMs = opts.forcedDeadline ? 1 : resolveWindowedBudgetMs(configuredBudgetMs, opts.deadlineAt);
      const searchDeadline = Date.now() + searchBudgetMs;
      // A signal as well as a deadline. The deadline alone stops the route waiting and starting more queries, but
      // the slow query itself would run to the statement timeout (48-54s measured on the salary path) and keep
      // holding a connection that everything else shares. AbortSignal.timeout fires the abort at the same moment,
      // so the query is cancelled rather than abandoned.
      const searchBudgetSignal = AbortSignal.timeout(searchBudgetMs);
      // Hand the same deadline and signal to the relaxation ladder below: a rung must not get a fresh budget of its own.
      scanDeadlineAt = searchDeadline;
      scanAbortSignal = searchBudgetSignal;
      const budgetExpired = () => Date.now() >= searchDeadline;
      // Every query this branch issues is bounded twice: by the scan's budget (the abort signal, which stops the
      // statement) and by the handler's own deadline, which resolves as a synthetic error rather than a response. The
      // second bound is what makes the loop able to answer before the wrapper does: the wrapper's response carries no
      // Server-Timing and no rows, and a single statement can outlive any budget checked only between statements.
      const HANDLER_DEADLINE_CODE = "CM_HANDLER_DEADLINE";
      // A scan window's deadline, held back from the request deadline by the send reserve: the loop has to stop early
      // enough to format and send the rows it already has. This is not cosmetic. With both bounds on the same instant
      // the outer race in handleSearch always won the same tick and answered an empty 503 while the loop was holding
      // three of the reader's rows - measured on this tree, which is what made the rows path dead code (18 Dec).
      // A ceiling shorter than the reserve leaves no room for a cut page at all (MIN_RESPONSE_DEADLINE_MS is 500, the
      // reserve 2,200): there the outer race at the deadline is the answer and the scan's own budget stays the loop's
      // only bound, which is exactly what a 600ms ceiling did before this and must keep doing.
      const loopDeadlineAt = opts.handlerDeadlineAt === undefined ? undefined : opts.handlerDeadlineAt - SEARCH_SEND_RESERVE_MS;
      const handlerDeadlineAt = loopDeadlineAt !== undefined && loopDeadlineAt > Date.now() ? loopDeadlineAt : undefined;
      const deadlineHit = (e: any) => e?.code === HANDLER_DEADLINE_CODE;
      const deadlineError = () => ({ data: null, count: null, error: { code: HANDLER_DEADLINE_CODE, message: "handler deadline" } });
      // The scan's own bound, without the handler deadline: every window in the loop below runs on this one. The floor
      // read does NOT, and could not: this signal is created once at branch entry for the scan's budget, and the floor
      // only runs once that budget is spent, so by then it has already fired and fetch rejects at once on an aborted
      // signal. A mock that ignores abortSignal kept the serve green while it was dead in production (18 Dec, found by
      // the keeper). The floor has its own bound below, and it is not held to the loop's deadline either: at production
      // numbers the floor ends on exactly that instant (budget expiry + floor = deadline - send).
      const withScanSignal = (q: any) => (typeof q?.abortSignal === "function" ? q.abortSignal(searchBudgetSignal) : q);
      // Each statement in this branch, timed and recorded in order when the debug header asked for it. Without the header
      // this is withDbTiming and nothing else (18 Dec).
      let debugWindowSeq = 0;
      const timedWindow = async (q: any) => {
        if (!opts.debug) return withDbTiming(q);
        const name = `window${++debugWindowSeq}`;
        debugMark(opts.debug, `${name}_issued`);
        const started = Date.now();
        const value = await withDbTiming(q);
        debugMark(opts.debug, `${name}_resolved`, Date.now() - started);
        return value;
      };
      // The floor read's own signal, started when the floor starts, so it is a bound on that read rather than a bound
      // that expired before the read existed. It is a controller rather than AbortSignal.timeout because it has to be
      // abortable: a read left running past the answer keeps the isolate busy, and that is the gap between an answer the
      // server built at 6,500ms and a browser that received it at 9.3-9.7s (18 Dec).
      const withFloorSignal = (q: any, signal: AbortSignal) => (typeof q?.abortSignal === "function" ? q.abortSignal(signal) : q);
      const budgetQuery = (q: any) => {
        const withSignal = withScanSignal(q);
        if (handlerDeadlineAt === undefined) return withSignal;
        const left = handlerDeadlineAt - Date.now();
        if (left <= 0) return Promise.resolve(deadlineError());
        // The module's own bound, not a hand-rolled race. A `finally` around a returned race runs as this function
        // returns, before the race has settled at all, so it cancelled the deadline on the spot and the loop's bound
        // never fired once: every slow window fell through to the outer race in handleSearch (18 Dec, found by the rows
        // test). withResponseDeadline clears its timer when the race settles and detaches the losing branch.
        return withResponseDeadline<any>(() => Promise.resolve(withSignal as any), left, () => deadlineError());
      };

      while (windowCount < 5 && accumulatedEligible.length < pageSize) {
        if (budgetExpired()) {
          // Rows already accumulated are a real page of the reader's own filter, cut short by the budget. Answering 503
          // with an empty array there is the lie this closes (17 Dec): a sparse city's page 3 walks past the dated
          // rows, the next window costs seconds, and the reader was told there was nothing more when the query had
          // only run out of time. A short page with a cursor says what exists and keeps the way forward. Zero rows
          // stays the honest 503 below: a short page with nothing on it is worse than the failure.
          if (accumulatedEligible.length > 0) {
            budgetCutPage = true;
            log.warn("search window budget expired with rows accumulated; serving them as a partial page", {
              rows: accumulatedEligible.length,
              windows: windowCount,
            });
            break;
          }
          log.warn("search window budget expired; serving the degraded body instead of waiting");
          return NextResponse.json(
            { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
            // The header every other 503 on this route carries (17 Dec): without it the page sees a failure it has
            // no reason for, which is the unexplained failure the request deadline was added to remove.
            { status: 503, headers: { "x-cm-degraded": "query-timeout" } }
          );
        }
        windowCount++;
        const isFirst = windowCount === 1;
        const countMode = isFirst ? initialCountMode : null;
        const winLimit = scanSize + 1; // +1 to determine if raw rows have more

        let queryResult = await timedWindow(budgetQuery(buildSearchQuery(countMode, curCursor, curFrom, winLimit)));
        // A named column the table does not have is the one way this select can be wrong, and it must not reach a
        // reader as an error. It runs before the FTS retry on purpose: isFtsUnsupportedError also matches an
        // undefined-column message, so letting that branch go first would spend the retry on the wrong hypothesis and
        // leave the named select in place.
        if (isFirst && queryResult.error && !proSelectFellBack && isPro && hasServiceKey && isUndefinedColumnError(queryResult.error)) {
          log.warn("pro select named a column jobs does not have; falling back to *", {
            error: queryResult.error.message || queryResult.error,
          });
          proSelectFellBack = true;
          queryResult = await timedWindow(budgetQuery(buildSearchQuery(countMode, curCursor, curFrom, winLimit)));
        }
        if (isFirst && queryResult.error && !ftsDisabled && isFtsUnsupportedError(queryResult.error)) {
          log.warn("search_vector FTS unavailable; falling back to substring matching");
          ftsDisabled = true;
          queryResult = await timedWindow(budgetQuery(buildSearchQuery(countMode, curCursor, curFrom, winLimit)));
        }
        if (
          isFirst &&
          queryResult.error &&
          // Only while the scan's budget is live (18 Dec): this retry re-runs the same scan for a count, and once the
          // budget is spent it would either be refused outright by the spent signal or spend the ladder's floor on a
          // count a cut page never reports. Past the budget the ladder below is the read that can still answer.
          !budgetExpired() &&
          (queryResult.error.code === "57014" ||
            String(queryResult.error.code) === "57014" ||
            (typeof queryResult.error.message === "string" && queryResult.error.message.includes("57014")))
        ) {
          log.warn("count query timed out (57014); falling back to estimated");
          queryResult = await timedWindow(budgetQuery(buildSearchQuery("estimated", curCursor, curFrom, winLimit)));
        }

        if (queryResult.error && isRangePastEndError(queryResult.error)) {
          queryResult = { ...queryResult, data: [], count: 0, error: null } as typeof queryResult;
        }

        // Same ladder on the eligibility (Pro country/location) path, which otherwise answers 503 when its first window
        // query times out: one narrower window before giving up, flagged in the payload.
        // 18 Dec: a first window cut by this route's own budget is the same situation as one cut by a statement
        // timeout - nothing accumulated, and exactly one narrower read that can still answer inside the reserve. The
        // reserve exists to pay for that read (SEARCH_LADDER_FLOOR_MS), and refusing to attempt it on a first window
        // was the 503 a reader got at 4.3s with 1.5s of the request's own budget still in the bank. The narrowed read
        // runs on its floor either way; what changes is that a budget cut now reaches it.
        // A budget cut only earns the ladder when the request can still pay for it: the floor plus the send, the same
        // reserve the budget already held back. A ceiling shorter than the reserve leaves no room for a cut page at
        // all (MIN_RESPONSE_DEADLINE_MS is 500 against a 2,200 reserve), and there the deadline race is the answer -
        // attempting the read anyway would push the response past the deadline it was trying to respect.
        // Whether the request can still pay for that read: the budget is derived as deadline minus the reserve, so a
        // budget above the 400ms clamp means the reserve was actually held back and the floor plus the send fit. A
        // clamped budget means the ceiling is shorter than the reserve - the case responseDeadline documents as having
        // no room for a cut page at all - and there the deadline race stays the answer.
        const reserveIsHeld = searchBudgetMs > SEARCH_WINDOWED_MIN_BUDGET_MS;
        if (
          queryResult.error &&
          isFirst &&
          (isStatementTimeout(queryResult.error) || (budgetExpired() && reserveIsHeld))
        ) {
          for (const days of TIMEOUT_RETRY_WINDOW_DAYS) {
            const after = new Date(Date.now() - days * 86_400_000).toISOString();
            if (budgetExpired()) {
              // Nothing has accumulated and the budget is spent: the narrowed window is the last read that can answer
              // with the reader's own rows, so it runs on its own floor rather than inheriting an exhausted budget. If
              // it comes back empty the 503 below stands unchanged - a short page with nothing on it reads as "no jobs",
              // which is the lie this is here to avoid. The floor itself lives in @/lib/api/responseDeadline, next to
              // the windowed reserve that has to cover it plus the send.
              log.warn("search window budget expired inside the timeout ladder; one narrowed attempt on its own floor", { days, overBudgetMs: Date.now() - searchDeadline, floorMs: SEARCH_LADDER_FLOOR_MS });
              // The branch we shipped on 18 Dec had no mark of its own: a 503 from a ladder that ran and found nothing
              // and a 503 from a first window that never got that far are byte-identical to a reader and to every
              // monitor - same body, same x-cm-degraded, no Server-Timing. Only two server log lines differed, and the
              // log is not ours to read. These marks and the x-cm-ladder header below are that distinction.
              debugMark(opts.debug, "ladder_attempt");
              // The floor's timer is cleared in a finally, on the success path too: a race that leaves its timer armed
              // holds this scope open for the rest of the floor after the narrowed read has already answered, on a
              // route that serves thousands of requests. Same shape as withQueryBudget above, and the same reason.
              // One controller for this read, aborted by whichever bound wins: its own floor, or the handler's deadline
              // when that answers first. Aborting is the point - the answer is already built, and a read still running
              // behind it holds the isolate and delays the response (18 Dec).
              const floorAbort = new AbortController();
              const abortFloor = () => floorAbort.abort();
              opts.abortSignal?.addEventListener("abort", abortFloor, { once: true });
              const narrowedQuery = Promise.resolve(withFloorSignal(buildSearchQuery("estimated", curCursor, curFrom, winLimit, undefined, undefined, after), floorAbort.signal));
              narrowedQuery.catch(() => undefined); // a late rejection after the floor won must not surface unhandled
              let floorTimer: ReturnType<typeof setTimeout> | undefined;
              let narrowed: { kind: "ok"; value: any } | { kind: "timeout" };
              try {
                narrowed = await Promise.race([
                  narrowedQuery.then((value: any) => ({ kind: "ok" as const, value })),
                  // The timer aborts the read as well as resolving the race, so the database stops working on it instead
                  // of being abandoned mid-statement.
                  new Promise<{ kind: "timeout" }>((resolve) => { floorTimer = setTimeout(() => { abortFloor(); resolve({ kind: "timeout" }); }, SEARCH_LADDER_FLOOR_MS); }),
                ]);
              } finally {
                if (floorTimer !== undefined) clearTimeout(floorTimer);
                opts.abortSignal?.removeEventListener("abort", abortFloor);
              }
              if (narrowed.kind === "ok" && !narrowed.value?.error && (narrowed.value.data || []).length > 0) {
                queryResult = narrowed.value;
                windowDaysApplied = days;
                // A page from a narrower time slice is a real page and it says so: partial, with the reason and the
                // window on it, so neither the reader nor the client can mistake it for the whole feed.
                budgetCutPage = true;
                debugMark(opts.debug, "ladder_served");
                break;
              }
              // Three outcomes, and the difference between them is what a monitor needs: a narrowed read that ran past
              // its floor and was abandoned, one that came back empty, and one that came back with an error. All three
              // fall to the same 503, and a page built from a failed read would be the "no jobs" lie with extra steps.
              const ladderOutcome = narrowed.kind === "timeout" ? "timeout" : (narrowed.value?.error ? "error" : "empty");
              log.warn("search window budget expired inside the timeout ladder; serving the degraded body", { ladderOutcome });
              debugMark(opts.debug, `ladder_${ladderOutcome}`);
              return NextResponse.json(
                { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
                // x-cm-ladder names the branch: absent means the ladder never ran, "timeout" means its one narrowed
                // read ran past the floor and was abandoned, "empty" means it returned nothing, "error" means it
                // failed. The body and x-cm-degraded stay as they were, so no client sees a change.
                { status: 503, headers: { "x-cm-degraded": "query-timeout", "x-cm-ladder": ladderOutcome } }
              );
            }
            log.warn("eligibility window query timed out (57014); retrying with a posted_at window", { days });
            queryResult = await timedWindow(budgetQuery(buildSearchQuery("estimated", curCursor, curFrom, winLimit, undefined, undefined, after)));
            if (!queryResult.error) { windowDaysApplied = days; break; }
            if (!isStatementTimeout(queryResult.error)) break;
          }
        }
        if (queryResult.error && deadlineHit(queryResult.error)) {
          // The handler's deadline arrived while this window was in flight. Rows already accumulated are a real page of
          // the reader's own filter: serve them and say why the page stops here. With nothing accumulated there is
          // nothing honest to serve, so the answer names the handler deadline instead of pretending the search ran.
          if (accumulatedEligible.length > 0) {
            deadlineCutPage = true;
            log.warn("search handler deadline reached with rows accumulated; serving them as a partial page", {
              rows: accumulatedEligible.length,
              windows: windowCount,
              searchBudgetMs,
              handlerDeadlineAt,
            });
            break;
          }
          log.warn("search handler deadline reached with nothing accumulated; answering the handler deadline", {
            windows: windowCount,
            searchBudgetMs,
            handlerDeadlineAt,
          });
          debugMark(opts.debug, "handler_deadline");
          return handlerDeadlineResponse(Date.now() - handlerStartedAt);
        }
        if (queryResult.error) {
          if (isFirst) {
            log.error("query error", { error: queryResult.error.message || queryResult.error });
            return NextResponse.json(
              { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
              { status: 503, headers: { "x-cm-degraded": "query-timeout" } }
            );
          }
          break;
        }

        if (isFirst && queryResult.count !== undefined) {
          estimatedCountVal = queryResult.count;
        }

        const rawBatch = queryResult.data || [];
        if (rawBatch.length === 0) {
          rawHasMore = false;
          break;
        }

        const hasMoreInBatch = rawBatch.length > scanSize;
        const candidateRows = hasMoreInBatch ? rawBatch.slice(0, scanSize) : rawBatch;
        rawHasMore = hasMoreInBatch;

        // Filter candidate rows for eligibility and for the saved skill exclusions
        let batchFiltered = 0;
        let batchDuplicates = 0;
        const beforeWindow = accumulatedEligible.length;
        for (const item of candidateRows) {
          if (needsSkillsForExclusion && excludesSkill(item)) {
            batchFiltered++;
            continue;
          }
          // The pool clause is a substring prefilter, so it also returns rows from other places whose text contains
          // the pattern. Counted as filtered, so the scan keeps reading rather than answering a short page.
          if (locationFilterActive() && !locationAdmitsRow(item, filterBar.location)) {
            batchFiltered++;
            continue;
          }
          if (isEligibilityFilterActive && !isJobEligible(item, normalizedUserCountries.codes, { filterEnabled: true })) {
            batchFiltered++;
            continue;
          }
          if (scannedIds.has(String(item.id))) { batchDuplicates += 1; continue; }
          scannedIds.add(String(item.id));
          accumulatedEligible.push(item);
        }
        totalFilteredOut += batchFiltered;

        const lastRawItem = candidateRows[candidateRows.length - 1];
        if (lastRawItem) {
          curCursor = {
            posted_at: lastRawItem.posted_at || null,
            id: lastRawItem.id,
            verified: lastRawItem.verified ?? null,
          };
          curFrom += candidateRows.length;
        }

        if (!hasMoreInBatch) {
          rawHasMore = false;
          break;
        }
        // No progress: this window returned rows and every one of them was already on the page. The anchor did not
        // advance past them, so reading again would return them again. Stopping is a HANDOVER, not an end-of-list: the
        // page is short, so the relaxation ladder below runs and fills it from the rungs. A window that filtered rows
        // out is different and keeps its turn - that is a scan reading past ineligible rows, which is what the five-
        // window cap and the wider scanSize exist for.
        if (batchDuplicates > 0 && accumulatedEligible.length === beforeWindow) {
          break;
        }
      }

      if (accumulatedEligible.length > pageSize) {
        hasNextPage = true;
        rows = accumulatedEligible.slice(0, pageSize);
        const lastEligible = rows[rows.length - 1];
        nextCursor = lastEligible ? encodeCursor(cursorTs(lastEligible.posted_at), lastEligible.id, cursorKeyOpts(lastEligible)) : null;
      } else {
        rows = accumulatedEligible;
        // Compute hasNextPage from raw fetched rows, not post-filter rows
        hasNextPage = rawHasMore;
        if (hasNextPage && curCursor) {
          nextCursor = encodeCursor(cursorTs(curCursor.posted_at), curCursor.id, cursorKeyOpts(curCursor));
        }
      }

      scanLastRawCursor = curCursor ?? null;
      if (budgetCutPage || deadlineCutPage) {
        // A cut page always has more: the scan stopped before the filter ran out, so the cursor is a real position in
        // the same order and the next request continues from it. It must never claim a total it did not compute. The two
        // cuts are the scan's budget and the handler's deadline (18 Dec), and they leave the page in the same state: a
        // short page of the reader's own rows with a cursor.
        hasNextPage = rows.length > 0;
        const cutCursor = curCursor ?? null;
        if (cutCursor) nextCursor = encodeCursor(cursorTs(cutCursor.posted_at), cutCursor.id, cursorKeyOpts(cutCursor));
        // Null here rather than relying on the flag: with FEED_NO_COUNT off the initial value is 0, and a cut page that
        // reports a total of 0 alongside real rows is the same lie as the empty 503 (17 Dec).
        approximateTotalCount = null;
      }

      if (isEligibilityFilterActive) {
        appliedEligibility = {
          countries: normalizedUserCountries.names,
          filteredOut: totalFilteredOut,
        };
      }

      // Never show an exact total when filtered; use estimated count from PostgreSQL
      if (!feedNoCount && !budgetCutPage && !deadlineCutPage) approximateTotalCount = estimatedCountVal ?? (rows.length > 0 ? (page ? Math.max(rows.length, page * pageSize) : 100000) : 0);
      // The DB count ignores the country filter, so say so instead of presenting it as the filtered total.
      totalCountScope = "unfiltered_estimate";
    } else {
      let usedCountMode: "exact" | "estimated" | null = initialCountMode;
      // SEARCH_ID_FIRST_PAGE_ENABLED: sparse filter shapes heap-fetch every candidate when 26 columns are selected.
      // Pass 1 runs the identical filtered/ordered query selecting only id (index-only); pass 2 fetches those rows
      // by id with the full column list and re-sorts into the id order. Rows, order, cursor and count are unchanged.
      const idFirstPage =
        searchIdFirstPageEnabled(getRuntimeEnv(SEARCH_ID_FIRST_PAGE_FLAG, cfEnv)) &&
        !isMultiWord && !excludedSkillKeys.length && !industryActive && !sessionRead;
      const fetchPageRows = async (mode: "exact" | "estimated" | null, postedAfter?: string | null) => {
        if (!idFirstPage) return buildSearchQuery(mode, undefined, undefined, undefined, undefined, undefined, postedAfter);
        const idResult = await withDbTiming(buildSearchQuery(mode, undefined, undefined, undefined, "id", undefined, postedAfter));
        if (idResult.error || !Array.isArray(idResult.data) || idResult.data.length === 0) return idResult;
        const ids = idResult.data.map((r: any) => r.id);
        const rowResult = await withDbTiming(buildSearchQuery(null, null, 0, ids.length).in("id", ids));
        if (rowResult.error) return rowResult;
        return { ...rowResult, data: orderSurvivors(ids, (rowResult.data || []) as any[]), count: idResult.count };
      };
      // Owner/parent, 10 Dec (#1528), narrowed 16 Dec: the retry chain below (FTS fallback, estimated count, verified-
      // first) re-issues the same full scan, and each attempt waits out PostgREST's statement timeout. The windowed
      // branch above already carries a budget; these three did not, so one cause answered a 503 there and an unbounded
      // wait here. One deadline now covers the first attempt and every retry, and expiry answers the same degraded body
      // the windowed branch ships - the page the client renders with its Retry card - with x-cm-degraded naming why.
      // Derived from the request deadline like the windowed branch's budget (18 Dec): configured 8,000 sits above the
      // 6,500 deadline, so this path's own timer could never fire before the wrapper answered for it.
      const queryBudgetMs = resolveWindowedBudgetMs(
        Math.max(1000, parseInt(getRuntimeEnv("SEARCH_QUERY_BUDGET_MS", cfEnv) || "8000", 10) || 8000),
        opts.deadlineAt,
      );
      const queryDeadline = Date.now() + queryBudgetMs;
      const withQueryBudget = async (p: any): Promise<{ kind: "ok"; value: any } | { kind: "timeout" }> => {
        const left = queryDeadline - Date.now();
        if (left <= 0) return { kind: "timeout" };
        // buildSearchQuery returns a PostgrestBuilder: a thenable with only .then, so assimilate it first.
        const query = Promise.resolve(p);
        query.catch(() => undefined); // a late rejection after the deadline won must not surface unhandled
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            query.then((value: any) => ({ kind: "ok" as const, value })),
            new Promise<{ kind: "timeout" }>((resolve) => { timer = setTimeout(() => resolve({ kind: "timeout" }), left); }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      };
      const degradedTimeoutPage = () => {
        log.warn("search query exceeded its budget", { budgetMs: queryBudgetMs });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503, headers: { "x-cm-degraded": "query-timeout" } }
        );
      };
      const firstPage = await withQueryBudget(fetchPageRows(initialCountMode));
      if (firstPage.kind === "timeout") return degradedTimeoutPage();
      let queryResult = firstPage.value;
      // Same rule as the windowed branch above, and ahead of the FTS retry for the same reason: a column this select
      // names that `jobs` does not have is not an FTS problem, and spending the retry on FTS would leave the named
      // select in place and the reader with an error.
      if (queryResult.error && !proSelectFellBack && isPro && hasServiceKey && isUndefinedColumnError(queryResult.error)) {
        log.warn("pro select named a column jobs does not have; falling back to *", {
          error: queryResult.error.message || queryResult.error,
        });
        proSelectFellBack = true;
        const starRetry = await withQueryBudget(fetchPageRows(initialCountMode));
        if (starRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = starRetry.value;
      }
      if (queryResult.error && !ftsDisabled && isFtsUnsupportedError(queryResult.error)) {
        log.warn("search_vector FTS unavailable; falling back to substring matching");
        ftsDisabled = true;
        const ftsRetry = await withQueryBudget(fetchPageRows(initialCountMode));
        if (ftsRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = ftsRetry.value;
      }

      if (
        queryResult.error &&
        initialCountMode === "exact" &&
        (
          queryResult.error.code === "57014" ||
          String(queryResult.error.code) === "57014" ||
          (typeof queryResult.error.message === "string" && (
            queryResult.error.message.includes("57014") ||
            queryResult.error.message.toLowerCase().includes("timeout")
          ))
        )
      ) {
        log.warn("exact count query timed out (57014); falling back to estimated count");
        usedCountMode = "estimated";
        const estimatedRetry = await withQueryBudget(fetchPageRows("estimated"));
        if (estimatedRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = estimatedRetry.value;
      }

      // Statement timeout on the verified-first path (measured ~15s on broad guest filters): retry ONCE. The retry
      // carries the SAME order as the attempt that timed out. It used to re-issue in plain date order and lift
      // verified rows to the front of that window in app code, which reads a different population: a verified job
      // older than the newest page led the page on a load that did not time out and was absent from one that did,
      // so the same URL answered two different first pages depending on the database's mood - and every page after
      // it walked an order that changed shape underneath the cursor. Timeout-only; a normal search never gets here.
      if (queryResult.error && !isMultiWord && sortByParam === "match" && !excludedSkillKeys.length && !industryActive && isStatementTimeout(queryResult.error)) {
        log.warn("verified-first query timed out (57014); retrying once in the same order, inside the same budget");
        const sameOrderRetry = await withQueryBudget(fetchPageRows("estimated"));
        if (sameOrderRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = sameOrderRetry.value;
        usedCountMode = "estimated";
      }

      // Statement-timeout ladder (reported 10 Dec: country IN + category Logistics + sortBy=match answered 503 on
      // the live site). A filtered page that ranks a large candidate set can exceed the 15s statement timeout even after
      // the count fallbacks above (measured 12.7s cold and 29.5s on a repeat, because the scattered heap pages do not stay
      // in shared buffers). Each rung runs ONLY after a 57014 and narrows posted_at, so the worst case is a page of recent
      // jobs flagged as windowed instead of an error screen. A normal search never reaches this code.
      if (queryResult.error && isStatementTimeout(queryResult.error)) {
        for (const days of TIMEOUT_RETRY_WINDOW_DAYS) {
          const after = new Date(Date.now() - days * 86_400_000).toISOString();
          log.warn("page query timed out (57014); retrying with a posted_at window", { days });
          queryResult = await fetchPageRows("estimated", after);
          usedCountMode = "estimated";
          if (!queryResult.error) { windowDaysApplied = days; break; }
          if (!isStatementTimeout(queryResult.error)) break;
        }
      }

      // Offset past the end of the result set: PostgREST answers 416 / PGRST103. That is an empty page, not a failure.
      if (queryResult.error && isRangePastEndError(queryResult.error)) {
        queryResult = { ...queryResult, data: [], count: 0, error: null } as typeof queryResult;
      }
      // One bounded retry for a transient upstream failure on the first page. Everything with a better answer
      // than a retry is handled above (the 57014 ladder, the FTS fallback, 416 as an empty page); this is the
      // gateway/socket blip that otherwise turns a single bad answer into "Couldn't load jobs". Page 1 only:
      // a continuation has its own recovery on the client, and a retry must not change a cursor's shape.
      if (queryResult.error && page === 1 && !cursorParam && isTransientUpstreamError(queryResult.error)) {
        log.warn("page query failed with a transient upstream error; one retry before the degraded answer", {
          error: (queryResult.error as { message?: string })?.message || String(queryResult.error),
        });
        queryResult = await fetchPageRows(
          "estimated",
          windowDaysApplied ? new Date(Date.now() - windowDaysApplied * 86_400_000).toISOString() : undefined
        );
        usedCountMode = "estimated";
      }

      const { data, count, error } = queryResult;

      if (error) {
        log.error("query error", { error: error.message || error });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503 }
        );
      }

      rows = data || [];
      // Saved skill exclusions: drop the rows that list an excluded skill and keep the rest in place. The read asked
      // for EXCLUSION_OVERFETCH_ROWS extra rows, so a page is still full when a few rows drop out.
      if (needsSkillsForExclusion) rows = rows.filter((r: any) => !excludesSkill(r));
      // The database count still includes the excluded rows, so it is not the filtered total: say so, as the
      // eligibility path does.
      if (needsSkillsForExclusion) totalCountScope = "unfiltered_estimate";

      // Smarter search (flag-free, additive): a SHORT first page for a text query is topped up with related titles (stage B,
      // title-only, 2.5s budget), then with the latest title-token matches (stage C) if still empty. Exact rows stay first,
      // rows are deduped by id, and any failure or timeout just leaves the exact result as is (never an error screen).
      // No payload field is added. Page 1 only, no cursor, no excluded-skills RPC.
      if (cleanQuery && page === 1 && !cursorParam && !excludedSkillKeys.length && !industryActive && rows.length < pageSize) {
        const have = new Set(rows.map((r: any) => String(r.id)));
        const topUp = async (clause: string | null, budgetMs: number) => {
          if (!clause) return;
          // The timer aborts the request itself (not just the wait), so a slow related query stops costing the DB.
          const controller = new AbortController();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            let q: any = buildSearchQuery(null, undefined, 0, pageSize, undefined, clause);
            if (typeof q?.abortSignal === "function") q = q.abortSignal(controller.signal);
            const res: any = await Promise.race([
              q,
              new Promise((resolve) => { timer = setTimeout(() => { controller.abort(); resolve({ data: null, error: { message: "related budget" } }); }, budgetMs); }),
            ]);
            if (res?.error || !Array.isArray(res?.data)) return;
            for (const r of res.data) {
              if (rows.length >= pageSize) break;
              if (!have.has(String(r.id))) { have.add(String(r.id)); rows.push(r); }
            }
          } catch { /* keep the exact rows */ } finally { if (timer) clearTimeout(timer); }
        };
        const before = rows.length;
        await topUp(titleOrClause(relatedTitlePatterns(cleanQuery)), 2500);
        if (rows.length === 0) await topUp(titleOrClause(titleTokenPatterns(cleanQuery)), 2500);
        if (rows.length > before) {
          relatedAppended = true;
        }
      }

      if (isMultiWord && cleanQuery) {
        const lowerQuery = cleanQuery.toLowerCase();
        const parts = lowerQuery.split(" ").filter(Boolean);

        const computeRelevance = (row: any): number => {
          let score = 0;
          const lowerTitle = (row.title || "").toLowerCase();
          const lowerCompany = (row.company || "").toLowerCase();
          const lowerCategory = (row.category || "").toLowerCase();
          const lowerDesc = (row.description || "").toLowerCase();

          if (lowerTitle.includes(lowerQuery)) score += 100;
          else if (lowerCompany.includes(lowerQuery)) score += 80;

          let titleTokens = 0;
          let descTokens = 0;
          for (const p of parts) {
            if (lowerTitle.includes(p)) titleTokens++;
            if (lowerDesc.includes(p)) descTokens++;
          }
          score += titleTokens * 25;
          score += descTokens * 5;

          if (lowerCategory.includes(lowerQuery)) score += 15;
          return score;
        };

        rows.sort((a: any, b: any) => {
          const relA = computeRelevance(a);
          const relB = computeRelevance(b);
          if (relB !== relA) return relB - relA;
          const timeA = new Date(a.posted_at || a.created_at || 0).getTime();
          const timeB = new Date(b.posted_at || b.created_at || 0).getTime();
          return timeB - timeA;
        });

        // Filter eligibility on the whole candidate set BEFORE paging, so a page is never short
        // just because its slice happened to contain ineligible rows.
        if (isEligibilityFilterActive) {
          const eligibilityResult = applyEligibilityFilter(rows, normalizedUserCountries.codes, { filterEnabled: true });
          rows = eligibilityResult.eligibleJobs;
          appliedEligibility = {
            countries: normalizedUserCountries.names,
            filteredOut: eligibilityResult.filteredOut,
          };
          totalCountScope = "unfiltered_estimate";
        }

        rows = rows.slice(from, to + 1);
      }

      if (!isMultiWord) {
        if (rows.length > pageSize) {
          hasNextPage = true;
          rows = rows.slice(0, pageSize);
          const lastItem = rows[rows.length - 1] as any;
          if (lastItem) {
            nextCursor = encodeCursor(cursorTs(lastItem.posted_at), lastItem.id, cursorKeyOpts(lastItem));
          }
        } else if (page > 1 && !cursorParam) {
          // An estimated count can over-state the total and show a phantom next page: with SEARCH_ESTIMATED_COUNT_ENABLED ON trust the count here only when exact (flag OFF keeps the old behavior).
          // The extra fetched row above already says whether another page exists.
          hasNextPage = (!(estimatedCountFlagOn && usedCountMode === "estimated") && count ? from + rows.length < count : false);
        }
      }

      if (verifiedOrderDropped) {
        // Stable sort: verified first, date order kept inside each group. The cursor above already came from the date-last row.
        rows = [...rows].sort((x: any, y: any) => Number(Boolean(y.verified)) - Number(Boolean(x.verified)));
      }

      if (!feedNoCount) approximateTotalCount = count ?? (rows.length > 0 ? (page ? Math.max(rows.length, page * pageSize) : 100000) : 0);
      // A topped-up short page: the total is what we show, never the exact-match estimate.
      if (relatedAppended && !feedNoCount) approximateTotalCount = rows.length;
    }

    // The location authority, for every branch above: the SQL clause is a substring prefilter, so an "sf" filter also
    // returns "Mansfield" unless the rows are decided here. It sits BEFORE the ladder, deliberately: the ladder is an
    // addition after the page, and a rung that gives way on place is a decision the ladder made - re-deciding place
    // after it would drop the rows it just widened to. A page the ladder fills is left to the ladder.
    if (locationFilterActive()) {
      rows = filterRowsByLocation(rows, filterBar.location);
      // The count came from the clause, not the predicate, so it includes the rows this just dropped. Claiming it as
      // the matched total would put "2 jobs" over a page of one; the country filter gets the same treatment.
      totalCountScope = "unfiltered_estimate";
    }

    // pageSize travels with the entry: the cache refuses to store a short page (owner, 13 Dec: "list rukna nhi chyiye").
    if (!rowsCache.hit) await rowsCache.store({ rows, hasNextPage, nextCursor, approximateTotalCount: approximateTotalCount ?? 0, totalCountScope, pageSize });

    // ---- Relaxation ladder (owner, 13 Dec) ---------------------------------------------------------------
    // An addition AFTER the page, never a change to how the page is built: the strict query above ran exactly as it
    // always did, and only a page that came up short is filled from the rungs. Order and labels come from
    // src/lib/jobs/relaxationLadder.ts, the same module /api/jobs/recommended reads, so the two routes cannot drift.
    let ladderAdded = 0;
    let tierProvenance: Map<string, { tier: number; relaxations: Relaxation[] }> | null = null;
    // Reader-requested widening past the floor: those rows carry the same provenance a rung's rows carry, so the card
    // says "Salary" instead of presenting a below-floor job as a strict match.
    if (belowFloor) {
      const floorUsdYearly = salaryMinToUsdYearly(parseInt(salaryMinParam, 10), (searchParams.get("salaryMinCurrency") || searchParams.get("salaryCurrency")));
      const marked = new Map<string, { tier: number; relaxations: Relaxation[] }>();
      for (const r of rows as any[]) {
        if (salaryBelowFloor(r, floorUsdYearly)) marked.set(String(r.id), { tier: 0, relaxations: [SALARY_FLOOR_RELAXATION] });
      }
      if (marked.size > 0) tierProvenance = marked;
    }
    const ladderOn = ladderEnabled({ TIER_CONTINUATION_ENABLED: getRuntimeEnv("TIER_CONTINUATION_ENABLED", cfEnv) });
    // The rungs this request can step down, planned once, outside the guard below. The ladder and the tail are the
    // same list in two states, so both read one plan: the ladder steps it, and the tail is the state past all of it.
    // Planning it inside the ladder block is what left the tail with no rungs to name on a read where the block does
    // not run - an eligibility read, an industry or excluded-skill read - and a tail row with no relaxation to name
    // prints no "Broader match" chip and is numbered tier 0, so it is scored. Owner, 13 Dec: a row that appears only
    // because a filter loosened shows no number, and every relaxation is visible.
    // Neither the work model nor the category is a rung (owner, 13 Dec): the reader asked for them, and no rung may
    // open them. They are absent from this input rather than passed and ignored, so a filter that cannot widen is
    // visible at the call site. The tail names them separately, because the tail does clear them.
    const plannedRungs: LadderRung[] = planRungs({
      job_type: Boolean(jobTypeParam && jobTypeParam.trim().toLowerCase() !== "all"),
      seniority: Boolean((levelParam && levelParam.trim().toLowerCase() !== "all")
        || (experienceParam && !["all", "all experience"].includes(experienceParam.trim().toLowerCase()))),
      place: Boolean(locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all"),
      // Owner, 15 Dec: the category is the reader's own statement of what they want, and it is the second-to-last rung,
      // so it opens only after every softer filter has and only just before the country. It was planned by the
      // recommended route and not by this one, which meant the one thing he asked for on this route - keep showing his
      // category until it is genuinely exhausted, then loosen the other filters one at a time - could not happen here
      // at all: a category search that ran out widened job type and country and never left the category.
      category: Boolean(categoryResolution.kind === "resolved" || (category && category.trim().toLowerCase() !== "all")),
      other_countries: Boolean(countryCodeParam && countryCodeParam.trim() && countryCodeParam.trim().toLowerCase() !== "all"),
    });
    // The work-model chip filters in the query, and the tail is the one state that clears it, so the tail must be able
    // to name it: an on-site row under a "Remote" chip that says nothing is the same silent widening in a different
    // coat. It is not a rung, so it does not appear in `plannedRungs`.
    const workModelActive = Boolean((workModelParam && workModelParam.trim().toLowerCase() !== "all") || remoteOnly);
    const servedIds = new Set<string>((rows as any[]).map((r: any) => String(r.id)));
    // 0 is the strict query. A cursor written before the ladder existed carries no rung and decodes as 0, so an old
    // cursor continues the strict page instead of erroring or restarting the list.
    const startRung = cursor?.rung ?? 0;
    // A rung batch is never served from the strict pool's page window (the rule /api/jobs/recommended already follows).
    // The strict page that ended in a rung row left the pool EXHAUSTED below its own anchor - that is why the ladder ran
    // at all - so a row the strict read returns below a RUNG anchor is a row this walk already served. Measured on the
    // one-rung change before this line: page two came back [strict-1, category-1] with strict-1 already on page one, and
    // it would have come back again on every rung page after it. Dropping them here is what stops one rung per batch
    // from turning into repeats; nothing is lost, because a short strict page means there is no unserved strict row left.
    if (startRung > 0 && !rowsCache.hit && sessionServed === null) rows = [];
    // A page-number request carries no anchor, so the rung read below would start at the relaxed set's own top on every
    // page: page N then re-serves the window page N-1 already gave, and that window can hold strict rows the first pages
    // already served - the same shape as row 271's seven repeats. Measured live on de09ba22df8a, country IN + category
    // writing: pages 8, 9 and 10 identical id for id, while the relaxed set still had rows left. The cursor path's
    // anchor is the row its walk stopped on; here it is the strict set's last row, and the rung read starts below it,
    // offset by the rows the pages before this one already served. A cursor request needs none of this.
    let pageNumberAnchor: { posted_at: string | null; id: string } | null = null;
    let rungFrom = 0;
    let pageNumberRefused = false;
    if (ladderOn && sessionServed === null && !rowsCache.hit && !isEligibilityFilterActive && excludedSkillKeys.length === 0
      && !isMultiWord && !cursor && from > 0 && !locationFilterActive() && !deadlineCutPage && !budgetCutPage) {
      if (rows.length > 0) {
        // The strict set ended inside this page, so its last row is the anchor and nothing has to be skipped.
        const lastServed: any = rows[rows.length - 1];
        pageNumberAnchor = { posted_at: cursorTs(lastServed.posted_at) ?? null, id: String(lastServed.id) };
      } else {
        // The page came back empty, so the strict set ended on an earlier page and this request has to find it: the
        // set's size says how far into the relaxed rows the page starts, its last row is where the rung read starts.
        // Both reads run under the rungs' budget. A read that cannot answer leaves the page at its honest end, because
        // repeating the window the page before it served is the one answer that is certainly wrong.
        const countOutcome = await boundedLadderQuery(buildSearchQuery("exact", null, 0, 1), "strictCount");
        const counted = countOutcome.ok ? (countOutcome.value as any)?.count : null;
        const strictTotal = typeof counted === "number" ? counted : null;
        if (strictTotal === null) pageNumberRefused = true;
        else if (strictTotal === 0) {
          // No strict rows at all: the page is a position in the relaxed set, read from its own top.
          rungFrom = from;
        } else {
          const anchorOutcome = await boundedLadderQuery(buildSearchQuery(null, null, strictTotal - 1, 1), "strictAnchor");
          const anchorRow: any = anchorOutcome.ok ? ((anchorOutcome.value as any)?.data || [])[0] : null;
          if (!anchorRow) pageNumberRefused = true;
          else {
            pageNumberAnchor = { posted_at: cursorTs(anchorRow.posted_at) ?? null, id: String(anchorRow.id) };
            rungFrom = Math.max(0, from - strictTotal);
          }
        }
      }
    }
    // A page-number page that never located its position does not run the ladder (21 Dec). The block above computes
    // the position and requires both cuts clear, so a budget-cut page keeps pageNumberAnchor null and rungFrom 0 - and
    // the ladder would then read the relaxed set from its own top and serve page 1's rows as this page's, which is
    // exactly what page 2500 did. With no position there is no honest page to build, so the walk ends here the same way
    // a failed count ends it.
    // Only the budget cut, because that is the skip this rule is about: the position block requires both cuts clear and
    // the ladder only the deadline one, so a budget-cut page is the one that reaches the ladder without a position. A
    // deep page skipped for another reason - a location filter, for instance - is served by the narrowed window on
    // purpose (ladderFloorServe pins that), and refusing it here would take away a page that works.
    // Any page-number page that reached the ladder without a position, not only a budget-cut one: the position block also
    // stands down when a location filter is active, and that third way in was the hole. Measured live on 01fe49c878e4,
    // 22 Dec: `location=Kohima` returned the SAME 25 rows for pages 1, 2, 3, 2500 and 2501 - every page of a small city's
    // search repeated the first, which is an endless feed of one screen. With no position there is no honest page to
    // build, so the walk ends the way a failed count ends it.
    if (rows.length === 0 && from > 0 && !cursor && pageNumberAnchor === null && rungFrom === 0) pageNumberRefused = true;
    if (ladderOn && sessionServed === null && !rowsCache.hit && !isEligibilityFilterActive && excludedSkillKeys.length === 0
      && !pageNumberRefused
      // A page the handler's deadline cut is not a short page: the scan ran out of TIME, not out of rows, so there is
      // nothing to widen and no time to widen it. Stepping a rung here is what lost the rows on the first honest run of
      // this path - the cut page was built, then one unbounded rung query hung and the outer race answered 503 with
      // nothing (18 Dec). The budget cut keeps its ladder: it still has the floor and the send left to spend.
      && !deadlineCutPage && !industryActive && rows.length < pageSize) {
      const rungs = plannedRungs;
      if (rungs.length > 0) {
        const baseProvenance = new Map<string, { tier: number; relaxations: Relaxation[] }>(
          rows.map((r: any) => [String(r.id), { tier: 0, relaxations: [] as Relaxation[] }]),
        );
        for (const [id, provenance] of tierProvenance ?? []) baseProvenance.set(id, provenance);
        tierProvenance = baseProvenance;
        // The tail's own accounting: what this page already served, not what the strict scan returned.
        const have = servedIds;
        // One entry per rung, and no entry for a filter that is not one: keying this map by LadderRung is what makes
        // "a rung that clears a filter the reader can see and that is not a rung" impossible to write by accident.
        // The category is a rung again (settled 14 Dec, wired 15 Dec): it is planned second to last, after place, and it
        // can never clear before place because the order comes from LADDER_RUNGS. This route now passes the category flag,
        // so the entry below is live: a category search that has exhausted its own rows widens the category before it
        // widens the country, and every row it adds says which filter gave way.
        const cleared: Record<LadderRung, Partial<FilterBar>> = {
          job_type: { jobType: "" }, seniority: { level: "", experience: "" }, place: { location: "" },
          category: { category: "" },
          other_countries: { countryCode: "", location: "" },
        };
        const firstRungIndex = Math.max(0, startRung - 1);
        // A page-number request locates its position from the strict set's last row and an offset into the FIRST rung
        // below it. A second rung's position cannot be located that way - its offset would be relative to its own top,
        // and the pages before this one may have consumed a different number of rows from every rung in between - so
        // this walk serves one rung and, if the page is still short, ends and says so instead of restarting a rung at
        // its top and repeating rows an earlier page already served.
        const pageNumberWalk = pageNumberAnchor !== null || rungFrom > 0;
        const ladderDeadline = Date.now() + LADDER_BUDGET_MS;
        let rungsWalked = 0;
        for (let i = firstRungIndex; i < rungs.length && rows.length < pageSize; i++) {
          if (Date.now() > ladderDeadline) break;
          if (rungsWalked >= MAX_RUNGS_PER_PAGE) {
            // Stopped at the cap with the page still short. The cursor below carries the walk on, and the rows already
            // added carry the relaxed labelling, so the page never passes as a plain full-looking list.
            log.warn("search rung walk capped", { rungsWalked, rows: rows.length, pageSize });
            break;
          }
          rungsWalked++;
          const rung = rungs[i];
          // The rung the cursor came from continues from that anchor; a rung reached mid-page starts at its own top.
          // A page-number request's anchor is the strict set's last row, found above.
          const rungAnchor = i === firstRungIndex ? (cursor ?? pageNumberAnchor) : null;
          filterBar = { ...strictFilterBar, ...cleared[rung] };
          try {
            const need = pageSize - rows.length;
            const rungQuery: any = buildSearchQuery(null, rungAnchor, rungFrom, need + 1, undefined, undefined, undefined, rungAnchor ? rungFrom : 0);
            // The offset belongs to the first rung read: the rows it skips are the ones the pages before this one
            // served, and every rung after this one starts at its own top.
            rungFrom = 0;
            // The scan's budget, not a new one: a rung that cannot answer in the time left is dropped and the page keeps
            // what the strict scan found (18 Dec).
            const rungOutcome = await boundedLadderQuery(rungQuery, `rung${i + 1}`);
            if (!rungOutcome.ok) {
              ladderBudgetDropped = true;
              log.warn("search rung dropped: the scan budget is spent", { rung });
              break;
            }
            const rungResult: any = rungOutcome.value;
            if (rungResult?.error || !Array.isArray(rungResult?.data)) continue;
            const fresh = (rungResult.data as any[]).filter((r) => !have.has(String(r.id)));
            // T7: the country rung holds worldwide/open remote only - never a restricted region or an on-site row.
            const usable = rung === "other_countries"
              ? fresh.filter((r) => r.remote === true && (r.remote_scope === "worldwide" || r.remote_eligibility === "worldwide"))
              : fresh;
            // Dry below this anchor: nothing was served, so stepping on does not mix two rungs on the page.
            if (usable.length === 0) {
              if (pageNumberWalk && i < rungs.length - 1) {
                // A rung below this one is still planned, and a page number cannot say where inside it this page
                // starts; end the page rather than restart that rung at its top and repeat rows an earlier page
                // already served.
                pageNumberRefused = true;
                break;
              }
              continue;
            }
            for (const r of usable.slice(0, need)) {
              have.add(String(r.id));
              rows.push(r);
              tierProvenance.set(String(r.id), { tier: i + 1, relaxations: [RUNG_RELAXATION[rung]] });
              ladderAdded++;
            }
            // On to the next rung: one that answered short is narrow, not stingy, and the next one is broader. The
            // loop's own conditions end the walk when the page is full, the rungs run out, or the cap is reached.
            // A page-number walk stops here: the rung it just read is the only one it can locate a position in.
            if (pageNumberWalk && rows.length < pageSize && i < rungs.length - 1) {
              pageNumberRefused = true;
              break;
            }
            continue;
          } finally {
            filterBar = strictFilterBar;
          }
        }
        if (ladderAdded > 0) {
          // The next page continues from the last row served, in that row's rung.
          const lastRow: any = rows[rows.length - 1];
          if (lastRow) {
            const lastTier = tierProvenance.get(String(lastRow.id))?.tier ?? 0;
            nextCursor = encodeCursor(cursorTs(lastRow.posted_at), lastRow.id, { ...(cursorKeyOpts(lastRow) ?? {}), rung: lastTier });
            // A page that stopped on a rung can come back SHORT, because that rung had only a few rows left. That is the
            // shape of one rung per batch, not the end of the list, so the promise is made whenever a rung served a row:
            // the cursor always carries somewhere to ask from - this rung below its anchor, then the next rung, then the
            // tail. The client treats this flag and the cursor as the authority and never the page's length
            // (service.ts:949 only falls back to `rows.length >= pageSize` when the field is absent; page.tsx:2278 proves
            // the end from `!nextCursor && !hasNextPage`). A short page read as "no more jobs" would be worse than the
            // mixing this replaces, and it is the same failure as the 106-card stop.
            hasNextPage = rows.length >= pageSize || ladderAdded > 0;
          }
        }
      }
    }

    // ---- The tail: the list does not end (owner, 13 Dec: "list khatma n hone wale") ----------------------
    // /api/jobs/recommended continues past its composed ladder into rows that are not matches for the reader's
    // filters, served with no score and no claim of a match. This is the same state for search: once the strict page
    // and every softer rung are exhausted, the page continues newest-first past the oldest row served, with every
    // soft filter cleared. Two things are NOT cleared, because they are not preferences: the reader's country (an
    // ineligible row cannot appear at all) and the salary floor (a stated floor is not something the feed overrules).
    // Removed with the tail, the page simply ends where it used to - which is what the test pins.
    // The keyset sort only. Under the match sort the page order is a score order and a posted_at anchor does not
    // describe it, so a "continue past the oldest row" query would re-serve rows this walk already saw - measured:
    // 40 rows served over a 36-row corpus. The match sort is served by /api/jobs/recommended anyway (#2011).
    // An eligibility-filtered read gets the tail too, and its query carries the eligibility predicate
    // (eligibilityOrFilter, the clause /api/jobs/recommended's pool query uses) so the DATABASE drops the rows this
    // reader cannot take. That is the decision on the bounded scan, and it is deliberate rather than a raised bound:
    // the scan stays at 5 windows x 100 rows, because widening it is what made a degraded page slow (the p50 that
    // #2213 reverted), and the tail costs one extra page-sized query whose predicate is indexable. A tail that
    // filtered eligibility only in memory would fetch a page of rejects and leave the page short again, which is the
    // state the reader must never see. The in-memory check below stays as the authority it always was.
    // A page a rung served from is never topped up from the tail: that would put a second, broader batch on the same
    // page, and it would overwrite the cursor with the tail's tier, so the rungs still ahead would be skipped entirely.
    // The tail fills a page only when no rung served a row on it - the state where the ladder has nothing left to say.
    if (ladderOn && sortByParam === "newest" && sessionServed === null && !rowsCache.hit && rows.length < pageSize && ladderAdded === 0
      // A page-number request whose position could not be located is finished: the tail would read from the top of the
      // feed with no anchor, which is the repeat this whole path exists to stop.
      && !pageNumberRefused) {
      const anchorRow: any = rows.length > 0 ? rows[rows.length - 1] : null;
      const tailNeed = pageSize - rows.length;
      // The date window is NOT cleared here (main, 20 Dec 2026). It stopped being a rung for the same reason: a row
      // outside the reader's window is the one mismatch a card cannot reveal, so a page that fills from older rows
      // looks like an answer to "last 24 hours" and is not one. The tail still clears every filter a card CAN reveal -
      // the job type, the level, the place, the category - so the list still never ends inside the window the reader
      // asked for; it ends at the window's own edge, which is the one boundary the reader chose and can see.
      const tailFilters: FilterBar = {
        ...strictFilterBar, workModel: "", remoteOnly: false, jobType: "", level: "", experience: "",
        location: "", category: "",
      };
      // What the tail row stands on: every rung this request planned, plus each filter the tail clears that is not a
      // rung - the category and the work model. All of them are filters the reader set and the tail gave way on, so a
      // tail row must name every one: the list of reasons is the whole difference between a broader match and a row
      // that looks like a match with no number on it. The rungs are read from the plan, not from the ladder's own
      // bookkeeping, because the ladder does not run on an eligibility, industry or excluded-skill read - and those
      // are exactly the reads whose tail would otherwise arrive with an empty list and a score.
      const tailRelaxations: Relaxation[] = Array.from(new Set<Relaxation>([
        ...plannedRungs.map((r) => RUNG_RELAXATION[r]),
        ...(category && category !== "all" ? (["category"] as Relaxation[]) : []),
        ...(workModelActive ? (["work_model"] as Relaxation[]) : []),
      ]));
      const tailTier = tailRelaxations.length > 0 ? plannedRungs.length + 1 : 0;
      const previousFilterBar = filterBar;
      filterBar = tailFilters;
      try {
        // Where the tail continues from: the last row served, else the request's cursor, else the boundary the
        // strict scan stopped at. That last one matters on a page that came up empty - an eligibility read that
        // scanned its bound and found nothing has already advanced past everything it read, so starting the tail at
        // the top of the feed would only re-read the rows the scan rejected.
        const scanBoundary = !anchorRow && !cursor && nextCursor ? decodeCursor(nextCursor) : null;
        const tailAnchor = anchorRow
          ? { posted_at: cursorTs(anchorRow.posted_at) ?? null, id: anchorRow.id }
          : cursor
            ? { posted_at: cursor.posted_at ?? null, id: cursor.id }
            : scanBoundary
              ? { posted_at: scanBoundary.posted_at ?? null, id: scanBoundary.id }
              : null;
        // The tail honours the page's own offset for the same reason the rungs do: with no anchor and a deep page, a
        // read from 0 serves the top of the corpus as if it were that page - which is how page 1000 came back with two
        // rows after the rungs had correctly found nothing. A cursor anchor already carries where to continue from.
        const tailFrom = tailAnchor ? 0 : from;
        let tailQuery: any = buildSearchQuery(null, tailAnchor, tailFrom, tailNeed + 1);
        // Eligibility in the query as well as in memory. The strict page can filter in memory because its scan is
        // bounded; the tail's job is to fetch past what the filters match, so without the clause a reader whose
        // eligible rows sit far below the scan window gets a tail of rows that are all ineligible and an empty page
        // again. The clause is the one /api/jobs/recommended's pool query already uses (route.ts:595). The in-memory
        // check below stays as the authority it always was - eligibility.ts decides, this clause only narrows.
        if (isEligibilityFilterActive) {
          tailQuery = tailQuery.or(eligibilityOrFilter(normalizedUserCountries.codes, normalizedUserCountries.names));
        }
        const tailOutcome = await boundedLadderQuery(tailQuery, "tail");
        if (!tailOutcome.ok) ladderBudgetDropped = true;
        const tailResult: any = tailOutcome.ok ? tailOutcome.value : { error: { message: "scan budget spent" } };
        if (tailResult?.error || !Array.isArray(tailResult?.data)) {
          log.warn("search tail query failed; the page ends where the rungs ended", { error: tailResult?.error?.message });
        } else {
          const freshTail = (tailResult.data as any[]).filter((r) => !servedIds.has(String(r.id)));
          // Eligibility holds here exactly as it holds on the strict page: same predicate, same country list.
          const usable = isEligibilityFilterActive
            ? freshTail.filter((r) => isJobEligible(r, normalizedUserCountries.codes, { filterEnabled: true }))
            : freshTail;
          const take = usable.slice(0, tailNeed);
          if (take.length > 0) {
            const baseProvenance = tierProvenance ?? new Map<string, { tier: number; relaxations: Relaxation[] }>(
              (rows as any[]).map((r: any) => [String(r.id), { tier: 0, relaxations: [] as Relaxation[] }]),
            );
            for (const r of take) {
              rows.push(r);
              servedIds.add(String(r.id));
              // The terminal state says so: every rung, so the card can say why it is here and print no number.
              baseProvenance.set(String(r.id), { tier: tailTier, relaxations: tailRelaxations });
            }
            tierProvenance = baseProvenance;
            const lastTail: any = rows[rows.length - 1];
            nextCursor = encodeCursor(cursorTs(lastTail.posted_at), lastTail.id, { ...(cursorKeyOpts(lastTail) ?? {}), rung: tailTier });
            hasNextPage = rows.length >= pageSize;
          }
        }
      } catch (err) {
        log.warn("search tail threw; the page ends where the rungs ended", { error: err instanceof Error ? err.message : String(err) });
      } finally {
        filterBar = previousFilterBar;
      }
    }

    // Diversify the ORDER, not the page (companyOrder.ts). A company posting nineteen jobs used to fill nineteen of
    // the fifty rows here, and the per-page cap that "fixed" it moved its fourth row to the end of the page: the page
    // stopped being a slice of one ordered set, and once the page was a keyset slice a moved row could fall past the
    // cursor and never be served at all. The rank is computed over the membership pool this route already reads for
    // the session, so it costs one in-memory sort and no extra scan; page 1 then fetches its ids by primary key.
    // Session page 1: freeze the membership (page 1's rows as served, then the rest of the same query).
    let sessionOpened: OpenedSearchSession | null = null;
    if (sessionKey && binding && sessionServed === null && page === 1 && !cursorParam && hasNextPage && rows.length === pageSize) {
      try {
        const memberCols = `id, company_id, verified, posted_at, location, remote, remote_scope, remote_eligibility, country_code${hasServiceKey ? ", country" : ""}${needsSkillsForExclusion ? ", skills" : ""}`;
        const { data: mData, error: mErr } = await withDbTiming(buildSearchQuery(null, null, 0, MAX_MEMBERS + 1, memberCols));
        if (!mErr && Array.isArray(mData)) {
          const raw = ((mData as any[]).slice(0, MAX_MEMBERS))
            .filter((r) => !needsSkillsForExclusion || !excludesSkill(r));
          const eligible = isEligibilityFilterActive ? raw.filter((r) => isJobEligible(r, normalizedUserCountries.codes, { filterEnabled: true })) : raw;
          const ranked = rankByCompany(eligible as any[]);
          const page1Ids = ranked.slice(0, pageSize).map((r: any) => String(r.id));
          const { data: p1Data, error: p1Err } = await withDbTiming(buildSearchQuery(null, null, 0, pageSize).in("id", page1Ids));
          if (!p1Err && Array.isArray(p1Data)) {
            const byId = new Map((p1Data as any[]).map((r: any) => [String(r.id), r]));
            const served = page1Ids.map((id) => byId.get(id)).filter(Boolean) as any[];
            if (served.length === pageSize) {
              rows = served;
              // If the client loses the session and resumes from the cursor, that cursor must not re-serve a row page
              // 1 already showed: it sits below the oldest row served here.
              const oldest = rows.reduce((a: any, b: any) =>
                new Date(String(cursorTs(a.posted_at))).getTime() <= new Date(String(cursorTs(b.posted_at))).getTime() ? a : b);
              nextCursor = encodeCursor(cursorTs(oldest.posted_at), oldest.id, cursorKeyOpts(oldest));
            }
          }
          sessionOpened = await openSearchSession({
            page1Ids: rows.map((r: any) => String(r.id)),
            membershipIds: ranked.map((r: any) => String(r.id)),
            moreBeyondFetch: mData.length > MAX_MEMBERS,
            binding,
            secret: sessionKey,
            pageSize,
            now: Date.now(),
          });
        }
      } catch (sessionErr: any) {
        log.warn("search session not opened; keyset cursor only", { error: sessionErr?.message || String(sessionErr) });
        sessionOpened = null;
      }
    } else if (page === 1 && !cursorParam && sessionServed === null && !hasNextPage) {
      // No session to rank over AND nothing leaves the page: rank the page itself. Nothing can become unreachable,
      // because the page is the whole result set. A page a cursor continues is left in keyset order (22 Dec): ranking it
      // moved a company's later rows to the END of the page, which is the row the reader saw at position 18 belonging at
      // position 1 - and it made the page a set the cursor could not describe, because the cursor is one row of the
      // served order and a page that is not that order leaves rows unreachable or repeated. Measured live on 17c12e6c:
      // `location=Kohima` served 21 rows descending and then four rows dated 18:18, 17:13, 17:08 and 17:50 after one
      // dated 17:06. The pool-ranked session path above is where company diversification belongs; it ranks the whole
      // membership, not a page that a walk has to continue from.
      rows = rankByCompany(rows as any[]);
    }

    // One structured line per load, only when asked for, so a feed anomaly is pinned from the request itself: the
    // params as received, whether the service key was present (it decides the table), which query shape ran, and the
    // ids that came back. No PII, no bodies, nothing a caller did not already send.
    // Declared here so the response below can echo it: the header is what a load reads without anyone needing to tail
    // logs. Temporary diagnostic surface, gated on the same explicit param, and it goes when the engine question does.
    let diagHeader: string | null = null;

    if (searchParams.get("diag") === "1") {
      // The line names internal routing (which query shape ran, whether the service key is present, the table
      // behind the read), so it answers only to the signed-in owner. Anyone else gets the ordinary response:
      // no header, no log line.
      const diagSession = await verifyAdminSession(req).catch(() => null);
      if (diagSession?.isAdmin) {
        const diagFacts = {
          params: {
            // Aliases included: a caller using search/salary_min/source_type would otherwise report null for a param
            // the route did resolve, which would mislead whoever reads this line.
            q: searchParams.get("q") ?? searchParams.get("search"),
            page,
            pageSize,
            salaryMin: searchParams.get("salaryMin") ?? searchParams.get("salary_min"),
            salaryMinCurrency: searchParams.get("salaryMinCurrency") || searchParams.get("salaryCurrency"),
            company: searchParams.get("company"),
            sourceType: searchParams.get("sourceType") ?? searchParams.get("source_type"),
            sort: searchParams.get("sortBy"),
            cursor: Boolean(cursorParam),
          },
          hasServiceKey,
          isPro: Boolean(isPro),
          targetTable,
          queryShape,
          rowCount: rows.length,
          ids: rows.map((r: any) => String(r.id)),
        };
        log.info("[jobs/search] feed shape", diagFacts);
        // A Response header value must be Latin-1, and JSON.stringify leaves non-Latin1 characters raw, so a Hindi or
        // Chinese query would throw here and the catch would turn an instrument into a 500. The product's market is
        // India: a feed investigation hits a Hindi query within minutes. URI-encoded JSON is plain ASCII and decodes
        // back to the same object.
        diagHeader = encodeURIComponent(JSON.stringify(diagFacts));
      }
    }

    // Non-Pro responses never carry the real company_id: they get an opaque keyed hash instead (fails closed).
    let listGroupIds = new Map<string, string>();
    if (!(isPro && hasServiceKey)) {
      try {
        listGroupIds = await buildCompanyGroupIdMap(rows.map((r: any) => r.company_id), getRuntimeEnv(COMPANY_GROUP_SECRET_ENV, cfEnv));
      } catch (groupErr: any) {
        log.error("company group secret unavailable; refusing non-Pro response", { error: groupErr?.message || String(groupErr) });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503 }
        );
      }
    }

    // One read of job_descriptions for the ids on this page, before anything reads a row: the payload's description
    // field, the experience chip, the Pro keywords and the score all derive from the same row object, so hydrating it
    // once here is what makes search answer the way the pro route answers.
    // Pro and any reader whose card prints a number (scoreReadsSkills), the same population the single-id branch
    // hydrates for at its readsScoreInputs gate: the score reads the posting's text, jobs.description is empty for
    // almost every row, and without this a Free reader with a resume was scored over an empty description on the card
    // and over the real text in the detail. Measured before this line: 2 of 50 rows still disagreed after the skills
    // column landed (build ac2a81ec61c1), and the two score revisions differed in the description value.
    // Guests and readers with no resume signals still skip it: their payload masks the description and their card
    // prints no number, so the read would be cost without benefit.
    if ((isPro || scoreReadsSkills) && Array.isArray(rows) && rows.length > 0) {
      const pageDescMap = await withDbTiming(loadJobDescriptionsMap(supabaseAdmin, rows.map((r: any) => r.id)));
      for (const r of rows as any[]) {
        r.description = resolveDescription(r.description, pageDescMap.get(r.id));
      }
    }

    // Owner, 19 Dec (via main): this route served a signed-in Free reader every card masked - no open row at all -
    // because the five the feed opens were only ever built on /api/jobs/recommended. A reader whose sort is not
    // "match" lands here (service.ts:702), and Load more does too, so the rule has to hold at this response boundary
    // as well. Same helper, same count, one place.
    const openRowIdSet = new Set<string>(openRowIdsForPage(rows as any[], { enabled: Boolean(userId) && !isPro, page, roleKey: (row: any) => cardKey({ id: String(row.id), company: row.company ?? null, companyGroupId: row.company_id ? String(row.company_id) : (row.companyGroupId ? String(row.companyGroupId) : null), title: row.title ?? null }) }));

    let formattedJobs = rows.map((row: any) => {
      const resolvedLogo =
        row.logo_url || row.logoUrl || row.companies?.logo_url || null;
      const originalSalary = formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period) || row.salary_text || null;
      const displaySalary = preferredCurrency
        ? (formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period, { displayCurrency: preferredCurrency }) || row.salary_text || null)
        : originalSalary;
      const resolvedRoleCategory =
        row.role_category || detectRoleCategory(row.title, row.category, isPro && hasServiceKey ? row.skills : null);
      // Stored top_keywords are derived from the locked description: non-Pro gets title-only keywords.
      const resolvedTopKeywords = isPro && hasServiceKey && Array.isArray(row.top_keywords) && row.top_keywords.length > 0
        ? row.top_keywords.slice(0, 8)
        : extractTopKeywords(
            row.title,
            isPro && hasServiceKey ? row.description : null,
            isPro && hasServiceKey ? row.skills : null,
            8
          );

      const resolvedCompanyIndustry = isPro && hasServiceKey ? (row.companies?.industry ?? null) : null;
      if (isPro && hasServiceKey) {
        const resolvedCompanyCategory =
          row.companies?.category ||
          detectCompanyCategory(
            row.company || row.companies?.name,
            row.company_slug,
            row.companies?.canonical_domain || row.companies?.domain,
            row.country_code
          );
        const resolvedDomain =
          row.canonical_domain ||
          row.companies?.canonical_domain ||
          row.companies?.domain ||
          null;
        return withLockedFields({
          id: row.id,
          title: row.title || "Untitled Position",
          company: row.company || row.companies?.name || "",
          companyId: row.company_id || null,
          company_id: row.company_id || null,
          location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
          date: formatPostedDate(row.posted_at || row.created_at),
          salary: displaySalary || originalSalary || "",
          salary_display: displaySalary,
          salary_original: originalSalary,
          category: row.category || "other",
          role_category: resolvedRoleCategory,
          company_category: resolvedCompanyCategory,
          company_industry: resolvedCompanyIndustry,
          company_domain: resolvedDomain,
          canonical_domain: resolvedDomain,
          domain: resolvedDomain,
          top_keywords: resolvedTopKeywords,
          remote: Boolean(row.remote),
          is_remote: Boolean(row.is_remote ?? row.remote),
          remoteScope: row.remote_scope || undefined,
          remoteEligibility: row.remote_eligibility || undefined,
          country: displayCountry(row.country_code, row.country),
          type: wireJobType(row.job_type),
          directSource: Boolean(row.verified ?? true),
          applyUrl: row.apply_url || "",
          applyDestination: classifyApplyDestination(row.apply_url || ""),
          // Lean list row: description stays server-side; the single-job branch above stays complete.
          ...leanProListFields(row),
          scoreRevision: sharedDisplayScore(row, displayAnswers, isPro, scoredAt) === null ? null : scoreInputRevision(row, true, scoredAt, displayAnswers),
          // A widened row prints its number too. Owner, 13 Dec, in his own words: "har time har job ke liye dikhna
          // chahiye" - the score should show for every job. Since the formula computes a real number for a relaxed
          // row rather than a fabricated zero, printing it is honest; the tier still decides the position and the
          // "Broader match" pill still marks it.
          matchScore: sharedDisplayScore(row, displayAnswers, isPro, scoredAt),
          // The card's "why this job matches" block reads these parts. Same call and inputs as the detail's.
          matchBreakdown: sharedDisplayBreakdown(row, displayAnswers, isPro, scoredAt),
          postedAt: row.posted_at || row.created_at,
          firstSeenAt: row.first_seen_at ?? null,
          sponsorLikely: row.work_authorization_requirements?.sponsorship?.status === "stated_yes",
          applicantCount: typeof row.applicant_count === "number" ? row.applicant_count : undefined,
          companyDomain: row.companies?.domain || null,
          companyLogoUrl: row.companies?.logo_url || null,
          logoUrl: resolvedLogo,
          logo_url: resolvedLogo,
          ...(tierProvenance ? { tierProvenance: tierProvenance.get(String(row.id)) } : {}),
        }, lockOn, true);
      }

      // Guest / Free preview format — ZERO paid data leakage
      const withholdPay = withholdsSalary({ isPro, userId });

      const maskedRow = withLockedFields({
        id: row.id,
        title: row.title || "Untitled Position",
        company: "Verified Employer",
        companyGroupId: row.company_id ? listGroupIds.get(row.company_id) ?? null : null,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        date: formatPostedDate(row.posted_at || row.created_at),
        // The same rule as the single-job branch, from the same function. This builder is only reached when isPro is
        // false, so the condition reduces to "no user": !isPro is already true here. It is written the long way anyway,
        // so the two branches cannot disagree if that ever stops being true.
        salary: withholdPay ? "" : (displaySalary || originalSalary || ""),
        salary_display: withholdPay ? null : displaySalary,
        salary_original: withholdPay ? null : originalSalary,
        category: row.category || "other",
        role_category: resolvedRoleCategory,
        company_category: null,
        top_keywords: resolvedTopKeywords,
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
        // The same experience derivation the Pro branch and the detail use, from the full text this query read
        // server-side. The card renders it; the description itself still never leaves the server.
        experience: experienceFact(row),
        applicantCount: typeof row.applicant_count === "number" ? row.applicant_count : undefined,
        skills: [],
        // Same gate, masked shape (#3068): a guest carries no score and a Free reader with no parsed resume carries
        // none, so neither carries a revision either.
        scoreRevision:
          (isPro || userId) && sharedDisplayScore(row, displayAnswers, isPro, scoredAt) !== null
            ? scoreInputRevision(row, false, scoredAt, displayAnswers)
            : null,
        // Signed-in Free: score from non-paid inputs only (owner, 28 Nov). Guests stay null. A widened row prints
        // its number here too, for the same reason as the Pro branch: Pro and Free must not disagree about the same
        // row, which is what the surface parity exists to prevent.
        matchScore: (isPro || userId) ? sharedDisplayScore(row, displayAnswers, isPro, scoredAt) : null,
        // The parts behind that number travel with the row, from the same module the pro list reads, so a card opened
        // from the feed and the same job fetched by id cannot say different things. Guests get neither the number nor
        // the parts; a signed-in Free reader's parts are built from the non-paid inputs their score already used.
        matchBreakdown: (isPro || userId) ? sharedDisplayBreakdown(row, displayAnswers, isPro, scoredAt) : null,
        postedAt: row.posted_at || row.created_at,
        firstSeenAt: row.first_seen_at ?? null,
        logoUrl: null,
        logo_url: null,
        ...(tierProvenance ? { tierProvenance: tierProvenance.get(String(row.id)) } : {}),
      }, lockOn, false);

      // A signed-in reader below their five is told, on the row itself, that this card is masked: the same flag the
      // recommended route sets, so the card reads one signal instead of inferring from an empty field.
      if (!openRowIdSet.has(String(row.id))) {
        return userId && !isPro ? { ...maskedRow, comp_masked: true } : maskedRow;
      }
      // The open rows are read back from the row the server just withheld: the employer's name is the one identity a
      // masked card invents, so it comes from the row itself and nothing here is fabricated. comp_masked false is what
      // the card reads to show the employer, the place and the pay for this row alone.
      return {
        ...maskedRow,
        company: row.company || "",
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        salary: displaySalary || originalSalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
        comp_masked: false,
      };
    });

    // The count is the rule, not this builder's opinion: for a signed-in Free reader exactly OPEN_ROWS_PER_CATEGORY
    // rows of page one stay open and every other row is masked, whatever the map above decided. Pro is untouched and a
    // guest's page carries no open row, because only a row this route marked comp_masked false can be affected.
    // A new array rather than an in-place edit: this list can be the object a shared response cache is holding.
    formattedJobs = enforceOpenRowCount(formattedJobs, {
      paid: isPro,
      signedIn: Boolean(userId),
      page,
      mask: (job: any) => ({
        ...job,
        company: "Verified Employer",
        comp_masked: true,
        logoUrl: null,
        logo_url: null,
        applyUrl: "",
        applyDestination: classifyApplyDestination(""),
        description: "",
        skills: [],
      }),
    });

    log.info("search_timing", {
      cache: opts.revalidate ? "revalidate" : "miss",
      preQueryMs: tAfterCache - tStart,
      queryAndShapeMs: Date.now() - tAfterCache,
      totalMs: Date.now() - tStart,
      countMode: initialCountMode,
      pageSize,
    });
    // Owner, 14 Dec: the category the reader picked decides what the list is; the score decides the order inside it.
    // The search route pages by slice, so this orders the page it serves - a row from another category never sits
    // above one from the category the reader asked for, on any page.
    if (categoryResolution.kind === "resolved") {
      const ordered = orderByExactCategory(formattedJobs as any[], categoryResolution.key);
      formattedJobs.length = 0;
      formattedJobs.push(...ordered);
    }

    // A rung or the tail dropped for budget leaves the page short, and that is not the end of the feed: the reader ran
    // out of what we could afford this time, not out of rows. hasNextPage false there is the "feed ends" lie, so it stays
    // true and the cursor the page already carries continues the walk (18 Dec). With no cursor to continue from, the
    // flag below is the only thing left that can say the page was cut.
    if (ladderBudgetDropped && rows.length < pageSize) {
      // Claim more only when there is somewhere to continue from. The page may hold no rows because the scan's raw rows
      // were all filtered out - the cursor for the position it reached still exists, it was just never encoded - so encode
      // it and the walk moves past them instead of ending. With no position at all there is nothing to ask for, and
      // hasNextPage true would send the page back for the same request forever (18 Dec).
      if (!nextCursor && scanLastRawCursor) {
        nextCursor = encodeCursor(cursorTs(scanLastRawCursor.posted_at), String(scanLastRawCursor.id), cursorKeyOpts(scanLastRawCursor));
      }
      hasNextPage = Boolean(nextCursor);
    }

    // Owner, 13 Dec: the rungs that actually put rows on this page, named the same way as on /api/jobs/recommended.
    // In ladder order, not in the order the page happened to mention them (22 Dec): the page is one merged order now, so
    // the first row that carries a rung is not necessarily the first rung the walk opened. The reader is told which
    // filters gave way in the order they gave way.
    const ladderOrder = new Map<Relaxation, number>(LADDER_RUNGS.map((r, i) => [RUNG_RELAXATION[r] as Relaxation, i]));
    const servedRelaxations = Array.from(new Set(
      formattedJobs
        .flatMap((j: any) => (j.tierProvenance?.relaxations ?? []) as Relaxation[])
        .filter((r: any): r is Relaxation => Boolean(r)),
    )).sort((a, b) => (ladderOrder.get(a) ?? 99) - (ladderOrder.get(b) ?? 99));
    // The third cut, and the one that used to say nothing (20 Dec): a page left short because a rung or the tail was
    // dropped for budget. The reader ran out of what we could afford this time, not out of rows - the same sentence the
    // hasNextPage correction below has been acting on since 18 Dec, and until now the body and the headers never said it.
    // No length test: a drop only ever happens while the page is short (the walk and the tail both run under
    // `rows.length < pageSize`), so if one is ever dropped after the page filled, this flag over-claims and that is the
    // line to look at. The walk's own LADDER_BUDGET_MS break is the same invisibility and is NOT covered here - it needs
    // its own flag and its own cell, and a flag without a cell is not a fix.
    const ladderCutPage = ladderBudgetDropped;
    // One value for why this page is short, computed once and read by both the body and the header.
    const cutReason = cutReasonFor(budgetCutPage, deadlineCutPage, ladderCutPage);
    return NextResponse.json({
      ...occupationSearchFields(formattedJobs, getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),
      ...(servedRelaxations.length > 0 ? { relaxed: { rungs: servedRelaxations, labels: rungLabels(servedRelaxations) } } : {}),
      totalCount: approximateTotalCount,
      totalCountScope,
      // There is room on this page and a floor is still applied: rows below it may be the rest of the feed. The client
      // offers "show jobs below my floor", and that is the only thing that ever sets belowFloor=1.
      ...(salaryFloorActive && !belowFloor && !budgetCutPage && !deadlineCutPage && rows.length < pageSize ? { belowFloorAvailable: true } : {}),
      // Only present when a statement timeout forced a narrower posted_at window: the client can say so.
      ...(windowDaysApplied !== null ? { windowed: true, windowDays: windowDaysApplied } : {}),
      // A page the budget or the handler's deadline cut short: real rows, more behind them, and no total. Named so the
      // client can tell it from a complete page the way the degraded card is told from an empty result (17 Dec). Both
      // the total above and the floor's affordance below are held back for it, because a page that stopped early cannot
      // say how many rows there are or that the floor is what shortened it (18 Dec).
      ...(cutReason ? { partial: true, partialReason: cutReason } : {}),
      // A page-number request past the strict set whose size could not be established: the ladder stood down rather
      // than serving the same window again, so the page ends here and says why it cannot continue by page number.
      ...(pageNumberRefused ? { pagePastStrict: true } : {}),
      // The refusal is the end of this walk, not a note beside a page that carries on: no cursor and no next page,
      // because the next position cannot be located from a page number.
      ...(pageNumberRefused ? { nextCursor: null, hasNextPage: false } : { nextCursor, hasNextPage }),
      hasMore: hasNextPage,
      page,
      pageSize,
      isPro: Boolean(isPro && hasServiceKey),
      ...(entitlementUnknown ? { entitlementUnknown: true } : {}),
      appliedEligibility,
      ...(sessionOpened ? { session: sessionOpened } : sessionServed !== null ? { session: { page: sessionServed } } : {}),
    }, {
      headers: {
        ...(sessionOpened || sessionServed !== null ? { "Cache-Control": "no-store" } : {}),
        ...(diagHeader ? { "X-Jobs-Diag": diagHeader } : {}),
        // Same header the recommended route emits for a windowed page (#1573): one signal for both routes.
        ...(windowDaysApplied !== null ? { "x-cm-windowed": String(windowDaysApplied) } : {}),
        // A cut page said so in the body only, and every instrument we have - curl, the keeper's sweeps, the overnight
        // sampler - reads the status and the headers. A partial 200 with a short list therefore looked exactly like a
        // complete 200 there, and the only degraded answers we ever caught were the ones a header named. Same fact as
        // `partial` + `partialReason` in the body, in the place the monitors can see it: which cut, and why.
        ...(cutReason ? { "x-cm-partial": cutReason } : {}),
        ...(servedRelaxations.length > 0 ? { "x-cm-relaxed": servedRelaxations.join(",") } : {}),
      },
    });
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
        return NextResponse.json({ ...parsed, jobs: [], totalCount: null }, { status: 500 });
      }
    } catch {}
    log.error("fatal error", routeErrorContext("GET /api/jobs/search", err));
    reportRequestErrorToSentry(req, err);
    return NextResponse.json(
      { error: "Internal server error", jobs: [], totalCount: null },
      { status: 500 }
    );
  }
}

// Posted_at windows tried, in order, when a page query hits the 15s statement timeout. Narrowing the candidate set is
// the only lever a code-only change has: the timeout itself is a database setting. Kept short so the retry cannot itself
// run past the route budget.
// One rung only: the existing posted_at retry runs first, then this narrows the same page to the last 30 days. Two rungs
// would mean four page queries on a persistently slow database, each of which can burn the full 15s statement timeout.
const TIMEOUT_RETRY_WINDOW_DAYS = [30] as const;

// The ladder's own budget, separate from the page query's: a short page is filled from at most this much extra work,
// and a slow database stops the widening instead of holding the response. Owner, 13 Dec.
const LADDER_BUDGET_MS = 2500;

const isStatementTimeout = (e: any) =>
  e?.code === "57014" || String(e?.code) === "57014" || (typeof e?.message === "string" && (e.message.includes("57014") || e.message.toLowerCase().includes("statement timeout")));

/**
 * A signed-in answer from this route is about one reader: real company names, salaries and apply links for a Pro
 * reader, a score derived from their own resume, and their own saved preferences deciding the filter. Until now the
 * route pinned a directive only on the session-rotation branch below, so an ordinary authenticated page came back
 * with no Cache-Control at all, and a shared cache was free to keep that answer and hand it to the next reader.
 * The guest answer is a different thing (masked rows, no reader), and docs/cache-posture.md forbids an unconditional
 * public s-maxage here, so this pins the directive exactly where the answer stops being anonymous: on a request that
 * presented a session. An explicit directive already on the response (the rotation branch's no-store) is left alone.
 */
export async function GET(req: Request) {
  const response = await withSearchDeadline(req, (deadlineAt, debug) => handleSearch(req, deadlineAt, debug));
  // A cookie-identified answer is about one reader exactly as a bearer-identified one is: if a shared cache kept it, a
  // guest could be handed a Pro payload, which is worse than the bug this path fixes. The session cookie earns the
  // same directive the bearer does, and Vary names it so a stored guest copy is not a hit for a cookie request.
  const cookieSession = hasSessionCookie(req);
  if ((carriesReaderSession(req) || cookieSession) && !response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  appendVaryAuthorization(response);
  if (cookieSession) appendVaryToken(response, "Cookie");
  return response;
}

/**
 * True when the request carries a Supabase session cookie. The cookie is named `sb-<ref>-auth-token` and chunked as
 * `.0`, `.1` when it is large, so the match allows the chunk suffix. It says a session may be present, not that it is
 * valid - the session read decides that, and answers null when it is not.
 */
function hasSessionCookie(req: Request): boolean {
  const cookie = req.headers.get("cookie") || "";
  return /(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/.test(cookie);
}

/**
 * The reader behind the session cookie, or null.
 *
 * Deliberately narrow: it reads the session the browser already holds, through the same server client the rest of the
 * app uses, and every failure - no cookie, an expired or rotated one, a missing env var - answers null and leaves the
 * request a guest exactly as it was before. It never writes cookies: this route does not rotate a session.
 */
async function readCookieSessionUser(): Promise<{ id: string } | null> {
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    return data?.user ? { id: data.user.id } : null;
  } catch {
    return null;
  }
}

/**
 * Key every answer on the header that decides whose answer it is (main, 19 Dec).
 *
 * The guest answer deliberately carries no Cache-Control: it is the anonymous, cacheable shape, and that stays. But a
 * cache that keeps it by URL alone will hand it to the next request to that URL whatever Authorization that request
 * carries, and a browser that stored a guest copy from an earlier cookie-only request then answers a later bearer
 * request from its own cache - the reader's token sits unused on the request while the page renders the guest body.
 * Measured live on the 19 Dec build: guest 200 with no cache-control and no Vary, bearer 200 with private, no-store.
 * `Vary: Authorization` makes a stored guest copy an invalid hit for a bearer request, and the bearer answer is already
 * unstorable, so neither shape can be served as the other. Nothing else about the guest answer's cacheability moves.
 */
function appendVaryToken(response: Response, token: string) {
  const existing = response.headers.get("Vary");
  if (!existing) {
    response.headers.set("Vary", token);
    return;
  }
  const already = existing.split(",").some((v) => v.trim().toLowerCase() === token.toLowerCase());
  if (!already) response.headers.set("Vary", `${existing}, ${token}`);
}

function appendVaryAuthorization(response: Response) {
  const existing = response.headers.get("Vary");
  if (!existing) {
    response.headers.set("Vary", "Authorization");
    return;
  }
  const already = existing.split(",").some((v) => {
    const t = v.trim().toLowerCase();
    return t === "authorization" || t === "*";
  });
  if (!already) response.headers.set("Vary", `${existing}, Authorization`);
}

/**
 * One wall-clock deadline around the whole handler, the rule this route was missing (17 Dec).
 *
 * Every stage inside has its own budget, and budgets add up: the query budget alone is SEARCH_QUERY_BUDGET_MS
 * (8000), the ladder adds its own, and the reads above the query (auth.getUser, entitlement, preferences, resume)
 * have none at all. A measured page load ran 36,951ms and the platform answered 502 - a failure the client reads as
 * a network error, with no card and no notice. The recommended feed has been wrapped this way since 10-11 Dec; this
 * is the same wrapper, the same default ceiling, and the same answer shape the query budget already returns.
 *
 * The work is not cancelled on expiry (a Response cannot be un-sent); the losing branch is detached inside
 * withResponseDeadline so a late rejection cannot surface after the response went out.
 */
// Module-local on purpose (17 Dec): a route module may export only Next's own entry points, and an extra export is a
// build-time failure that a typecheck never sees. The recommended feed's wrapper is imported from the lib; this one
// needs nothing from the lib but the deadline, so it stays here and the test exercises it through GET.
const SEARCH_WRAPPER_GRACE_MS = 500;

/**
 * Per-request timing trace, off unless the request asks for it (18 Dec).
 *
 * Why it exists: at the failing page-3 position every statement the route issues costs 1.5ms in the database and about
 * 190ms round trip when it is issued alone, yet the same request answers at the 6.5s handler deadline. So the seconds are
 * somewhere between two statements, and the only place the sequence is visible is inside one request. This records, in
 * order, when each statement was issued, how long it took, the gap before the next one, and - the point of the whole
 * thing - whether a statement was issued and never came back before the answer went out. That last fact separates a
 * hanging fetch from a slow query, and it is the one nothing else in the response can say.
 *
 * A reader sees nothing: with no debug header the trace is null, no work is done, and no header is set.
 */
const DEBUG_TIMING_HEADER = "x-cm-debug-timing";
type DebugMark = { name: string; at: number; durMs?: number };
type DebugTrace = {
  t0: number;
  marks: DebugMark[];
  /**
   * Set once the session answered. The trace is a diagnostic for a signed-in reader; an anonymous caller asking for it
   * with `x-cm-debug-timing: 1` gets nothing back (main, 20 Dec 2026: a public timing header tells anyone probing the
   * site how slow each stage is).
   */
  signedIn?: boolean;
};

function wantsDebugTiming(req: Request): boolean {
  const raw = req.headers.get(DEBUG_TIMING_HEADER);
  return raw === "1" || raw === "true";
}

function debugMark(trace: DebugTrace | null | undefined, name: string, durMs?: number) {
  if (!trace) return;
  trace.marks.push({ name, at: Date.now() - trace.t0, durMs });
}

/**
 * The trace as one header value: each mark in the order it happened, its own duration where it has one, the gap between a
 * statement resolving and the next being issued, and an explicit `unresolved` for a statement that was issued and never
 * came back. Names are stable so a log line and a header can be read side by side.
 */
function debugTimingHeaderValue(trace: DebugTrace): string {
  const resolved = new Set(
    trace.marks.filter((m) => m.durMs !== undefined).map((m) => m.name.replace(/_resolved$/, "")),
  );
  const parts: string[] = [];
  let lastResolvedAt: number | null = null;
  for (const m of trace.marks) {
    if (m.durMs !== undefined) {
      parts.push(`${m.name}=${m.durMs}`);
      lastResolvedAt = m.at;
      continue;
    }
    if (m.name.endsWith("_issued")) {
      const base = m.name.slice(0, -"_issued".length);
      if (lastResolvedAt !== null) parts.push(`gap_to_${base}=${Math.max(0, m.at - lastResolvedAt)}`);
      parts.push(`${base}_issued_at=${m.at}`);
      if (!resolved.has(base)) parts.push(`${base}_unresolved`);
      continue;
    }
    parts.push(`${m.name}_at=${m.at}`);
  }
  parts.push(`trace_total=${Date.now() - trace.t0}`);
  return parts.join("; ");
}

/** Attach the trace to whatever answer went out, including the ones the handler never produced itself. */
function withDebugTiming(res: Response, trace: DebugTrace | null): Response {
  // A signed-in reader only: the header is a diagnostic, and an anonymous caller could otherwise ask for it with one
  // request header and learn what each stage of the read costs.
  if (!trace || !trace.signedIn) return res;
  try {
    res.headers.set("x-cm-timing", debugTimingHeaderValue(trace));
  } catch {
    // Immutable headers on a response we do not own: the trace is diagnostic, never a reason to fail the answer.
  }
  return res;
}

async function withSearchDeadline(
  req: Request,
  work: (deadlineAt: number, debug: DebugTrace | null) => Promise<Response>,
): Promise<Response> {
  const debug = wantsDebugTiming(req) ? { t0: Date.now(), marks: [] as DebugMark[] } : null;
  const deadlineMs = resolveResponseDeadlineMs(getRuntimeEnv(SEARCH_DEADLINE_ENV));
  // The instant, not just the length: a stage inside the handler has to stop before this, or its own degraded answer
  // never gets a chance to be sent (17 Dec).
  const deadlineAt = Date.now() + deadlineMs;
  // The handler answers its own deadline now, so this timer is a backstop and must not compete with it: a 500ms grace
  // means the handler always wins its own deadline and this only fires when the handler failed outright (18 Dec).
  const requestStartedAt = Date.now();
  const outcome = await withResponseDeadline<{ kind: "handler"; res: Response } | { kind: "expired" }>(
    async () => ({ kind: "handler", res: await work(deadlineAt, debug) }),
    deadlineMs + SEARCH_WRAPPER_GRACE_MS,
    () => ({ kind: "expired" }),
  );
  // The server's own half of the gap a reader feels: this line is written at the instant the response is handed back, so
  // a client number far above it belongs to the platform or the connection, and a client number close to it belongs to
  // us. Paired with the `serialized` Server-Timing mark, which is when the body existed (18 Dec).
  if (outcome.kind === "handler") {
    requestLog(req).info("search response handed back", { path: "handler", elapsedMs: Date.now() - requestStartedAt, deadlineMs });
    return withDebugTiming(outcome.res, debug);
  }
  // A backstop that fires is a bug, so it says so in the log and in the response rather than looking like a query timeout.
  requestLog(req).error("search wrapper deadline fired: the handler failed to answer its own deadline", { deadlineMs, elapsedMs: Date.now() - requestStartedAt });
  debugMark(debug, "wrapper_expired");
  return withDebugTiming(deadlineResponse(Date.now() - deadlineAt + deadlineMs), debug);
}

/**
 * The answer a request past its ceiling gets: byte-identical to the query budget's own 503 (degradedTimeoutPage) so
 * the page draws the card and the notice it already draws, instead of an unexplained failure.
 */
function deadlineResponse(elapsedMs: number) {
  return NextResponse.json(
    { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
    { status: 503, headers: { "x-cm-degraded": "wrapper-deadline", "Server-Timing": `wrapper-deadline;dur=${elapsedMs};desc="search wrapper backstop"` } }
  );
}

/**
 * The answer when the handler's own deadline arrives with nothing to serve (18 Dec). Distinct from the wrapper's
 * deadlineResponse and from the scan's query-timeout: it carries a Server-Timing mark and a reason that says which
 * bound fired, so the next person reading a 503 can tell the three apart without a deploy.
 */
function handlerDeadlineResponse(elapsedMs: number) {
  return NextResponse.json(
    { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
    { status: 503, headers: { "x-cm-degraded": "handler-deadline", "Server-Timing": `handler-deadline;dur=${elapsedMs};desc="search handler deadline"` } }
  );
}

/** Same signal the handler itself uses to decide the answer is reader-specific: a Bearer session was presented. */
function carriesReaderSession(req: Request) {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  return Boolean(auth && auth.startsWith("Bearer "));
}

async function handleSearch(req: Request, deadlineAt?: number, debug: DebugTrace | null = null) {
  // Platform kill switch (admin, runtime). Fail-open: a flag read problem leaves search serving.
  //
  // Same shape as the recommended feed: the clock starts before the read, `flags` is appended to the answer, and the
  // read is still awaited before anything is served, so a paused platform cannot answer from a cold isolate.
  const startedAt = Date.now();
  // The limiter's round trip starts here, not after the flag read: both are database round trips and neither needs the
  // other's answer, so paying for them one after the other was the route's own cost (21 Dec: 0.26-0.8s of limiter against
  // a 1.8-2.6s request). The verdict is still awaited in the handler before any list query, so shedding is unchanged.
  // The legacy in-process limiter (tests only) and a load-test caller skip the shared call entirely, exactly as the
  // handler does - so a request that never made this call still makes none.
  const limiterPromise = isLegacyLimiter() || loadTestBypass(req) ? null : startSearchIpLimit(req);
  // A promise nothing awaits (a revalidation, or a caller that skips the limiter) must not surface as an unhandled
  // rejection: the handler awaits it when it is used, and this only marks it as handled when it is not.
  limiterPromise?.catch(() => {});
  const stopApp = startTiming();
  const stopFlagRead = startTiming();
  // Which of the three the read paid for, carried into the `flags` mark's desc below (17 Dec). Diagnostic only: the
  // mark keeps its name and its duration, and nothing branches on this.
  let flagSource: FlagReadSource | undefined;
  const paused = await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED", {
    onSource: (source) => { flagSource = source; },
  });
  const flagMs = stopFlagRead();
  if (paused) return appendServerTiming(platformPausedResponse("PLATFORM_JOBS_API_PAUSED"), "flags", flagMs, flagSource);
  // The same two marks the cheap endpoints carry: `app` is this whole request, `db` is the database work inside it,
  // accumulated where each list query is awaited. A slow search then reads as one side or the other.
  const timing = { dbMs: 0, rateLimitMs: 0, dbQueries: 0 };
  // And the point the handler returns a response whose body already exists, so route work can be told apart from what
  // happens to the response afterwards (15 Dec).
  const stopSerialized = startTiming();
  // The handler answers its own deadline, held back by the send reserve so the response has time to go out. The
  // wrapper's timer stays as the backstop, and it firing is now a bug worth an alert rather than the normal answer on
import { isRangePastEndError } from "@/lib/jobs/rangePastEnd";
import { UUID_REGEX } from "@/lib/pagination/cursor";
import { applyLocationPoolFilter, filterRowsByLocation, locationAdmitsRow } from "@/lib/jobs/locationFilter";
import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { SEARCH_ESTIMATED_COUNT_FLAG, searchEstimatedCountEnabled, searchCountMode } from "@/lib/jobs/searchCountMode";
import { SEARCH_SKIP_VERIFIED_FIRST_FLAG, searchSkipVerifiedFirstEnabled, shouldSkipVerifiedFirst } from "@/lib/jobs/skipVerifiedFirst";
import { SEARCH_ID_FIRST_PAGE_FLAG, searchIdFirstPageEnabled } from "@/lib/jobs/idFirstPage";
import { loadDisplayScoreAnswers, preferredSkillsRankingOn, sharedDisplayBreakdown, sharedDisplayScore } from "@/lib/jobs/displayScore";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { loadResumeProfileForRanking } from "@/lib/onboarding/resumeParse";
import { hasResumeSignals } from "@/lib/jobs/recommendations";
import { PRO_SELECT, PRO_SELECT_STAR, isUndefinedColumnError } from "@/lib/jobs/proSearchSelect";
import { loadJobDescriptionsMap, resolveDescription } from "@/lib/jobs/jobDescriptions";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { companyFilterAllowed } from "@/lib/jobs/companyFilterGate";
import { applyRequiredYears, parseExcludedSkillParams, excludedSkillsRpcReady, parseIndustryParams, parseCompanyTypeParams, industryFilterRpcReady, companyTypeFilterRpcReady, INDUSTRY_FILTER_RPC, requiredYearsFromParams } from "@/lib/preferences/advancedFilters";
import { jobHasAnySkill } from "@/lib/jobs/skillKey";
import { applyPreferenceExclusions, parsePreferenceExclusionParams, preferenceExclusionsActive, PREFERENCE_EXCLUSIONS_FLAG } from "@/lib/jobs/preferenceExclusions";
import { resolvePreferenceExclusionsForQuery } from "@/lib/jobs/preferenceExclusions.server";
import { isRequiredYearsRangeActive } from "@/lib/jobs/requiredYears";
import { applyFeedConstraints, companyConstraintsActive, datePostedCutoff, feedConstraintsFromParams, hasFeedConstraints } from "@/lib/preferences/feedConstraints";
import { leanProListFields } from "@/lib/jobs/leanList";
import { experienceFact } from "@/lib/jobs/jobFacts";
import { NextResponse } from "next/server";
import { isTransientUpstreamError } from "@/lib/jobs/transientUpstreamError";
import { verifyAdminSession } from "@/lib/admin/auth";
import { scoreInputRevision } from "@/lib/matcher/scoring";
import { OCCUPATION_FLAG, occupationSearchFields } from "@/lib/jobs/occupationClassifier";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import {
  cutReasonFor, forceDeadlineRequested, SEARCH_DEADLINE_ENV, SEARCH_LADDER_FLOOR_MS, SEARCH_SEND_RESERVE_MS, SEARCH_WINDOWED_MIN_BUDGET_MS, resolveResponseDeadlineMs, resolveWindowedBudgetMs, withResponseDeadline } from "@/lib/api/responseDeadline";
import { getServerEntitlement } from "@/lib/billing/serverEntitlement";
import { formatSalaryUnlessUnknown } from "@/lib/salary/parser";
import { LOCK_LOCATION_SALARY_FLAG, lockLocationSalaryEnabled, withLockedFields } from "@/lib/jobs/lockedFields";
import { enforceOpenRowCount, openRowIdsForPage } from "@/lib/jobs/openRows";
import { cardKey } from "@/lib/jobs/openingsByCard";
import { runtimeFlagOn, type FlagReadSource } from "@/lib/flags/flagOverrides";
import { platformPausedResponse } from "@/lib/flags/platformPause";
import { appendServerTiming, dbReadCountDesc, middlewareTimingFrom, startTiming } from "@/lib/observability/serverTiming";
import { JOB_FUNCTION_FILTER_FLAG, jobFunctionFilterEnabled, jobFunctionOrExpression } from "@/lib/jobs/jobFunctionFilter";
import { JOB_FUNCTION_CATEGORY_PARAM, JOB_FUNCTION_FILTER_RPC, JOB_FUNCTION_PILL_FILTER_FLAG, JOB_FUNCTION_PILL_PARAM, JOB_FUNCTION_SECTION_PARAM, jobFunctionArgsForReader, jobFunctionFilterArgs, jobFunctionFilterServable, jobFunctionPillFilterEnabled } from "@/lib/jobs/jobFunctionFilterV3";
import { EXPERIENCE_BANDS_FLAG, experienceBandsEnabled, parseYearsBands, yearsBandsOrExpression, YEARS_BANDS_PARAM } from "@/lib/jobs/yearsBands";
import { SALARY_MIN_NORMALIZED_FLAG, salaryMinNormalizedEnabled, applySalaryMin, salaryMinToUsdYearly, salaryBelowFloor } from "@/lib/salary/minFilter";
import { resolveFloorCurrency } from "@/lib/salary/floorCurrency";
import { feedNoCountEnabled } from "@/lib/jobs/feedNoCount";
import { getSupabaseAdminClient, getRuntimeEnv, getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit, FEED_RATE_LIMIT, searchRateLimitStore, type SharedLimitResult } from "@/lib/api/sharedRateLimit";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { loadTestBypass } from "@/lib/api/loadTestBypass";
import { COUNTRY_EQUALITY_FLAG, countryEqualityOnly, displayCountry, explicitCountryConstraint } from "@/lib/countries";
import { decodeCursor, encodeCursor, keysetAfterFilter } from "@/lib/pagination/cursor";
import { planRungs, rungLabels, RUNG_RELAXATION, LADDER_RUNGS, belowFloorRequested, BELOW_FLOOR_PARAM, SALARY_FLOOR_RELAXATION, MAX_RUNGS_PER_PAGE, type LadderRung } from "@/lib/jobs/relaxationLadder";
import { ladderEnabled } from "@/lib/jobs/relaxationLadderFlag";
import type { Relaxation } from "@/lib/checklist/tierContinuation";
import { FEED_SESSION_SECRET_ENV, MAX_MEMBERS, orderSurvivors, readFeedPage } from "@/lib/pagination/feedSession";
import { STABLE_SEARCH_FLAG, SESSION_HEADER, cursorPostedAt, openSearchSession, searchBinding, sessionSecret, type OpenedSearchSession } from "@/lib/pagination/searchSessionWire";
import { isFlagEnabled } from "@/lib/flags/flags";
import { buildCompanyGroupIdMap, COMPANY_GROUP_SECRET_ENV } from "@/lib/jobs/capping";
import { normalizeUserCountries, applyEligibilityFilter, isJobEligible } from "@/lib/jobs/eligibility";
import { eligibilityOrFilter } from "@/lib/jobs/eligibilityPredicate";
import {
  detectCompanyCategory,
  detectRoleCategory,
  extractTopKeywords,
} from "@/lib/jobs/highVolumeEnrichment";
import { isContradictoryLevelExperience, isContradictoryLevelSearch } from "@/lib/jobs/contradictoryFilters";
import { applyExperienceLevelQuery, isExperienceLevelFilterActive } from "@/lib/jobs/experienceLevels";
import { jobTypeOrClause, workModelOrClause } from "@/lib/jobs/jobFilters";
import { rankByCompany } from "@/lib/jobs/companyOrder";
import { ftsOrClause, isFtsUnsupportedError, shouldAttemptFts } from "@/lib/jobs/searchFts";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";
import { signedInRowsCache } from "@/lib/cache/sharedResponseCache";

import { createLogger } from "@/lib/observability/logger";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { SPONSORSHIP_NOT_NO_FILTER, sponsorshipFilterActive } from "@/lib/jobs/sponsorshipFilter";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { relatedTitlePatterns, titleOrClause, titleTokenPatterns } from "@/lib/jobs/relatedTitles";
import { categoryFilterOrClause, categoryFilterSpec } from "@/lib/jobs/categoryTitleFallback";
import { otherCategoryClause } from "@/lib/jobs/otherCategory";
import { resolveCategoryParam } from "@/lib/jobs/categoryParam";
import { orderByExactCategory } from "@/lib/jobs/exactCategory";
import { parseSourceTypeParam } from "@/lib/jobs/sourceTypeParam";
import { routeErrorContext } from "@/lib/observability/routeErrorContext";

const baseLog = createLogger({ context: { route: "/api/jobs/search" } });
/**
 * The single place this route derives a request-scoped logger, so every log line for one request carries the same
 * x-request-id as its Sentry tag and its response header. The correlation guard
 * (src/lib/__tests__/structuredLoggingRequestId.test.ts) requires exactly one derivation per handler: the deadline
 * machinery below added two more at its call sites, which the guard caught on #2687 (18 Dec). Call this, never
 * baseLog.child, anywhere else in the file.
 */
const requestLog = (req: Request | undefined) => baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });

export const runtime = "edge";
const MAX_API_PAGE_SIZE = 50;
// The hard ceiling on `ids=`: one request may name at most this many rows. Above it the request is refused rather
// than truncated, so a caller can never believe it read a set it did not. 60 is the tracker's own badge ceiling.
const MAX_BATCH_IDS = 60;



function sanitizeSearchQuery(input: string): string {
  if (!input) return "";
  return input
    .replace(/[%_(),"'`;\\$]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * GET /api/jobs/search
 * 
 * Safe server search endpoint for jobs corpus.
 * Searches title, company, location, category, and description across live active jobs.
 * Enforces server-level Pro gating:
 * - Guests receive preview-safe data (masked company, masked applyUrl, masked salary).
 * - Signed-in Free users additionally see salary (owner, 24 Nov); company/applyUrl/description/skills stay Pro-only.
 * - Pro subscribers receive full unlocked job attributes.
 * Raw jobs table is NEVER exposed to anonymous clients directly.
 */

/**
 * One search request's IP limit, started wherever the caller wants it to start.
 *
 * The call is a Supabase round trip (`check_rate_limit`): 0.26-0.8s measured live on 21 Dec, against an `app` time of
 * 1.8-2.6s for a 25-row page, and it was awaited before the handler did anything else - so every search paid for it in
 * series. The flag read that runs before the handler is another round trip and needs nothing from this one, so the
 * promise is started there and awaited in the handler before a single row is read: the verdict still gates the answer,
 * a limited caller still costs no list query, and the call is still made exactly once.
 */
function isLegacyLimiter(): boolean {
  return process.env.NODE_ENV === "test" && process.env.__CAREERMONKE_LEGACY_RATE_LIMIT === "true";
}

function startSearchIpLimit(req: Request): Promise<SharedLimitResult> {
  const clientIp = getClientIpFromRequest(req);
  return checkSharedRateLimit(
    `search:ip:${clientIp}`,
    FEED_RATE_LIMIT.maxRequests,
    FEED_RATE_LIMIT.windowSeconds,
    () => checkRateLimit(clientIp, searchRateLimitStore, FEED_RATE_LIMIT.maxRequests, FEED_RATE_LIMIT.windowSeconds * 1000)
  );
}

async function getHandler(req: Request, opts: { revalidate?: boolean; timing?: { dbMs: number; rateLimitMs?: number; dbQueries?: number }; deadlineAt?: number; handlerDeadlineAt?: number; abortSignal?: AbortSignal; debug?: DebugTrace | null; forcedDeadline?: boolean; limiterPromise?: Promise<SharedLimitResult> | null } = {}) {
  // The handler's own clock, so a response it builds at its deadline can say how long it took (18 Dec).
  const handlerStartedAt = Date.now();
  // Server-Timing's database side for this route: every awaited list query adds its wall time here, so a slow
  // search can be attributed to the database or to the work around it (15 Dec, the split the cheap endpoints have).
  const dbTiming = opts.timing ?? { dbMs: 0 };
  // The limiter's own share, kept beside the database's. It is a round trip to the database that the `db` mark does
  // not see, because it is not a list query (21 Dec: a warm one-row page spent 1.4s in the route, of which the list
  // query was 0.7s, and nothing said where the rest went). Diagnostic only - nothing branches on it.
  if (dbTiming.rateLimitMs === undefined) dbTiming.rateLimitMs = 0;
  if (dbTiming.dbQueries === undefined) dbTiming.dbQueries = 0;
  const withDbTiming = async <T,>(pending: T): Promise<Awaited<T>> => {
    const stop = startTiming();
    // The count matters as much as the duration: at ~210ms a round trip (one indexed row, measured 21 Dec), a handler's
    // cost is mostly how many times it asks the database, not how heavy any one question is. The number rides on the
    // `db` mark's description so one read of one page answers both.
    dbTiming.dbQueries = (dbTiming.dbQueries ?? 0) + 1;
    try {
      return (await pending) as Awaited<T>;
    } finally {
      dbTiming.dbMs += stop();
    }
  };
  const tStart = Date.now();
  const log = requestLog(req);
  try {
    const isLegacy = isLegacyLimiter();

    let cfEnv: Record<string, any> | undefined;
    try {
      const ctx = getRequestContext();
      if (ctx?.env) {
        cfEnv = ctx.env as Record<string, any>;
      }
    } catch {}

    // A revalidation run is internal (spawned by a request that already passed the limiter): it is not counted again.
    if (!isLegacy && !opts.revalidate && !loadTestBypass(req)) {
      const stopRateLimit = startTiming();
      // The promise the caller already started (the flag read is running under it), or one started here for a caller
      // that has none. Either way this is the only place the verdict is read, and it is read before the scan.
      const ipLimit = await (opts.limiterPromise ?? startSearchIpLimit(req));
      dbTiming.rateLimitMs = (dbTiming.rateLimitMs ?? 0) + stopRateLimit();

      if (!ipLimit.allowed) {
        return NextResponse.json(
          {
            error: "Rate limit exceeded. Please try again shortly.",
            retryAfter: ipLimit.retryAfter,
          },
          {
            status: 429,
            headers: {
              "Retry-After": String(ipLimit.retryAfter),
            },
          }
        );
      }
    }

    const { searchParams } = new URL(req.url);
    const rawInput = searchParams.get("q") || searchParams.get("search") || "";
    const rawQuery = isLegacy ? rawInput : rawInput.slice(0, 100);
    const category = searchParams.get("category") || "";
    // The UI sends slugified DISPLAY names ("marketing-and-growth" for "Marketing & Growth"); the taxonomy slug is
    // "marketing". Resolve by slug, name and alias, and answer an unrecognised value with an explicit 400 rather than a
    // wildcard ILIKE that quietly returns nothing (owner, 11 Dec).
    const categoryResolution = resolveCategoryParam(sanitizeSearchQuery(category));
    if (categoryResolution.kind === "unknown") {
      return NextResponse.json({ error: "Unknown category", code: "UNKNOWN_CATEGORY", category: categoryResolution.raw, jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null }, { status: 400 });
    }
    const remoteOnly = searchParams.get("remoteOnly") === "true";
    const locationParam = searchParams.get("location") || "";
    // `countryCode` is a name this route used to ignore. The recommended route reads it first
    // (recommended/route.ts:689), so a caller that talks to both feed routes spells it that way here too - and on this
    // route that spelling meant no country filter at all. Measured live on d382e31b: search?countryCode=US returned
    // rows from EG, IL, IN and US, identical to the no-parameter answer, while search?country_code=US returned US only
    // and the recommended route answered US-only for either spelling. Every sibling parameter on this line already
    // takes both spellings (salaryMin/salary_min, sourceType/source_type, exp/experience); country was the one that did
    // not. The order is unchanged for the two names that already worked, so nothing that parses today parses
    // differently - `countryCode` is appended where it previously matched nothing.
    const countryCodeParam = searchParams.get("country_code") || searchParams.get("country") || searchParams.get("countryCode") || "";
    const levelParam = searchParams.get("level") || "";
    const jobTypeParam = searchParams.get("jobType") || "";
    const dateParam = searchParams.get("datePosted") || searchParams.get("date") || "";
    const workModelParam = searchParams.get("workModel") || "";
    const experienceParam = searchParams.get("experience") || searchParams.get("exp") || "";
    const salaryMinParam = searchParams.get("salaryMin") || searchParams.get("salary_min") || "";
    const sourceTypeParam = searchParams.get("sourceType") || searchParams.get("source_type") || "";
    const companyParam = searchParams.get("company") || "";
    const cursorParam = searchParams.get("cursor") || "";
    // `page` is an offset multiplier (see `from` below), so it has to stay an integer the offset can carry. Measured live
    // on 21 Dec: `page=999999999999999999999` made `from` a float (2.5e22) and the read answered a single row with
    // hasNextPage false - an answer nothing in the data supports. A page whose offset would not be a safe integer is past
    // anything this route can address, so it clamps to the last one that can be, where the honest answer is the empty page.
    const rawPage = parseInt(searchParams.get("page") || "1", 10);
    const page = Number.isFinite(rawPage)
      ? Math.min(Math.floor(Number.MAX_SAFE_INTEGER / MAX_API_PAGE_SIZE), Math.max(1, rawPage))
      : 1;
    const rawPageSize = parseInt(searchParams.get("pageSize") || "25", 10);
    // Server-side cap: 50 rows per page, whatever the client asks. A non-numeric value falls back to 25.
    const pageSize = Number.isFinite(rawPageSize) ? Math.min(MAX_API_PAGE_SIZE, Math.max(1, rawPageSize)) : 25;

    // Owner decision 5 Dec: location and salary withheld from guests and Free (flag OFF = unchanged payloads).
    const lockOn = lockLocationSalaryEnabled(getRuntimeEnv(LOCK_LOCATION_SALARY_FLAG, cfEnv));
    const tAfterCache = Date.now();

    const cleanQuery = isLegacy ? sanitizeSearchQuery(rawQuery) : sanitizeSearchQuery(rawQuery).slice(0, 100);
    const clientStartedAt = Date.now();
    const supabaseAdmin = getSupabaseAdminClient(cfEnv, true);
    debugMark(opts.debug, "t_client_created", Date.now() - clientStartedAt);

    const hasServiceKey = Boolean(
      getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) ||
      getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv)
    );
    const targetTable = hasServiceKey ? "jobs" : "jobs_public";
    const sponsorshipFilterOn = sponsorshipFilterActive(searchParams, process.env, targetTable);

    // Check optional Pro entitlement and user preferences via Bearer token
    let isPro = false;
    // Owner, 14 Dec: a token was presented and the entitlement read failed - that is "unknown", not Free. The body says
    // so and the card renders the honest state instead of telling a paying reader they are not Pro.
    let entitlementUnknown = false;
    let userId: string | null = null;
    // The reader's preferences row, read once here and handed to the answers builder below. It used to be read twice:
    // once for the eligibility filter and currency, then again inside loadDisplayScoreAnswers for the score inputs. Two
    // sequential round trips to the same table, in a request whose fixed per-reader cost (1853-2704ms at pageSize=1,
    // 1835-1843ms at pageSize=50, measured on ac2a81ec61c1) is what makes the signed-in feed slow.
    let prefsRow: any = null;
    let prefsUsableForScore = false;
    let preloadedAnswers: { row: any; resumeProfile?: any } | undefined;
    let userLocations: string[] = [];
    let userSalaryCurrency: string | undefined;
    // The floor's currency needs the saved value even when it is USD, and the country for when there is no saved value
    // at all (18 Dec). userSalaryCurrency above drops USD on purpose, because it is a display override.
    let userSalaryCurrencyRaw: string | undefined;
    let userCountryCode: string | undefined;
    let userEligibilityPref = true;

    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    const bearerToken = authHeader && authHeader.startsWith("Bearer ") ? authHeader.replace("Bearer ", "").trim() : "";
    // The reader is the bearer's user OR the user of the session cookie the browser is holding. This route used to know
    // only the bearer, so a request that carried the cookie alone was answered as a guest: isPro false, userId null,
    // "Verified Employer" and an empty salary on every row. Main, 20 Dec 2026, found it on a Pro account reading masked
    // rows from this endpoint while the page in the same session rendered real company names. The cookie is the
    // reader's own session, so reading it can only make this route see the person the page already sees - it does not
    // widen who may see what.
    if (hasServiceKey && (bearerToken || hasSessionCookie(req))) {
      try {
        const { data: { user } } = bearerToken
          ? await supabaseAdmin.auth.getUser(bearerToken)
          : { data: { user: await readCookieSessionUser() } };
        if (user) {
          userId = user.id;
          if (opts.debug) opts.debug.signedIn = true;

          // Entitlement, the preferences row and the resume profile are three independent reads about the same reader,
          // and they used to run one after another: entitlement, then preferences, then the resume inside the answers
          // builder. Running them together is the whole of this change. The search query itself stays where it is,
          // because its shape depends on the reader (eligibility, currency, salary floor, countries).
          const prefsSelect = "locations, eligibility_filter, salary_currency, country_code, roles, experience_level, "
            + "remote_preference, employment_types, categories, min_salary"
            + (preferredSkillsRankingOn(cfEnv) ? ", preferred_skills" : "");
          const step2On = isOnboardingStep2EnabledServer(cfEnv);
          // The resume read swallows its own failure, exactly as the answers builder did: it sits inside the builder's
          // try/catch today, so a throwing resume read has never been able to drop the reader to the safe preview and
          // must not start doing so now that it runs out here.
          const resumePromise = step2On
            ? loadResumeProfileForRanking(supabaseAdmin, user.id).catch(() => null)
            : Promise.resolve(null);
          // The preferences read is deliberately NOT settled on its own. Today a preferences read that rejects reaches
          // the catch below and marks the entitlement unknown, while one that resolves with an error object is
          // swallowed; running it inside this Promise.all keeps both of those behaviours exactly as they are.
          const [entitlement, prefsResult, resumeProfile] = await Promise.all([
            getServerEntitlement(user.id),
            supabaseAdmin
              .from("user_preferences")
              .select(prefsSelect)
              .eq("user_id", user.id)
              .maybeSingle(),
            resumePromise,
          ]);
          isPro = Boolean(entitlement?.isPro);
          const { data: prefs, error: prefsErr } = (prefsResult ?? {}) as { data: any; error: any };
          // Hand it over only when the read actually succeeded. A failed read must keep today's behaviour, where the
          // builder makes its own attempt, rather than being papered over with an empty row.
          prefsRow = prefs ?? null;
          prefsUsableForScore = !prefsErr && Boolean(prefs);
          // The resume travels with it, so the builder issues no read of its own. The key is present only when the
          // step-2 gate is on, which is the same condition the builder applies when it reads the profile itself.
          preloadedAnswers = prefsUsableForScore
            ? (step2On ? { row: prefsRow, resumeProfile: resumeProfile ?? null } : { row: prefsRow })
            : undefined;

          if (prefs) {
            userLocations = Array.isArray(prefs.locations) ? prefs.locations : [];
            userSalaryCurrency = (prefs.salary_currency && prefs.salary_currency.trim().toUpperCase() !== "USD")
              ? prefs.salary_currency.trim().toUpperCase()
              : undefined;
            userSalaryCurrencyRaw = (prefs.salary_currency || "").trim().toUpperCase() || undefined;
            userCountryCode = (prefs.country_code || "").trim().toUpperCase() || undefined;
            userEligibilityPref = prefs.eligibility_filter !== false;
          }
        }
      } catch (_authErr) {
        // Fall back to safe preview, and say the answer is unknown rather than a Free verdict: the request carried a
        // session, so "not Pro" is a claim about the reader that this path cannot make.
        isPro = false;
        entitlementUnknown = true;
      }
    }

    // Owner, 13 Dec 15:04: "login jaroori he" is enforced on the /jobs page (middleware PROTECTED_ROUTES), not here.
    // This route stays the guest-capable API it was: a request without a session still gets the masked body the paid-gating
    // matrix and the privacy identity matrix assert, so that owner policy keeps its coverage. A 401 here would make every
    // guest branch below unreachable and retire those suites.

    const eligibilityQueryParam = searchParams.get("eligibility");
    let isEligibilityActive = userEligibilityPref;
    if (eligibilityQueryParam === "off") {
      isEligibilityActive = false;
      if (userId) {
        // Persist opt-out to user_preferences
        try {
          await supabaseAdmin.from("user_preferences").update({ eligibility_filter: false }).eq("user_id", userId);
        } catch {}
      }
    } else if (eligibilityQueryParam === "on") {
      isEligibilityActive = true;
      if (userId) {
        // Persist opt-in to user_preferences
        try {
          await supabaseAdmin.from("user_preferences").update({ eligibility_filter: true }).eq("user_id", userId);
        } catch {}
      }
    }

    const preferredCurrency = searchParams.get("currency") || userSalaryCurrency || undefined;
    // A country the request names beats the saved locations. They used to narrow eligibility regardless, so a reader
    // who picked United States on the bar was still scoped to their saved India and got an empty list under a bar that
    // said US - the filter reported success while doing nothing. The saved row is untouched; it is simply not the
    // scope of a request that says which country it means.
    // Only when there is a saved scope to override: a request that names a country and has no saved locations behaves
    // exactly as it did, which is what keeps this a fix for the conflict rather than a change to eligibility.
    const explicitCountryScope = countryCodeParam && !/^(all|any)$/i.test(countryCodeParam.trim()) && userLocations.length > 0
      ? [countryCodeParam.trim()]
      : null;
    const normalizedUserCountries = normalizeUserCountries(explicitCountryScope ?? userLocations);

    // The non-Pro list mapper hardcodes company "Verified Employer" and logoUrl null, so it never reads the companies join: only Pro selects it.
    // description is selected server-side only, to derive the card's experience chip from the job's own text
    // (experienceFact). It is still never sent to a non-Pro client: the response sets description: "".
    // Pro asks for the columns its payload reads instead of `*` (src/lib/jobs/proSearchSelect.ts derives the list from
    // the reads, not from the table). The list is a guess about the schema in exactly one direction: a column it names
    // that `jobs` does not have answers Postgres 42703, and the ladder below retries once with PRO_SELECT_STAR, so a
    // wrong name costs one extra query and a warning rather than a blank field or a broken feed for every Pro reader.
    let proSelectFellBack = false;
    const proSelect = () => (proSelectFellBack ? PRO_SELECT_STAR : PRO_SELECT);
    const selectColumns = (isPro && hasServiceKey)
      ? proSelect()
      : hasServiceKey
      ? "id, title, company, location, category, remote, remote_scope, remote_eligibility, country_code, country, job_type, verified, posted_at, created_at, first_seen_at, salary_min, salary_max, currency, salary_period, salary_text, source_type, source, company_id, role_category, top_keywords, is_remote, description"
      : "id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type, verified, posted_at, created_at, first_seen_at, role_category, top_keywords, is_remote";

    // preloaded: the row read above, so the builder issues no user_preferences read of its own. The builder's contract
    // says that row must carry the display columns plus preferred_skills; prefsSelect above is exactly that union, and
    // prefsUsableForScore is false whenever the read failed or found nothing, which keeps the old path intact.
    const displayAnswers = await loadDisplayScoreAnswers(supabaseAdmin, userId, cfEnv, preloadedAnswers);
    // One reference instant per response: every score and revision below is computed at it.
    const scoredAt = Date.now();
    const idParam = searchParams.get("id");
    // A bounded batch read for the tracker: one request for the rows it tracks instead of one request per row
    // (src/components/tracker/TrackerPageInner.tsx used to fan out up to 60 single-id reads on every load).
    const idsParam = searchParams.get("ids");
    if (idParam || idsParam) {
      const requestedIds = idParam
        ? [idParam]
        : String(idsParam).split(",").map((value) => value.trim()).filter(Boolean);
      if (requestedIds.length > MAX_BATCH_IDS) {
        // The cap travels in the message, not as a second field: an error body is { error } plus the sanctioned
        // extras (docs/error-shape.md), and a caller still learns both numbers it needs to correct itself.
        return NextResponse.json(
          { error: `too many ids: ${requestedIds.length} sent, the maximum is ${MAX_BATCH_IDS}` },
          { status: 400 }
        );
      }
      const cleanIds = requestedIds.map((value) => sanitizeSearchQuery(value).trim());
      // An id that is not a UUID cannot name a row: jobs.id is a uuid column, so asking the database for one is a query
      // error, and this path answered that error as 503 "degraded" (measured 17 Dec on build bf6a53a0d144:
      // /api/jobs/search?id=not-a-uuid, 503 in 3.1s). A 503 tells the page to try again, so a reader who arrived with a
      // truncated or hand-edited link sat in a retry loop for a job that cannot exist. Answer the definitive marker
      // instead - the same shape the route already uses for an id it read and did not find.
      if (cleanIds.some((candidate) => !UUID_REGEX.test(candidate))) {
        // A single malformed id is a job that cannot exist, which the page already knows how to show. A malformed
        // member of a batch is a broken request, so it is refused rather than silently dropped.
        if (!idParam) return NextResponse.json({ error: "ids must be job UUIDs" }, { status: 400 });
        return NextResponse.json({
          jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null,
          jobLookup: "not-found",
        });
      }
      // description is read server-side for the experience chip and never returned (the response sets description: "").
      const singleColumns = (isPro && hasServiceKey)
        ? "*, companies(name, logo_url, category, industry, canonical_domain, domain)"
        : hasServiceKey
        ? "id, title, company, location, category, remote, remote_scope, remote_eligibility, country_code, country, job_type, verified, posted_at, created_at, first_seen_at, salary_min, salary_max, currency, salary_period, salary_text, status, is_active, company_id, companies(name, logo_url), role_category, top_keywords, is_remote, description, skills"
        : "id, title, location, category, remote, remote_scope, remote_eligibility, country_code, job_type, verified, posted_at, created_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote";

      const { data: rawRows, error: singleError } = await (supabaseAdmin
        .from(targetTable)
        .select(singleColumns as any).or(VISIBLE_SOURCE_FILTER) as any)
        .in("id", cleanIds);

      if (singleError) {
        log.error("single query error", { error: singleError.message || singleError });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503 }
        );
      }

      // The posting body lives in job_descriptions.description_text; jobs.description is empty for almost every row
      // (measured 14 Dec: 60 of 60 newest rows). One read for this id, the same pair the pro route uses, so the score
      // and the payload read the text the pro route reads. Pro only: a non-Pro payload masks description to "" by
      // design, so reading 60KB of text for that reader buys nothing and costs a round trip on the majority of search
      // traffic (owner, 14 Dec: gate the read on the same entitlement that decides the masking).
      // Owner, 15 Dec: the score is computed over the posting's skills and text for every signed-in reader, so the
      // detail read has to fetch the same columns the feed fetched, or the card and the detail disagree about one job.
      // A reader with a parsed resume gets the description read too (the feed already selects it for them); the payload
      // still masks both, so nothing paid is displayed.
      const readsScoreInputs = isPro || Boolean(displayAnswers?.resumeProfile);
      const rowsRead = (rawRows || []) as any[];
      if (rowsRead.length > 0 && readsScoreInputs) {
        const descMap = await withDbTiming(loadJobDescriptionsMap(supabaseAdmin, rowsRead.map((row) => row.id)));
        for (const row of rowsRead) row.description = resolveDescription(row.description, descMap.get(row.id));
      }

      if (rowsRead.length === 0) {
        // A definitive answer when the route can give one. With the service key this reads the base jobs table
        // (targetTable === "jobs"), so "no row" means the job does not exist for any reader: inactive and expired
        // rows live in that table, and the client's own fallback queries cannot see them anyway (anon holds no grant
        // on public.jobs). Without the key the read is the jobs_public view, which filters to active rows, so an
        // empty answer there may still be an inactive job and the marker stays null.
        return NextResponse.json({
          jobs: [], totalCount: 0, hasNextPage: false, hasMore: false, nextCursor: null,
          // The marker is a statement about one id. A batch that found none of its ids answers an empty list.
          jobLookup: idParam && hasServiceKey ? "not-found" : null,
        });
      }

      // One HMAC read for every company on the page rather than one per row: the single-id path did one, and a batch
      // of 60 would otherwise do 60.
      let groupIdsByCompany = new Map<string, string>();
      if (!isPro) {
        try {
          const companyIds = Array.from(new Set(rowsRead.map((row) => row.company_id).filter(Boolean))) as string[];
          groupIdsByCompany = companyIds.length > 0
            ? await buildCompanyGroupIdMap(companyIds, getRuntimeEnv(COMPANY_GROUP_SECRET_ENV, cfEnv))
            : new Map<string, string>();
        } catch (groupErr: any) {
          log.error("company group secret unavailable; refusing non-Pro response", { error: groupErr?.message || String(groupErr) });
          return NextResponse.json(
            { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
            { status: 503 }
          );
        }
      }
      const jobsOut: any[] = [];
      for (const jobRow of rowsRead) {

      // Non-Pro responses never carry the real company_id: they get an opaque keyed hash instead (fails closed).
      const singleGroupId: string | null = !isPro && jobRow.company_id ? groupIdsByCompany.get(jobRow.company_id) ?? null : null;

      const isInactive = Boolean(jobRow.is_active === false || jobRow.status === "expired" || jobRow.status === "closed");
      const resolvedLogo = jobRow.logo_url || jobRow.logoUrl || jobRow.companies?.logo_url || null;
      const originalSalary = formatSalaryUnlessUnknown(jobRow.salary_min, jobRow.salary_max, jobRow.currency, jobRow.salary_period) || jobRow.salary_text || null;
      const displaySalary = preferredCurrency
        ? (formatSalaryUnlessUnknown(jobRow.salary_min, jobRow.salary_max, jobRow.currency, jobRow.salary_period, { displayCurrency: preferredCurrency }) || jobRow.salary_text || null)
        : originalSalary;

      // Stored top_keywords are derived from the locked description: non-Pro gets title-only keywords.
      const singleTopKeywords = isPro && Array.isArray(jobRow.top_keywords) && jobRow.top_keywords.length > 0
        ? jobRow.top_keywords.slice(0, 8)
        : extractTopKeywords(
            jobRow.title,
            isPro && !isInactive ? jobRow.description : null,
            isPro && !isInactive ? jobRow.skills : null,
            8
          );
      const singleRoleCategory =
        jobRow.role_category || detectRoleCategory(jobRow.title, jobRow.category, isPro ? jobRow.skills : null);
      // The company's industry (the sector axis). No heuristic fallback: unlike category, there is no
      // name-based detector for 24 sectors, and a guess here would be shown to the reader as fact.
      const singleCompanyIndustry = isPro && !isInactive ? (jobRow.companies?.industry ?? null) : null;
      const singleCompanyCategory =
        isPro && !isInactive
          ? (jobRow.companies?.category ||
             detectCompanyCategory(
               jobRow.company || jobRow.companies?.name,
               jobRow.company_slug,
               jobRow.companies?.canonical_domain || jobRow.companies?.domain,
               jobRow.country_code
             ))
          : null;

      const singleDomain =
        jobRow.canonical_domain ||
        jobRow.companies?.canonical_domain ||
        jobRow.companies?.domain ||
        null;

      const withholdPay = withholdsSalary({ isInactive, isPro, userId });

      const formatted = {
        id: jobRow.id,
        title: jobRow.title || "Untitled Position",
        company: isPro && !isInactive ? (jobRow.company || "") : "Verified Employer",
        ...(isPro
          ? { companyId: jobRow.company_id || null, company_id: jobRow.company_id || null }
          : { companyGroupId: singleGroupId }),
        location: jobRow.location || (jobRow.remote ? "Remote (Worldwide)" : "Remote"),
        category: jobRow.category || "other",
        role_category: singleRoleCategory,
        company_category: singleCompanyCategory,
        company_industry: singleCompanyIndustry,
        ...(isPro && !isInactive ? {
          company_domain: singleDomain,
          canonical_domain: singleDomain,
          domain: singleDomain,
        } : {}),
        top_keywords: singleTopKeywords,
        remote: Boolean(jobRow.remote),
        is_remote: Boolean(jobRow.is_remote ?? jobRow.remote),
        remoteScope: jobRow.remote_scope || undefined,
        remoteEligibility: jobRow.remote_eligibility || undefined,
        country: displayCountry(jobRow.country_code, jobRow.country),
        type: wireJobType(jobRow.job_type),
        directSource: Boolean(jobRow.verified),
        applyUrl: isInactive || !isPro ? "" : (jobRow.apply_url || ""),
        applyDestination: classifyApplyDestination(isInactive || !isPro ? "" : (jobRow.apply_url || "")),
        // One derivation for all three fields (see salaryWithhold.ts): a guest or an inactive row withholds the pay,
        // and salary, salary_display and salary_original must agree about it.
        salary: withholdPay ? "" : (displaySalary || originalSalary || ""),
        salary_display: withholdPay ? null : displaySalary,
        salary_original: withholdPay ? null : originalSalary,
        description: isInactive || !isPro ? "" : (jobRow.description || ""),
        // The card's experience chip: one derivation, from the full text the server just read.
        experience: experienceFact(jobRow),
        sponsorLikely: jobRow.work_authorization_requirements?.sponsorship?.status === "stated_yes",
        applicantCount: typeof jobRow.applicant_count === "number" ? jobRow.applicant_count : undefined,
        // 21 Dec 2026 (#3068): the revision hashes the inputs a score was computed from, so a row served with no score
        // carries none. This is the search lane's half of the same rule the recommended route follows - a guest was
        // carrying "14.f.7dd2f948.a-none" next to a null score, which is the shape that makes "revision present"
        // unreadable as evidence for which case a read was in.
        scoreRevision:
          (isPro || userId) && sharedDisplayScore(jobRow, displayAnswers, isPro, scoredAt) !== null
            ? scoreInputRevision(jobRow, isPro, scoredAt, displayAnswers)
            : null,
        // Numeric score is paid-only (owner, 24 Nov): never sent to guest/Free.
        // Signed-in Free: score from non-paid inputs only (owner, 28 Nov). Guests stay null.
        matchScore: (isPro || userId) ? sharedDisplayScore(jobRow, displayAnswers, isPro, scoredAt) : null,
        matchBreakdown: (isPro || userId) ? sharedDisplayBreakdown(jobRow, displayAnswers, isPro, scoredAt) : null,
        skills: isPro ? (jobRow.skills || []) : [],
        postedAt: jobRow.posted_at || jobRow.created_at,
        firstSeenAt: jobRow.first_seen_at ?? null,
        isExpired: isInactive,
        status: isInactive ? "expired" : (jobRow.status || "active"),
        companyDomain: (isPro && !isInactive) ? (jobRow.companies?.domain || null) : null,
        companyLogoUrl: (isPro && !isInactive) ? (jobRow.companies?.logo_url || null) : null,
        logoUrl: (isPro && !isInactive) ? resolvedLogo : null,
        logo_url: (isPro && !isInactive) ? resolvedLogo : null,
      };

        jobsOut.push(withLockedFields(formatted, lockOn, isPro));
      }

      return NextResponse.json({
        jobs: jobsOut,
        totalCount: jobsOut.length,
        hasNextPage: false,
        hasMore: false,
        nextCursor: null,
        appliedEligibility: null,
        // The single-id marker keeps its meaning. A batch answers an empty list without it: it named a set, and
        // "none of these exist" is the list being empty, not a property of one id.
        ...(idParam && jobsOut.length === 0 ? { jobLookup: hasServiceKey ? "not-found" : null } : {}),
      });
    }

    // Level and Experience that exclude each other (e.g. level=senior with experience 3-5) can never match a row:
    // answer the empty page now instead of waiting for the database to find nothing.
    if (isContradictoryLevelExperience(levelParam, experienceParam)) {
      return NextResponse.json({
        ...occupationSearchFields([], getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),
        totalCount: 0, totalCountScope: "matched", nextCursor: null, hasNextPage: false, hasMore: false,
        page, pageSize, isPro: Boolean(isPro && hasServiceKey), appliedEligibility: null,
      });
    }

    // A search term naming a level the facet excludes is the same kind of contradiction: "Senior Software Engineer"
    // with level=entry has no row that satisfies both. Answer the empty page and say which conflict emptied it, rather
    // than serving the rows that satisfied only the level half.
    if (isContradictoryLevelSearch(levelParam, rawQuery)) {
      return NextResponse.json({
        ...occupationSearchFields([], getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),
        totalCount: 0, totalCountScope: "matched", nextCursor: null, hasNextPage: false, hasMore: false,
        page, pageSize, isPro: Boolean(isPro && hasServiceKey), appliedEligibility: null,
        emptyReason: "level-search-conflict",
      });
    }

    // Saved feed constraints (Preferences sheet). Company ones need jobs.company: fail rather than broaden.
    const feedConstraints = feedConstraintsFromParams(searchParams);
    // Owner, 6 Dec: include-company (like the company filter) unmasks a locked employer, so it is paid-only.
    // For guests and Free the server drops it and the UI shows a lock. COMPANY_FILTER_REQUIRES_PRO is the one
    // gate both routes and both clients read, and it is ON: do not read this branch as dead code.
    if (!companyFilterAllowed(isPro)) feedConstraints.includedCompanies = [];
    if (companyConstraintsActive(feedConstraints) && !hasServiceKey) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }

    const requiredYears = requiredYearsFromParams(searchParams);
    // Experience bands (multi-select) as a years-overlap predicate. Flag OFF: param ignored. Same prerequisites as yearsMin/yearsMax.
    const yearsBandsExpr = experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))
      ? yearsBandsOrExpression(parseYearsBands(searchParams.get(YEARS_BANDS_PARAM)))
      : null;
    if (yearsBandsExpr && !hasServiceKey) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }
    // Job Function v2: multi-select, resolved slugs, whole-word short hints. Flag OFF: the old single-slug branches below.
    if (isRequiredYearsRangeActive(requiredYears) && !hasServiceKey) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }

    // Preference exclusions (owner 9 Dec): clearance / citizen-only / IC-vs-manager / staffing agencies, applied as
    // SQL filters before paging so counts and cursors stay exact. Unknown/unclear rows stay visible. Flag OFF: params
    // ignored. Requires the service key (jobs_public lacks the columns), same as the other saved-constraint filters.
    const prefExclusionsRaw =
      getRuntimeEnv(PREFERENCE_EXCLUSIONS_FLAG, cfEnv) === "true" && hasServiceKey
        ? parsePreferenceExclusionParams(searchParams)
        : {};
    // Clearance/citizen read jobs.work_authorization_requirements (20261204e, owner-applied). While the column is
    // missing those two exclusions degrade to no-ops - never an error (QA2 r397). Title/staffing are unaffected.
    const prefExclusions = await resolvePreferenceExclusionsForQuery(supabaseAdmin, prefExclusionsRaw);

    const excludedParse = parseExcludedSkillParams(searchParams);
    if (!excludedParse.ok) {
      return NextResponse.json({ ok: false, error: "Invalid excluded skills" }, { status: 400 });
    }
    // Owner 9 Dec: until the service key + owner readiness flag are in place the saved excluded skills are IGNORED
    // (never a 503): a saved preference must not degrade anyone's feed. Same rule as industries below.
    // PARTIAL REVERT of #2299, search route only (owner 14 Dec, live measurement at ef04af16): this route answers
    // 500 for any excludedSkills value while the recommended route answers 200 on the same param. Its in-memory
    // exclusion path has never run cleanly in production - with the flag on it died at a packaging error, with the
    // flag off the keys were empty and the path was skipped - so the ungated version throws on something the local
    // tests' mocked env does not reproduce. Restoring the gate returns this route to inert: no filter, but no error
    // card for a reader who saved an exclusion. The flag-gates-the-RPC-not-the-filter rule still holds on the
    // recommended route, where it is proven; the search route gets it back once the throw is fixed with a test that
    // reproduces it under production-shaped env.
    // Owner, 15 Dec: the flag decides whether the database RPC may run, and this route does not use that RPC at all -
    // it filters the rows it already fetched. Gating the KEYS on it made a saved exclusion silently inert in
    // production (measured 14 Dec: excluding ["Python"] returned the same 25 ids as no exclusion, three of them
    // carrying Python). The keys are kept whenever the request can be filtered at all.
    // 15 Dec, live on build a0b9b090e628: the ungated version answers 500 for ANY excludedSkills value - a nonsense
    // skill as much as a real one - while the same request without the param answers 200. That is the ef04af16 throw
    // again, and the per-row fail-open wrapper does not catch it, so it is not in the filter: it is somewhere else
    // that only runs when the keys are non-empty. Until that is identified, the gate is back and the route is inert
    // for a saved exclusion, which is a wrong list but not an error card. The wrapper stays: when the gate is lifted
    // again the filter still cannot 500 on a row.
    const excludedSkillKeys =
      hasServiceKey && excludedSkillsRpcReady(getRuntimeEnv("CM_EXCLUDED_SKILLS_RPC", cfEnv)) ? excludedParse.keys : [];
    // The throw that made this route answer 500 for any excludedSkills value on 14 Dec (ef04af16) was never
    // reproduced, and a filter must never turn a feed into an error card. So the exclusion runs behind this wrapper:
    // if it throws on a row shape we have not seen, the row is kept and the route still answers.
    let exclusionFilterThrew = false;
    const excludesSkill = (row: any): boolean => {
      if (excludedSkillKeys.length === 0) return false;
      try {
        return jobHasAnySkill(row?.skills, excludedSkillKeys);
      } catch (error) {
        if (!exclusionFilterThrew) {
          exclusionFilterThrew = true;
          log.warn("Skill exclusion threw on a row; keeping the row rather than failing the request", { error: String(error) });
        }
        return false;
      }
    };
    // Excluded skills are applied to the rows this route already fetched, never by swapping the base relation for
    // the jobs_without_excluded_skills RPC. Owner report 13 Dec, measured live on an onboarded Free account: the
    // RPC read answered 3.6-4.4 s for 25 rows against ~0.3 s for the same read on the table, because PostgREST wraps
    // a set-returning function in a LATERAL and the ordered, limited outer query can no longer be pushed into it
    // (pg_stat_statements: 110 calls, 3,127 ms mean, 12,573 ms max). The windowed page loop below then starved on
    // that latency and served a partial page: with excludedSkills=["zzzznotaskill"], a set that matches nothing,
    // the route answered 1 job in 11.5 s where no exclusion answered 8 jobs in 4.9 s. Same rule as the recommended
    // route (route.ts:520-523 there): keep the table relation, carry `skills`, filter in memory.
    const needsSkillsForExclusion = excludedSkillKeys.length > 0;
    // A filtered page can come back short, so the read asks for this many extra rows. The windowed branch below
    // fills a page from successive windows and needs no slack; this is for the single-read branches.
    const EXCLUSION_OVERFETCH_ROWS = 100;
    // The displayed score reads the posting's skills (src/lib/jobs/displayScore.ts: the paywall is the skills list, not
    // the arithmetic), and the by-id path selects them. This list did not, unless a skill exclusion happened to need
    // them, so the same job scored one number on the card and another in the detail and the Tracker. Measured on build
    // c415ad595fc4 as a Free reader with a parsed resume: 13 of 50 rows disagreed between the feed and the by-id answer
    // in the same minute, with an identical matchBreakdown on both - the tiles were equal because the breakdown still
    // strips paid inputs, while the number was computed over the skills one path had and the other did not.
    // A reader whose card prints a number is a reader whose score reads skills, so the read asks for them.
    // The exact predicate the score itself uses (src/lib/jobs/displayScore.ts: sharedRawScore returns null without
    // resume signals), not a looser "a resume row exists": a parsed-but-empty profile prints no number, so it must not
    // pay for the column.
    const scoreReadsSkills = hasResumeSignals(displayAnswers?.resumeProfile);
    // Read per query rather than once, so the 42703 fallback can swap the Pro list for `*` on the retry.
    const selectColumnsWithSkills = () => {
      const base = isPro && hasServiceKey ? proSelect() : selectColumns;
      return (needsSkillsForExclusion || scoreReadsSkills) && !base.includes("skills") ? `${base}, skills` : base;
    };

    // Industry include/exclude (the 24-sector axis over companies.industry) and company type include/exclude (the
    // four-bucket axis over companies.category): decided in the database before paging, by one RPC that takes both.
    // While the owner flag / gate / service key is not ready the saved params are IGNORED (never a 503): a saved
    // filter must not degrade anyone's feed, and the sheet already says it is "saved, not applied". Excluded skills
    // is a second relation RPC and cannot be combined with this one, so the pair fails closed (retryable).
    const industryParse = parseIndustryParams(searchParams);
    if (!industryParse.ok) {
      return NextResponse.json({ ok: false, error: "Invalid industries" }, { status: 400 });
    }
    const companyTypeParse = parseCompanyTypeParams(searchParams);
    if (!companyTypeParse.ok) {
      return NextResponse.json({ ok: false, error: "Invalid company types" }, { status: 400 });
    }
    const industryReady = hasServiceKey && industryFilterRpcReady(getRuntimeEnv("CM_INDUSTRY_FILTER_RPC", cfEnv));
    const companyTypeReady = hasServiceKey && companyTypeFilterRpcReady(getRuntimeEnv("CM_COMPANY_TYPE_FILTER_RPC", cfEnv));
    const industryInclude = industryReady ? industryParse.include : [];
    const industryExclude = industryReady ? industryParse.exclude : [];
    const companyTypesInclude = companyTypeReady ? companyTypeParse.include : [];
    const companyTypesExclude = companyTypeReady ? companyTypeParse.exclude : [];
    const industryActive = industryInclude.length > 0 || industryExclude.length > 0 || companyTypesInclude.length > 0 || companyTypesExclude.length > 0;
    if (industryActive && excludedSkillKeys.length > 0) {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }

    // Job function section/pill filter (Jobright taxonomy). Parsed here so the degraded answer is decided before any
    // query is built: the relation function replaces the query source, and it cannot share that slot with the industry
    // function. Answering degraded is the same shape the industry filter already uses when it cannot compose, and it
    // is better than dropping one of the two filters silently.
    const jobFunctionArgs = jobFunctionFilterArgs({
      category: searchParams.get(JOB_FUNCTION_CATEGORY_PARAM),
      section: searchParams.get(JOB_FUNCTION_SECTION_PARAM),
      pill: searchParams.get(JOB_FUNCTION_PILL_PARAM),
    });
    const jobFunctionFlagOn = jobFunctionPillFilterEnabled(getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, cfEnv));
    // The args a reader may actually use: a guest gets null here, explicitly, because jobs_public has no
    // job_function columns and a passed-through pill would answer an unfiltered feed that looks filtered.
    const jobFunctionArgsForQuery = jobFunctionArgsForReader({ args: jobFunctionArgs, hasServiceKey });
    const jobFunctionFilter = jobFunctionFilterServable({
      flagOn: jobFunctionFlagOn,
      hasServiceKey,
      args: jobFunctionArgsForQuery,
      industryActive,
    });
    if (jobFunctionFlagOn && jobFunctionArgs && jobFunctionFilter.reason === "industry-conflict") {
      return NextResponse.json(
        { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
        { status: 503 }
      );
    }
    const jobFunctionRelation = jobFunctionFilter.servable && jobFunctionArgsForQuery ? jobFunctionArgsForQuery : null;

    const hasActiveFilter = Boolean(
      industryActive ||
      hasFeedConstraints(feedConstraints) ||
      isRequiredYearsRangeActive(requiredYears) ||
      Boolean(yearsBandsExpr) ||
      excludedSkillKeys.length > 0 ||
      (category && category !== "all") ||
      remoteOnly ||
      (countryCodeParam && countryCodeParam.trim() && countryCodeParam.toLowerCase() !== "all") ||
      (locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all") ||
      (jobTypeParam && jobTypeParam.trim() && jobTypeParam.toLowerCase() !== "all") ||
      isExperienceLevelFilterActive(levelParam) ||
      (workModelParam && workModelParam.trim() && workModelParam.toLowerCase() !== "all") ||
      (dateParam && dateParam.trim() && dateParam.toLowerCase() !== "all") ||
      (companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") ||
      (salaryMinParam && parseInt(salaryMinParam, 10) > 0) ||
      (sourceTypeParam && sourceTypeParam.trim() && sourceTypeParam.toLowerCase() !== "all") ||
      (experienceParam && experienceParam.trim() && experienceParam.toLowerCase() !== "all" && experienceParam.toLowerCase() !== "all experience") ||
      cleanQuery
    );

    const from = (page - 1) * pageSize;
    const to = from + pageSize - 1;

    // The filter-bar values as one object, so the relaxation ladder can hand the SAME builder a set with one filter
    // cleared without a second query builder existing (owner, 13 Dec). Strict unless a rung is being read.
    const strictFilterBar = {
      category, remoteOnly, countryCode: countryCodeParam, location: locationParam, jobType: jobTypeParam,
      level: levelParam, experience: experienceParam, workModel: workModelParam, date: dateParam, salaryMin: salaryMinParam,
    };
    type FilterBar = typeof strictFilterBar;
    // The salary floor is hard (owner, 13 Dec): it is not a rung, so no widened query drops it. The only way past it is
    // the reader asking, `belowFloor=1`, and the rows that answer that ask are marked like any other widened row.
    const salaryFloorActive = Boolean(salaryMinParam && parseInt(salaryMinParam, 10) > 0);
    const belowFloor = salaryFloorActive && belowFloorRequested(searchParams.get(BELOW_FLOOR_PARAM));
    if (belowFloor) strictFilterBar.salaryMin = "";
    let filterBar: FilterBar = strictFilterBar;
    // One question for every place this route has to apply the location authority: the scan below, and the single guard
    // before the payload is built. The clause is a prefilter, not the answer (see locationFilter.ts). It reads
    // `filterBar` at the moment it is asked, because a relaxed rung may clear the place - a flag computed before the
    // ladder would say "filter on" for a page the ladder deliberately widened.
    const locationFilterActive = () => Boolean(filterBar.location && filterBar.location.trim() && filterBar.location.toLowerCase() !== "all");

    // Keyset cursor decoding
    const cursor = decodeCursor(cursorParam);
    const isEligibilityFilterActive = Boolean(isEligibilityActive && normalizedUserCountries.codes.length > 0);
    // A keyword search ORs unindexed substring branches, so an exact count scans every row and runs into the
    // 15s statement timeout (then re-runs). Keyword searches take the planner estimate; the page itself is still exact.
    const estimatedCountFlagOn = searchEstimatedCountEnabled(getRuntimeEnv(SEARCH_ESTIMATED_COUNT_FLAG, cfEnv));
    const hasUnindexedFilter = Boolean(
      (jobTypeParam && jobTypeParam.trim() && jobTypeParam.toLowerCase() !== "all") ||
      (workModelParam && workModelParam.trim() && workModelParam.toLowerCase() !== "all") ||
      (locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all") ||
      (companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") ||
      (sourceTypeParam && sourceTypeParam.trim() && sourceTypeParam.toLowerCase() !== "all") ||
      (experienceParam && experienceParam.trim() && experienceParam.toLowerCase() !== "all" && experienceParam.toLowerCase() !== "all experience") ||
      isRequiredYearsRangeActive(requiredYears) ||
      Boolean(yearsBandsExpr) ||
      industryActive ||
      excludedSkillKeys.length > 0
    );
    // FEED_NO_COUNT: no count is requested at all, and totalCount is answered as null rather than 0.
    const feedNoCount = feedNoCountEnabled();
    const initialCountMode: "exact" | "estimated" | null = feedNoCount ? null : searchCountMode(
      { hasActiveFilter, eligibilityActive: isEligibilityFilterActive, hasQuery: Boolean(cleanQuery), hasUnindexedFilter },
      estimatedCountFlagOn
    );
    // fetch 1 extra to determine hasNextPage, plus slack when rows can be dropped after the read
    const fetchLimit = pageSize + 1 + (needsSkillsForExclusion ? EXCLUSION_OVERFETCH_ROWS : 0);
    const isMultiWord = cleanQuery && cleanQuery.includes(" ");

    const sortByParam = searchParams.get("sortBy") || "match";
    // Only the match sort leads with verified, so only its cursor carries that key.
    // Timeout-only fallback (guest/Free list path): set when the verified-first query hit a statement timeout (57014) and the
    // query is re-issued in plain date order. Never set on a normal search, so normal ordering and cursors are unchanged.
    let verifiedOrderDropped = false;
    // Statement-timeout ladder: the number of days the retry window used, or null when no retry happened.
    let windowDaysApplied: number | null = null;
    // Set when the windowed branch ran out of budget with rows already accumulated: the page is real rows from the
    // reader's own filter, cut short. It answers as a short page with a cursor, never as an empty failure (17 Dec).
    let budgetCutPage = false;
    // The scan's own deadline and signal, captured so the relaxation ladder below runs under the SAME budget as the scan
    // instead of a fresh one (18 Dec). A rung clears the reader's location filter at the deep anchor, which is exactly
    // where the unfiltered read costs seconds, and the only bound was a between-rungs check that a single query never
    // returns to.
    let scanDeadlineAt: number | null = null;
    let scanAbortSignal: AbortSignal | undefined;
    // Set when a rung or the tail was dropped because the scan's budget was spent. A short page from that is not the end
    // of the feed, and hasNextPage has to say so.
    let ladderBudgetDropped = false;
    // The last raw row the scan read, kept for one reason: a page whose rows were all filtered out can still carry a real
    // position to continue from, and the cursor for it is this row. Without it a dropped rung would either end the walk or
    // claim a next page with no cursor to ask for (18 Dec).
    let scanLastRawCursor: { posted_at: string | null; id: string | number; verified?: boolean | null } | null = null;
    const ladderBudgetLeftMs = () =>
      scanDeadlineAt !== null
        ? scanDeadlineAt - Date.now()
        : typeof opts.handlerDeadlineAt === "number"
          ? opts.handlerDeadlineAt - Date.now() - SEARCH_SEND_RESERVE_MS
          : Number.POSITIVE_INFINITY;
    /**
     * A ladder query - one rung, or the tail - under the scan's abort signal and whatever is left of the scan's budget.
     * No timeout number of its own: a second number to tune is how this went wrong. If the budget is spent the query is
     * not attempted at all, and a query that does not answer in the time left is abandoned rather than awaited, because an
     * abort cancels the request but does not necessarily settle the promise waiting on it.
     */
    const boundedLadderQuery = async (q: any, label: string): Promise<{ ok: boolean; value?: any }> => {
      const left = ladderBudgetLeftMs();
      if (left <= 0) {
        debugMark(opts.debug, `${label}_skipped_budget`);
        return { ok: false };
      }
      const withSignal = scanAbortSignal && typeof q?.abortSignal === "function" ? q.abortSignal(scanAbortSignal) : q;
      const settled = Promise.resolve(withSignal);
      settled.catch(() => undefined);
      debugMark(opts.debug, `${label}_issued`);
      const started = Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const raced = await Promise.race([
          settled.then((value: any) => ({ kind: "settled" as const, value })),
          new Promise<{ kind: "timeout" }>((resolve) => { timer = setTimeout(() => resolve({ kind: "timeout" }), left); }),
        ]);
        if (raced.kind === "timeout") {
          debugMark(opts.debug, `${label}_unresolved`);
          return { ok: false };
        }
        debugMark(opts.debug, `${label}_resolved`, Date.now() - started);
        return { ok: true, value: raced.value };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    // A page the handler's own deadline cut short, as opposed to the scan's budget (18 Dec). Separate because the two
    // mean different things to a reader and to whoever reads the header: the budget ran out inside the scan, the
    // deadline ran out around the whole request.
    let deadlineCutPage = false;
    const matchLeadsWithVerified = () => sortByParam === "match" && !verifiedOrderDropped;
    // The cursor says which order minted it, not only where it stops (22 Dec). `verified: null` used to stand for two
    // different things - "this row's verified is NULL" and "this page was in date order" - and a rung cursor, which
    // always carries a third element, was read as the first. A date-ordered page then handed the next hop a null-verified
    // anchor, that hop ran the verified-first query, and the null arm of keysetAfterFilter admits every row, so the anchor
    // was lost and page one came back again. Measured live on 17c12e6c, `location=Kohima`: page 1's cursor pointed at
    // 17:06:59 and hop 2 served the same 25 rows, row for row, while the unfiltered walk was clean. `dateOrder` is that
    // statement made explicitly, and a date-ordered page with no rung still mints the same 2-part cursor it always did.
    const cursorKeyOpts = (r: { verified?: boolean | null }) => (matchLeadsWithVerified() ? { verified: r.verified ?? null } : { dateOrder: true });
    // Stable pagination (#1147 decision), flag OFF by default: OFF leaves every key and query below unchanged.
    const stableEnv = { [STABLE_SEARCH_FLAG]: getRuntimeEnv(STABLE_SEARCH_FLAG, cfEnv), [FEED_SESSION_SECRET_ENV]: getRuntimeEnv(FEED_SESSION_SECRET_ENV, cfEnv) };
    const stableOn = isFlagEnabled(STABLE_SEARCH_FLAG, stableEnv);
    const cursorTs = (v: string | null | undefined) => cursorPostedAt(v, stableOn) as string | null | undefined;
    const sessionKey = isMultiWord ? null : sessionSecret(stableEnv, FEED_SESSION_SECRET_ENV);
    const binding = sessionKey ? searchBinding(searchParams, userId, isPro ? "pro" : userId ? "free" : "guest", pageSize) : null;

    let ftsDisabled = false;
    let relatedAppended = false;
    // Which of the four query shapes below actually ran. Only read by the ?diag=1 line further down, which exists so a
    // feed anomaly can be pinned from one load instead of from guesswork.
    let queryShape = "unset";

    const buildSearchQuery = (
      countMode: "exact" | "estimated" | null,
      activeCursor?: { posted_at: string | null; id: string | number } | null,
      activeFrom?: number,
      activeLimit?: number,
      selectOverride?: string,
      titleOnlyOr?: string,
      postedAfter?: string | null,
      // Rows to skip BELOW an anchor. Only a page-number request passes one (the ladder's continuation from the strict
      // set's last row); every cursor read leaves it at 0 and keeps its plain limit, because its anchor has already
      // advanced the position.
      anchorOffset = 0
    ) => {
      const relationRpc = industryActive || Boolean(jobFunctionRelation);
      let query = (industryActive
        ? (supabaseAdmin as any).rpc(
            INDUSTRY_FILTER_RPC,
            { p_include: industryInclude, p_exclude: industryExclude, p_type_include: companyTypesInclude, p_type_exclude: companyTypesExclude },
            countMode ? { count: countMode } : undefined
          )
        : jobFunctionRelation
          ? (supabaseAdmin as any).rpc(
              JOB_FUNCTION_FILTER_RPC,
              jobFunctionRelation,
              countMode ? { count: countMode } : undefined
            )
          : supabaseAdmin.from(targetTable))
        .select(selectOverride ?? selectColumnsWithSkills(), countMode && !relationRpc ? { count: countMode } : undefined).or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active");

      if (yearsBandsExpr) query = query.or(yearsBandsExpr);

      // Category filter matching getLiveJobs logic. Read from filterBar so a relaxed rung can clear it; the rung's
      // own resolution is computed here rather than reused from the strict request.
      const rungCategory = filterBar.category;
      const rungCategoryResolution = resolveCategoryParam(sanitizeSearchQuery(rungCategory));
      // The expression is built from the value the taxonomy RESOLVED, not from the raw one (owner report, 16 Dec, via
      // main). A display slug - "marketing-and-growth", the spelling the chip's label slugifies to and the one a shared
      // link carries - is a single unknown token to the tokenizer, so its expression was an exact-category clause no row
      // carries plus a whole-word title phrase: it matched nothing, and because a non-null expression REPLACES the
      // category filter below, it took the filter down with it. Measured live on 0fb57db2, same filters, same six
      // resolved category values: category=marketing gave 50 strict rows and no relaxation, category=marketing-and-growth
      // gave 0 strict rows and a page spread across marketing, engineering, ai, data, design, hospitality and sales.
      // The rule is additivity: the expression may only narrow a filter that is already there, never stand in for it.
      const exprSource = rungCategoryResolution.kind === "resolved" && rungCategoryResolution.key !== rungCategory.trim().toLowerCase()
        ? rungCategoryResolution.key
        : rungCategory;
      const rungJobFunctionExpr = jobFunctionFilterEnabled(getRuntimeEnv(JOB_FUNCTION_FILTER_FLAG, cfEnv)) && rungCategory && rungCategory !== "all"
        ? jobFunctionOrExpression(exprSource)
        : null;
      if (rungJobFunctionExpr) {
        query = query.or(rungJobFunctionExpr);
      } else if (rungCategory && rungCategory !== "all") {
        const c = rungCategoryResolution.key;
        const categorySpec = categoryFilterSpec(c);
        if (categorySpec) {
          // One definition, shared with the catalog that counts this chip (categoryTitleFallback.categoryFilterSpec):
          // the stored category values it selects, then the whole-word title terms that also belong to it.
          query = categorySpec.terms.length
            ? query.or(categoryFilterOrClause(categorySpec))
            : query.in("category", categorySpec.categories);
        } else if (c === "internships") {
          query = query.or("job_type.eq.internship,title.ilike.%internship%,title.ilike.%internships%,title.ilike.% intern %,title.ilike.intern %,title.ilike.% intern,title.ilike.%-intern%,title.ilike.%(intern)%,title.ilike.%co-op%,title.ilike.%coop%");
        } else if (c === "remote") {
          query = query.eq("remote", true);
        } else if (c === "fresher") {
          query = query.or("title.ilike.%junior%,title.ilike.%entry%,title.ilike.%associate%,title.ilike.%internship%,title.ilike.% intern %,job_type.eq.internship");
      } else if (c === "other") {
        // A title ilike '%other%' would match 'Mother'/'Brother', so this never matches on the title. It is the
        // REMAINDER: a null category, an empty one, or a value the list does not represent (owner report, 12 Dec -
        // Other held exactly one job). Falls back to the exact value when the catalog could not be read.
        const otherClause = otherCategoryClause(null);
        query = otherClause ? query.or(otherClause) : query.eq("category", "other");
      } else {
        // Resolved category: exact values only. The wildcard on the category column was the accidental match
        // ("Mobile, AL" for the mobile chip, "Production" for product) and the expensive plan.
        query = rungCategoryResolution.kind === "resolved"
          ? query.in("category", rungCategoryResolution.values)
          : query.or(`category.ilike.%${c}%,title.ilike.%${c}%`);
      }
    }

    if (filterBar.remoteOnly) {
      query = query.eq("remote", true);
    }

    if (filterBar.countryCode && filterBar.countryCode.trim() && filterBar.countryCode.toLowerCase() !== "all") {
      // Accept both ISO codes ("IN") and full names ("India"). This route uppercased the raw value and matched
      // country_code, so a country NAME matched nothing and the page came back empty - measured live on 19 Dec:
      // /api/jobs/search?country=India returned 0 rows and hasMore false, the same call with country=IN returned 25,
      // while /api/jobs/recommended?countryCode=India already normalised and returned 25. One helper, both callers, so
      // the two routes cannot answer the same request differently.
      const rawCountry = sanitizeSearchQuery(filterBar.countryCode).trim();
      if (rawCountry) {
        const resolvedCodes = normalizeUserCountries([rawCountry]).codes;
        // Owner flag CM_COUNTRY_EQUALITY_ONLY (strict "true"): the picked country code plus XX in one country_code
        // list, where XX is the reserved remote-anywhere sentinel written at ingest. A null country_code matches
        // nothing. No location text is compared. OFF keeps the historical OR clause unchanged.
        const pickedCountry = explicitCountryConstraint(
          resolvedCodes,
          rawCountry,
          countryEqualityOnly({ [COUNTRY_EQUALITY_FLAG]: getRuntimeEnv(COUNTRY_EQUALITY_FLAG, cfEnv) }),
        );
        if (pickedCountry.kind === "or") {
          query = query.or(pickedCountry.expr);
        } else {
          query = query.eq("country_code", pickedCountry.code);
        }
      }
    }

    if (filterBar.location && filterBar.location.trim() && filterBar.location.toLowerCase() !== "all") {
      // Pool query through the shared resolver: a bare ilike on the typed term kept the other spellings out of the
      // pool entirely, so "Gurgaon" could not return "Gurugram" rows however the filter below resolved them.
      query = applyLocationPoolFilter(query, filterBar.location);
    }

    const jobTypeClause = jobTypeOrClause(filterBar.jobType);
    if (jobTypeClause) query = query.or(jobTypeClause);

    if (filterBar.level && filterBar.level.trim() && filterBar.level.toLowerCase() !== "all") {
      query = applyExperienceLevelQuery(query, filterBar.level);
    }

    if (filterBar.experience && filterBar.experience.trim() && filterBar.experience.toLowerCase() !== "all" && filterBar.experience.toLowerCase() !== "all experience") {
      const exp = filterBar.experience.trim().toLowerCase();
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
          .or("title.ilike.%junior%,title.ilike.%entry%,title.ilike.%associate%")
          .not("title", "ilike", "%senior%")
          .not("title", "ilike", "%sr.%")
          .not("title", "ilike", "%staff%")
          .not("title", "ilike", "%principal%")
          .not("title", "ilike", "%lead%");
      } else if (exp.includes("5") || exp.includes("senior") || exp.includes("sr")) {
        query = query.or("title.ilike.%senior%,title.ilike.%sr.%");
      }
    }

    const workModelClause = workModelOrClause(filterBar.workModel);
    if (workModelClause) query = query.or(workModelClause);

    // 24h / 3d / 7d / 30d. A NULL posted_at (unknown source date) never passes an active window.
    const postedCutoff = datePostedCutoff(filterBar.date);
    // Statement-timeout retry window (see the ladder below). Only ever set on a retry after a 57014.

    if (postedCutoff) query = query.gte("posted_at", postedCutoff);
    // Retry-only window floor: set by the statement-timeout ladder, never on a normal search.
    if (postedAfter) query = query.gte("posted_at", postedAfter);

    query = applyFeedConstraints(query, feedConstraints);
    query = applyRequiredYears(query, requiredYears);
    // Owner 9 Dec preference exclusions: SQL-side so paging/counts stay exact; unknown rows stay visible.
    if (preferenceExclusionsActive(prefExclusions)) query = applyPreferenceExclusions(query, prefExclusions);

    // Company filter (server-side). Paid-only (owner, 6 Dec): COMPANY_FILTER_REQUIRES_PRO is ON, so a guest or
    // Free account's company param is dropped here and the drawer shows a lock instead of a control that
    // cannot change the feed. One gate, one line to change the policy.
    if (companyFilterAllowed(isPro) && companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") {
      if (hasServiceKey) {
        const cleanComp = sanitizeSearchQuery(companyParam).trim();
        if (cleanComp) {
          // Filter on `company`, the column `jobs` actually has. The old clause also asked for `company_slug`, which
          // lives on job_postings (and the jobs_public view exposes it as a NULL literal), so PostgREST rejected the
          // whole request as an unknown column and the catch below turned it into the degraded 503 - every Pro company
          // filter came back as "Couldn't load jobs" with zero rows. Callers pass the company's display name
          // (?company=Ensono), so matching the name is the whole filter; nothing in the app sends a slug.
          query = query.ilike("company", `%${cleanComp}%`);
        }
      }
    }

    // Salary Min filter (only where salary exists). The threshold is converted to USD-yearly first, because the number
    // the user chose carries their own currency (Preferences target salary) and comparing an INR target as if it were
    // USD let almost every rupee row through. A request that names no currency reads the profile's, then its country's,
    // then USD - see resolveFloorCurrency.
    if (filterBar.salaryMin) {
      if (hasServiceKey) {
        const minVal = parseInt(filterBar.salaryMin, 10);
        if (!isNaN(minVal) && minVal > 0) {
          // What the request said, then what the profile saved, then the profile's country, then USD (18 Dec): a
          // profile with a floor and no currency used to reach here as null and be read as dollars, which is the case
          // #1477 exists for.
          const floorCurrency = resolveFloorCurrency({
            requested: searchParams.get("salaryMinCurrency") || searchParams.get("salaryCurrency"),
            saved: userSalaryCurrencyRaw,
            countryCode: userCountryCode,
          });
          const minUsdYearly = salaryMinToUsdYearly(minVal, floorCurrency);
          query = applySalaryMin(query, minUsdYearly, salaryMinNormalizedEnabled(getRuntimeEnv(SALARY_MIN_NORMALIZED_FLAG, cfEnv)));
        }
      }
    }

    // Source Type filter (ats, direct, aggregator). One parse rule with the recommended route: a value outside the
    // three the UI offers is a 400, never a substring OR that quietly matches something else.
    const sourceTypeParse = parseSourceTypeParam(sourceTypeParam);
    if (sourceTypeParse.kind === "unknown") {
      return NextResponse.json({ error: `Unknown source type: ${sourceTypeParse.raw}`, code: "UNKNOWN_SOURCE_TYPE" }, { status: 400 });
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


    if (sponsorshipFilterOn) query = query.or(SPONSORSHIP_NOT_NO_FILTER);

    // Search query matching: company and description guarded when jobs_public is used
    if (titleOnlyOr) {
      // Smarter-search stages B/C: title-only (never company/description/location, so no new oracle for any tier).
      query = query.or(titleOnlyOr);
    } else if (cleanQuery) {
      const parts = cleanQuery.split(" ").filter((p) => p.length >= 2);
      if (hasServiceKey) {
        // Owner, 6 Dec: company matching in free-text search unmasks a locked employer, so it is
        // paid-only. For guests/Free the company term (and the FTS vector, which embeds company)
        // is dropped. The non-Pro clause keeps the effective FTS-era behavior minus company:
        // title/location substring matching only (search-perf-A already dropped the unindexed
        // description/category ILIKE from the non-Pro keyword path; re-adding them would reopen
        // the description identity oracle, privacyIdentityMatrix F2).
        const legacyOr = (term: string) =>
          isPro
            ? `title.ilike.%${term}%,company.ilike.%${term}%,location.ilike.%${term}%,category.ilike.%${term}%,description.ilike.%${term}%`
            : `title.ilike.%${term}%,location.ilike.%${term}%`;
        if (isPro && shouldAttemptFts({ cleanQuery, targetTable, hasServiceKey, excludedSkillCount: excludedSkillKeys.length + (industryActive ? 1 : 0), ftsDisabled })) {
          // Rows 63/64: indexed FTS match ORed with the full legacy substring predicate
          // (zero recall regression). One-shot legacy fallback below if the column is absent.
          query = query.or(ftsOrClause(cleanQuery));
        } else if (parts.length > 1) {
          for (const p of parts) {
            query = query.or(legacyOr(p));
          }
        } else {
          query = query.or(legacyOr(cleanQuery));
        }
      } else {
        // jobs_public lacks company and description columns
        if (parts.length > 1) {
          for (const p of parts) {
            query = query.or(
              `title.ilike.%${p}%,location.ilike.%${p}%,category.ilike.%${p}%`
            );
          }
        } else {
          query = query.or(
            `title.ilike.%${cleanQuery}%,location.ilike.%${cleanQuery}%,category.ilike.%${cleanQuery}%`
          );
        }
      }
    }

    const winLimit = activeLimit ?? fetchLimit;
    const winCursor = activeCursor !== undefined ? activeCursor : cursor;
    if (shouldSkipVerifiedFirst({
      flagOn: searchSkipVerifiedFirstEnabled(getRuntimeEnv(SEARCH_SKIP_VERIFIED_FIRST_FLAG, cfEnv)),
      sortBy: sortByParam, isMultiWord: Boolean(isMultiWord), hasUnindexedFilter, excludedSkills: excludedSkillKeys.length > 0,
      industryActive, stableSessionActive: Boolean(sessionKey), cursor: winCursor as { verified?: boolean | null } | null | undefined, page, hasCursorParam: Boolean(cursorParam),
    })) {
      verifiedOrderDropped = true; // date-order query now; verified rows go first inside the window below (same as the timeout fallback)
    }
    const winFrom = activeFrom !== undefined ? activeFrom : from;

    if (isMultiWord) {
      queryShape = "multi-word-limit-200";
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).limit(200);
    } else if (winCursor) {
      queryShape = "keyset-cursor";
      // Keyset cursor pagination (no OFFSET, 0ms on 100k+ rows). The predicate follows the exact sort order:
      // the match sort leads with verified, so its cursor carries verified (legacy 2-part cursors keep the old predicate).
      const kc = { ...winCursor, id: String(winCursor.id) };
      query = query.or(keysetAfterFilter(matchLeadsWithVerified() ? kc : { ...kc, verified: undefined }));
      if (matchLeadsWithVerified()) {
        query = query.order("verified", { ascending: false });
      }
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false });
      // The rows below an anchor are the list's continuation, and a page-number request asks for a position inside it.
      query = anchorOffset > 0
        ? query.range(anchorOffset, anchorOffset + winLimit - 1)
        : query.limit(winLimit);
    } else if (page > 1 && !cursorParam && winFrom > 0) {
      queryShape = "offset-range";
      // Legacy offset pagination fallback for backward compatibility
      if (matchLeadsWithVerified()) {
        query = query.order("verified", { ascending: false });
      }
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).range(winFrom, winFrom + winLimit - 1);
    } else {
      queryShape = "page-1-keyset";
      // Page 1 initial keyset query
      if (matchLeadsWithVerified()) {
        query = query.order("verified", { ascending: false });
      }
      query = query.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(winLimit);
    }

      return query;
    };

    let rows: any[] = [];
    let hasNextPage = false;
    let nextCursor: string | null = null;
    let appliedEligibility: { countries: string[]; filteredOut: number } | null = null;
    // With FEED_NO_COUNT there is no total to report: null, never 0. The response line keeps its shape.
    let approximateTotalCount: number | null = feedNoCount ? null : 0;
    let totalCountScope: "matched" | "unfiltered_estimate" = "matched";

    // Session page k: only the ids its signed continuation holds, under every current filter, in frozen order.
    let sessionServed: number | null = null;
    const sessionToken = sessionKey && binding && cursorParam ? req.headers.get(SESSION_HEADER) : null;
    const sessionRead = sessionToken
      ? await readFeedPage({ token: sessionToken, binding: binding!, secret: sessionKey!, pageSize, now: Date.now() })
      : null;
    if (sessionRead?.ok) {
      const { data: sData, error: sErr } = await withDbTiming(buildSearchQuery(null, null, 0, sessionRead.ids.length).in("id", sessionRead.ids));
      if (!sErr) {
        let survivors: any[] = orderSurvivors(sessionRead.ids, (sData || []) as any[]);
        // A frozen page must honour the current exclusions too, or a session page shows a row the reader excluded.
        if (needsSkillsForExclusion) survivors = survivors.filter((r) => !excludesSkill(r));
        if (isEligibilityFilterActive) {
          const kept = survivors.filter((r) => isJobEligible(r, normalizedUserCountries.codes, { filterEnabled: true }));
          appliedEligibility = { countries: normalizedUserCountries.names, filteredOut: survivors.length - kept.length };
          totalCountScope = "unfiltered_estimate";
          survivors = kept;
        }
        rows = survivors;
        // A capped session's last page hands over to today's keyset cursor, so search stays unbounded.
        hasNextPage = sessionRead.page < sessionRead.pageCount || sessionRead.capped;
        const last = rows[rows.length - 1];
        // shortcut: a session page whose every id dropped out ends paging here; rare, upgrade by signing a boundary key.
        nextCursor = hasNextPage && last ? encodeCursor(cursorTs(last.posted_at), last.id, cursorKeyOpts(last)) : null;
        sessionServed = sessionRead.page;
      }
    }

    // Task 10: signed-in shared cache of the user-independent ranked rows (SIGNED_IN_SHARED_CACHE_ENABLED, OFF).
    // Every per-user field (matchScore, currency, masking) is computed below from these rows, hit or miss.
    // A session page serves its own frozen ids: it neither reads nor writes the shared rows cache (its rows are not the keyset page for this query).
    // The shared rows cache holds rows fetched by whoever filled it, and those rows may carry no `skills` column, so
    // an exclusion could not be applied to them. A request with exclusions neither reads nor writes it.
    const rowsCache = sessionServed !== null || needsSkillsForExclusion ? { hit: null, store: async () => {} } as Awaited<ReturnType<typeof signedInRowsCache>> : await signedInRowsCache(req, (n) => getRuntimeEnv(n, cfEnv), {
      tier: userId ? (isPro && hasServiceKey ? "pro" : "free") : null,
      eligibilityActive: isEligibilityFilterActive,
    });
    if (sessionServed !== null) {
      // served above; totalCount stays 0 so the client keeps page 1's total (it ignores a 0 total on later pages)
    } else if (rowsCache.hit) {
      rows = rowsCache.hit.rows as any[];
      ({ hasNextPage, nextCursor, approximateTotalCount } = rowsCache.hit);
      if (feedNoCount) approximateTotalCount = null;
      totalCountScope = rowsCache.hit.totalCountScope as typeof totalCountScope;
    // A location filter joins this branch (17 Dec): its row match is a real in-memory filter, so it needs the same
    // over-fetch the eligibility and skill filters get. Without it the row match ran after the page was cut, and a
    // San Francisco page of 25 came back as the handful of rows that survived "Mansfield" being dropped - the reader
    // pushed into the relaxation ladder for a reason that was never theirs. The rows are decided by locationAdmitsRow
    // in the accumulation loop below, the same authority the post-page filter uses.
    } else if ((isEligibilityFilterActive || needsSkillsForExclusion || locationFilterActive()) && !isMultiWord) {
      // (1) Search windowed fetching: keep fetching windows until pageSize eligible rows or a 5-window cap
      let accumulatedEligible: any[] = [];
      // One id, one card. The scan below appends whatever a window returns, so a window that hands back rows already on
      // the page puts the same job on it twice: measured on the rungBudget fixture, ten cards made of two ids. The live
      // shape of the same thing is an anchor that does not advance (ties on posted_at, a stale cursor, a cached read),
      // which is the duplicate-rows family already seen in production. This dedupes the PAGE, not the pool: the pool
      // read is a candidate set and scoring may legitimately see one job twice from two sources.
      const scannedIds = new Set<string>();
      let totalFilteredOut = 0;
      let curCursor = cursor;
      let curFrom = from;
      let windowCount = 0;
      let rawHasMore = false;
      let estimatedCountVal: number | null = null;

      // Bounded scan: each window reads at least 100 raw rows (not just pageSize), 5 windows max.
      // A small page after many ineligible rows no longer comes back empty.
      // One window reads at least 100 raw rows and the loop runs to five (500 raw). San Francisco's measured survival
      // under the boundary match is 298 of 1,328 rows, about one in 4.5, so a 25-row page needs roughly 113 raw rows
      // and a 100-row page about 450: both fit inside the existing five-window cap, which is the ceiling. A bounded
      // multiplier, never an unbounded scan.
      const scanSize = isEligibilityFilterActive || needsSkillsForExclusion || locationFilterActive() ? Math.max(pageSize, 100) : pageSize; // this branch only runs when an in-memory filter is active; the guard keeps any other caller at pageSize
      // A total budget for this branch, not a per-query one. The window loop below can stack a first window, an
      // estimated-count fallback and up to three narrower retries, and each of those is a round trip to a slow
      // query. Without a deadline the worst case is unbounded and the caller gets no status code at all. 8000ms
      // and the same degraded body the recommended route already proves in production.
      const configuredBudgetMs = Math.max(
        500,
        parseInt(getRuntimeEnv("SEARCH_QUERY_BUDGET_MS", cfEnv) || "8000", 10) || 8000
      );
      // The request deadline is what the reader actually waits for, and it sits BELOW this branch's own budget (6500
      // against 8000 by default), so a scan that ran to its own budget could never answer: the wrapper answered first
      // and the rows already found were thrown away with an empty 503 - measured at 6.6s on 17 Dec, which is how the
      // partial-page answer below stayed dead code until it was checked on the live build. The derived budget holds
      // back the ladder's floor and the send, so what follows the expiry can still happen inside the deadline.
      // Forced (debug only, two keys required): spend the scan budget at once so the fallback runs on a live read. Every
      // normal request keeps exactly the budget it had.
      const searchBudgetMs = opts.forcedDeadline ? 1 : resolveWindowedBudgetMs(configuredBudgetMs, opts.deadlineAt);
      const searchDeadline = Date.now() + searchBudgetMs;
      // A signal as well as a deadline. The deadline alone stops the route waiting and starting more queries, but
      // the slow query itself would run to the statement timeout (48-54s measured on the salary path) and keep
      // holding a connection that everything else shares. AbortSignal.timeout fires the abort at the same moment,
      // so the query is cancelled rather than abandoned.
      const searchBudgetSignal = AbortSignal.timeout(searchBudgetMs);
      // Hand the same deadline and signal to the relaxation ladder below: a rung must not get a fresh budget of its own.
      scanDeadlineAt = searchDeadline;
      scanAbortSignal = searchBudgetSignal;
      const budgetExpired = () => Date.now() >= searchDeadline;
      // Every query this branch issues is bounded twice: by the scan's budget (the abort signal, which stops the
      // statement) and by the handler's own deadline, which resolves as a synthetic error rather than a response. The
      // second bound is what makes the loop able to answer before the wrapper does: the wrapper's response carries no
      // Server-Timing and no rows, and a single statement can outlive any budget checked only between statements.
      const HANDLER_DEADLINE_CODE = "CM_HANDLER_DEADLINE";
      // A scan window's deadline, held back from the request deadline by the send reserve: the loop has to stop early
      // enough to format and send the rows it already has. This is not cosmetic. With both bounds on the same instant
      // the outer race in handleSearch always won the same tick and answered an empty 503 while the loop was holding
      // three of the reader's rows - measured on this tree, which is what made the rows path dead code (18 Dec).
      // A ceiling shorter than the reserve leaves no room for a cut page at all (MIN_RESPONSE_DEADLINE_MS is 500, the
      // reserve 2,200): there the outer race at the deadline is the answer and the scan's own budget stays the loop's
      // only bound, which is exactly what a 600ms ceiling did before this and must keep doing.
      const loopDeadlineAt = opts.handlerDeadlineAt === undefined ? undefined : opts.handlerDeadlineAt - SEARCH_SEND_RESERVE_MS;
      const handlerDeadlineAt = loopDeadlineAt !== undefined && loopDeadlineAt > Date.now() ? loopDeadlineAt : undefined;
      const deadlineHit = (e: any) => e?.code === HANDLER_DEADLINE_CODE;
      const deadlineError = () => ({ data: null, count: null, error: { code: HANDLER_DEADLINE_CODE, message: "handler deadline" } });
      // The scan's own bound, without the handler deadline: every window in the loop below runs on this one. The floor
      // read does NOT, and could not: this signal is created once at branch entry for the scan's budget, and the floor
      // only runs once that budget is spent, so by then it has already fired and fetch rejects at once on an aborted
      // signal. A mock that ignores abortSignal kept the serve green while it was dead in production (18 Dec, found by
      // the keeper). The floor has its own bound below, and it is not held to the loop's deadline either: at production
      // numbers the floor ends on exactly that instant (budget expiry + floor = deadline - send).
      const withScanSignal = (q: any) => (typeof q?.abortSignal === "function" ? q.abortSignal(searchBudgetSignal) : q);
      // Each statement in this branch, timed and recorded in order when the debug header asked for it. Without the header
      // this is withDbTiming and nothing else (18 Dec).
      let debugWindowSeq = 0;
      const timedWindow = async (q: any) => {
        if (!opts.debug) return withDbTiming(q);
        const name = `window${++debugWindowSeq}`;
        debugMark(opts.debug, `${name}_issued`);
        const started = Date.now();
        const value = await withDbTiming(q);
        debugMark(opts.debug, `${name}_resolved`, Date.now() - started);
        return value;
      };
      // The floor read's own signal, started when the floor starts, so it is a bound on that read rather than a bound
      // that expired before the read existed. It is a controller rather than AbortSignal.timeout because it has to be
      // abortable: a read left running past the answer keeps the isolate busy, and that is the gap between an answer the
      // server built at 6,500ms and a browser that received it at 9.3-9.7s (18 Dec).
      const withFloorSignal = (q: any, signal: AbortSignal) => (typeof q?.abortSignal === "function" ? q.abortSignal(signal) : q);
      const budgetQuery = (q: any) => {
        const withSignal = withScanSignal(q);
        if (handlerDeadlineAt === undefined) return withSignal;
        const left = handlerDeadlineAt - Date.now();
        if (left <= 0) return Promise.resolve(deadlineError());
        // The module's own bound, not a hand-rolled race. A `finally` around a returned race runs as this function
        // returns, before the race has settled at all, so it cancelled the deadline on the spot and the loop's bound
        // never fired once: every slow window fell through to the outer race in handleSearch (18 Dec, found by the rows
        // test). withResponseDeadline clears its timer when the race settles and detaches the losing branch.
        return withResponseDeadline<any>(() => Promise.resolve(withSignal as any), left, () => deadlineError());
      };

      while (windowCount < 5 && accumulatedEligible.length < pageSize) {
        if (budgetExpired()) {
          // Rows already accumulated are a real page of the reader's own filter, cut short by the budget. Answering 503
          // with an empty array there is the lie this closes (17 Dec): a sparse city's page 3 walks past the dated
          // rows, the next window costs seconds, and the reader was told there was nothing more when the query had
          // only run out of time. A short page with a cursor says what exists and keeps the way forward. Zero rows
          // stays the honest 503 below: a short page with nothing on it is worse than the failure.
          if (accumulatedEligible.length > 0) {
            budgetCutPage = true;
            log.warn("search window budget expired with rows accumulated; serving them as a partial page", {
              rows: accumulatedEligible.length,
              windows: windowCount,
            });
            break;
          }
          log.warn("search window budget expired; serving the degraded body instead of waiting");
          return NextResponse.json(
            { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
            // The header every other 503 on this route carries (17 Dec): without it the page sees a failure it has
            // no reason for, which is the unexplained failure the request deadline was added to remove.
            { status: 503, headers: { "x-cm-degraded": "query-timeout" } }
          );
        }
        windowCount++;
        const isFirst = windowCount === 1;
        const countMode = isFirst ? initialCountMode : null;
        const winLimit = scanSize + 1; // +1 to determine if raw rows have more

        let queryResult = await timedWindow(budgetQuery(buildSearchQuery(countMode, curCursor, curFrom, winLimit)));
        // A named column the table does not have is the one way this select can be wrong, and it must not reach a
        // reader as an error. It runs before the FTS retry on purpose: isFtsUnsupportedError also matches an
        // undefined-column message, so letting that branch go first would spend the retry on the wrong hypothesis and
        // leave the named select in place.
        if (isFirst && queryResult.error && !proSelectFellBack && isPro && hasServiceKey && isUndefinedColumnError(queryResult.error)) {
          log.warn("pro select named a column jobs does not have; falling back to *", {
            error: queryResult.error.message || queryResult.error,
          });
          proSelectFellBack = true;
          queryResult = await timedWindow(budgetQuery(buildSearchQuery(countMode, curCursor, curFrom, winLimit)));
        }
        if (isFirst && queryResult.error && !ftsDisabled && isFtsUnsupportedError(queryResult.error)) {
          log.warn("search_vector FTS unavailable; falling back to substring matching");
          ftsDisabled = true;
          queryResult = await timedWindow(budgetQuery(buildSearchQuery(countMode, curCursor, curFrom, winLimit)));
        }
        if (
          isFirst &&
          queryResult.error &&
          // Only while the scan's budget is live (18 Dec): this retry re-runs the same scan for a count, and once the
          // budget is spent it would either be refused outright by the spent signal or spend the ladder's floor on a
          // count a cut page never reports. Past the budget the ladder below is the read that can still answer.
          !budgetExpired() &&
          (queryResult.error.code === "57014" ||
            String(queryResult.error.code) === "57014" ||
            (typeof queryResult.error.message === "string" && queryResult.error.message.includes("57014")))
        ) {
          log.warn("count query timed out (57014); falling back to estimated");
          queryResult = await timedWindow(budgetQuery(buildSearchQuery("estimated", curCursor, curFrom, winLimit)));
        }

        if (queryResult.error && isRangePastEndError(queryResult.error)) {
          queryResult = { ...queryResult, data: [], count: 0, error: null } as typeof queryResult;
        }

        // Same ladder on the eligibility (Pro country/location) path, which otherwise answers 503 when its first window
        // query times out: one narrower window before giving up, flagged in the payload.
        // 18 Dec: a first window cut by this route's own budget is the same situation as one cut by a statement
        // timeout - nothing accumulated, and exactly one narrower read that can still answer inside the reserve. The
        // reserve exists to pay for that read (SEARCH_LADDER_FLOOR_MS), and refusing to attempt it on a first window
        // was the 503 a reader got at 4.3s with 1.5s of the request's own budget still in the bank. The narrowed read
        // runs on its floor either way; what changes is that a budget cut now reaches it.
        // A budget cut only earns the ladder when the request can still pay for it: the floor plus the send, the same
        // reserve the budget already held back. A ceiling shorter than the reserve leaves no room for a cut page at
        // all (MIN_RESPONSE_DEADLINE_MS is 500 against a 2,200 reserve), and there the deadline race is the answer -
        // attempting the read anyway would push the response past the deadline it was trying to respect.
        // Whether the request can still pay for that read: the budget is derived as deadline minus the reserve, so a
        // budget above the 400ms clamp means the reserve was actually held back and the floor plus the send fit. A
        // clamped budget means the ceiling is shorter than the reserve - the case responseDeadline documents as having
        // no room for a cut page at all - and there the deadline race stays the answer.
        const reserveIsHeld = searchBudgetMs > SEARCH_WINDOWED_MIN_BUDGET_MS;
        if (
          queryResult.error &&
          isFirst &&
          (isStatementTimeout(queryResult.error) || (budgetExpired() && reserveIsHeld))
        ) {
          for (const days of TIMEOUT_RETRY_WINDOW_DAYS) {
            const after = new Date(Date.now() - days * 86_400_000).toISOString();
            if (budgetExpired()) {
              // Nothing has accumulated and the budget is spent: the narrowed window is the last read that can answer
              // with the reader's own rows, so it runs on its own floor rather than inheriting an exhausted budget. If
              // it comes back empty the 503 below stands unchanged - a short page with nothing on it reads as "no jobs",
              // which is the lie this is here to avoid. The floor itself lives in @/lib/api/responseDeadline, next to
              // the windowed reserve that has to cover it plus the send.
              log.warn("search window budget expired inside the timeout ladder; one narrowed attempt on its own floor", { days, overBudgetMs: Date.now() - searchDeadline, floorMs: SEARCH_LADDER_FLOOR_MS });
              // The branch we shipped on 18 Dec had no mark of its own: a 503 from a ladder that ran and found nothing
              // and a 503 from a first window that never got that far are byte-identical to a reader and to every
              // monitor - same body, same x-cm-degraded, no Server-Timing. Only two server log lines differed, and the
              // log is not ours to read. These marks and the x-cm-ladder header below are that distinction.
              debugMark(opts.debug, "ladder_attempt");
              // The floor's timer is cleared in a finally, on the success path too: a race that leaves its timer armed
              // holds this scope open for the rest of the floor after the narrowed read has already answered, on a
              // route that serves thousands of requests. Same shape as withQueryBudget above, and the same reason.
              // One controller for this read, aborted by whichever bound wins: its own floor, or the handler's deadline
              // when that answers first. Aborting is the point - the answer is already built, and a read still running
              // behind it holds the isolate and delays the response (18 Dec).
              const floorAbort = new AbortController();
              const abortFloor = () => floorAbort.abort();
              opts.abortSignal?.addEventListener("abort", abortFloor, { once: true });
              const narrowedQuery = Promise.resolve(withFloorSignal(buildSearchQuery("estimated", curCursor, curFrom, winLimit, undefined, undefined, after), floorAbort.signal));
              narrowedQuery.catch(() => undefined); // a late rejection after the floor won must not surface unhandled
              let floorTimer: ReturnType<typeof setTimeout> | undefined;
              let narrowed: { kind: "ok"; value: any } | { kind: "timeout" };
              try {
                narrowed = await Promise.race([
                  narrowedQuery.then((value: any) => ({ kind: "ok" as const, value })),
                  // The timer aborts the read as well as resolving the race, so the database stops working on it instead
                  // of being abandoned mid-statement.
                  new Promise<{ kind: "timeout" }>((resolve) => { floorTimer = setTimeout(() => { abortFloor(); resolve({ kind: "timeout" }); }, SEARCH_LADDER_FLOOR_MS); }),
                ]);
              } finally {
                if (floorTimer !== undefined) clearTimeout(floorTimer);
                opts.abortSignal?.removeEventListener("abort", abortFloor);
              }
              if (narrowed.kind === "ok" && !narrowed.value?.error && (narrowed.value.data || []).length > 0) {
                queryResult = narrowed.value;
                windowDaysApplied = days;
                // A page from a narrower time slice is a real page and it says so: partial, with the reason and the
                // window on it, so neither the reader nor the client can mistake it for the whole feed.
                budgetCutPage = true;
                debugMark(opts.debug, "ladder_served");
                break;
              }
              // Three outcomes, and the difference between them is what a monitor needs: a narrowed read that ran past
              // its floor and was abandoned, one that came back empty, and one that came back with an error. All three
              // fall to the same 503, and a page built from a failed read would be the "no jobs" lie with extra steps.
              const ladderOutcome = narrowed.kind === "timeout" ? "timeout" : (narrowed.value?.error ? "error" : "empty");
              log.warn("search window budget expired inside the timeout ladder; serving the degraded body", { ladderOutcome });
              debugMark(opts.debug, `ladder_${ladderOutcome}`);
              return NextResponse.json(
                { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
                // x-cm-ladder names the branch: absent means the ladder never ran, "timeout" means its one narrowed
                // read ran past the floor and was abandoned, "empty" means it returned nothing, "error" means it
                // failed. The body and x-cm-degraded stay as they were, so no client sees a change.
                { status: 503, headers: { "x-cm-degraded": "query-timeout", "x-cm-ladder": ladderOutcome } }
              );
            }
            log.warn("eligibility window query timed out (57014); retrying with a posted_at window", { days });
            queryResult = await timedWindow(budgetQuery(buildSearchQuery("estimated", curCursor, curFrom, winLimit, undefined, undefined, after)));
            if (!queryResult.error) { windowDaysApplied = days; break; }
            if (!isStatementTimeout(queryResult.error)) break;
          }
        }
        if (queryResult.error && deadlineHit(queryResult.error)) {
          // The handler's deadline arrived while this window was in flight. Rows already accumulated are a real page of
          // the reader's own filter: serve them and say why the page stops here. With nothing accumulated there is
          // nothing honest to serve, so the answer names the handler deadline instead of pretending the search ran.
          if (accumulatedEligible.length > 0) {
            deadlineCutPage = true;
            log.warn("search handler deadline reached with rows accumulated; serving them as a partial page", {
              rows: accumulatedEligible.length,
              windows: windowCount,
              searchBudgetMs,
              handlerDeadlineAt,
            });
            break;
          }
          log.warn("search handler deadline reached with nothing accumulated; answering the handler deadline", {
            windows: windowCount,
            searchBudgetMs,
            handlerDeadlineAt,
          });
          debugMark(opts.debug, "handler_deadline");
          return handlerDeadlineResponse(Date.now() - handlerStartedAt);
        }
        if (queryResult.error) {
          if (isFirst) {
            log.error("query error", { error: queryResult.error.message || queryResult.error });
            return NextResponse.json(
              { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
              { status: 503, headers: { "x-cm-degraded": "query-timeout" } }
            );
          }
          break;
        }

        if (isFirst && queryResult.count !== undefined) {
          estimatedCountVal = queryResult.count;
        }

        const rawBatch = queryResult.data || [];
        if (rawBatch.length === 0) {
          rawHasMore = false;
          break;
        }

        const hasMoreInBatch = rawBatch.length > scanSize;
        const candidateRows = hasMoreInBatch ? rawBatch.slice(0, scanSize) : rawBatch;
        rawHasMore = hasMoreInBatch;

        // Filter candidate rows for eligibility and for the saved skill exclusions
        let batchFiltered = 0;
        let batchDuplicates = 0;
        const beforeWindow = accumulatedEligible.length;
        for (const item of candidateRows) {
          if (needsSkillsForExclusion && excludesSkill(item)) {
            batchFiltered++;
            continue;
          }
          // The pool clause is a substring prefilter, so it also returns rows from other places whose text contains
          // the pattern. Counted as filtered, so the scan keeps reading rather than answering a short page.
          if (locationFilterActive() && !locationAdmitsRow(item, filterBar.location)) {
            batchFiltered++;
            continue;
          }
          if (isEligibilityFilterActive && !isJobEligible(item, normalizedUserCountries.codes, { filterEnabled: true })) {
            batchFiltered++;
            continue;
          }
          if (scannedIds.has(String(item.id))) { batchDuplicates += 1; continue; }
          scannedIds.add(String(item.id));
          accumulatedEligible.push(item);
        }
        totalFilteredOut += batchFiltered;

        const lastRawItem = candidateRows[candidateRows.length - 1];
        if (lastRawItem) {
          curCursor = {
            posted_at: lastRawItem.posted_at || null,
            id: lastRawItem.id,
            verified: lastRawItem.verified ?? null,
          };
          curFrom += candidateRows.length;
        }

        if (!hasMoreInBatch) {
          rawHasMore = false;
          break;
        }
        // No progress: this window returned rows and every one of them was already on the page. The anchor did not
        // advance past them, so reading again would return them again. Stopping is a HANDOVER, not an end-of-list: the
        // page is short, so the relaxation ladder below runs and fills it from the rungs. A window that filtered rows
        // out is different and keeps its turn - that is a scan reading past ineligible rows, which is what the five-
        // window cap and the wider scanSize exist for.
        if (batchDuplicates > 0 && accumulatedEligible.length === beforeWindow) {
          break;
        }
      }

      if (accumulatedEligible.length > pageSize) {
        hasNextPage = true;
        rows = accumulatedEligible.slice(0, pageSize);
        const lastEligible = rows[rows.length - 1];
        nextCursor = lastEligible ? encodeCursor(cursorTs(lastEligible.posted_at), lastEligible.id, cursorKeyOpts(lastEligible)) : null;
      } else {
        rows = accumulatedEligible;
        // Compute hasNextPage from raw fetched rows, not post-filter rows
        hasNextPage = rawHasMore;
        if (hasNextPage && curCursor) {
          nextCursor = encodeCursor(cursorTs(curCursor.posted_at), curCursor.id, cursorKeyOpts(curCursor));
        }
      }

      scanLastRawCursor = curCursor ?? null;
      if (budgetCutPage || deadlineCutPage) {
        // A cut page always has more: the scan stopped before the filter ran out, so the cursor is a real position in
        // the same order and the next request continues from it. It must never claim a total it did not compute. The two
        // cuts are the scan's budget and the handler's deadline (18 Dec), and they leave the page in the same state: a
        // short page of the reader's own rows with a cursor.
        hasNextPage = rows.length > 0;
        const cutCursor = curCursor ?? null;
        if (cutCursor) nextCursor = encodeCursor(cursorTs(cutCursor.posted_at), cutCursor.id, cursorKeyOpts(cutCursor));
        // Null here rather than relying on the flag: with FEED_NO_COUNT off the initial value is 0, and a cut page that
        // reports a total of 0 alongside real rows is the same lie as the empty 503 (17 Dec).
        approximateTotalCount = null;
      }

      if (isEligibilityFilterActive) {
        appliedEligibility = {
          countries: normalizedUserCountries.names,
          filteredOut: totalFilteredOut,
        };
      }

      // Never show an exact total when filtered; use estimated count from PostgreSQL
      if (!feedNoCount && !budgetCutPage && !deadlineCutPage) approximateTotalCount = estimatedCountVal ?? (rows.length > 0 ? (page ? Math.max(rows.length, page * pageSize) : 100000) : 0);
      // The DB count ignores the country filter, so say so instead of presenting it as the filtered total.
      totalCountScope = "unfiltered_estimate";
    } else {
      let usedCountMode: "exact" | "estimated" | null = initialCountMode;
      // SEARCH_ID_FIRST_PAGE_ENABLED: sparse filter shapes heap-fetch every candidate when 26 columns are selected.
      // Pass 1 runs the identical filtered/ordered query selecting only id (index-only); pass 2 fetches those rows
      // by id with the full column list and re-sorts into the id order. Rows, order, cursor and count are unchanged.
      const idFirstPage =
        searchIdFirstPageEnabled(getRuntimeEnv(SEARCH_ID_FIRST_PAGE_FLAG, cfEnv)) &&
        !isMultiWord && !excludedSkillKeys.length && !industryActive && !sessionRead;
      const fetchPageRows = async (mode: "exact" | "estimated" | null, postedAfter?: string | null) => {
        if (!idFirstPage) return buildSearchQuery(mode, undefined, undefined, undefined, undefined, undefined, postedAfter);
        const idResult = await withDbTiming(buildSearchQuery(mode, undefined, undefined, undefined, "id", undefined, postedAfter));
        if (idResult.error || !Array.isArray(idResult.data) || idResult.data.length === 0) return idResult;
        const ids = idResult.data.map((r: any) => r.id);
        const rowResult = await withDbTiming(buildSearchQuery(null, null, 0, ids.length).in("id", ids));
        if (rowResult.error) return rowResult;
        return { ...rowResult, data: orderSurvivors(ids, (rowResult.data || []) as any[]), count: idResult.count };
      };
      // Owner/parent, 10 Dec (#1528), narrowed 16 Dec: the retry chain below (FTS fallback, estimated count, verified-
      // first) re-issues the same full scan, and each attempt waits out PostgREST's statement timeout. The windowed
      // branch above already carries a budget; these three did not, so one cause answered a 503 there and an unbounded
      // wait here. One deadline now covers the first attempt and every retry, and expiry answers the same degraded body
      // the windowed branch ships - the page the client renders with its Retry card - with x-cm-degraded naming why.
      // Derived from the request deadline like the windowed branch's budget (18 Dec): configured 8,000 sits above the
      // 6,500 deadline, so this path's own timer could never fire before the wrapper answered for it.
      const queryBudgetMs = resolveWindowedBudgetMs(
        Math.max(1000, parseInt(getRuntimeEnv("SEARCH_QUERY_BUDGET_MS", cfEnv) || "8000", 10) || 8000),
        opts.deadlineAt,
      );
      const queryDeadline = Date.now() + queryBudgetMs;
      const withQueryBudget = async (p: any): Promise<{ kind: "ok"; value: any } | { kind: "timeout" }> => {
        const left = queryDeadline - Date.now();
        if (left <= 0) return { kind: "timeout" };
        // buildSearchQuery returns a PostgrestBuilder: a thenable with only .then, so assimilate it first.
        const query = Promise.resolve(p);
        query.catch(() => undefined); // a late rejection after the deadline won must not surface unhandled
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          return await Promise.race([
            query.then((value: any) => ({ kind: "ok" as const, value })),
            new Promise<{ kind: "timeout" }>((resolve) => { timer = setTimeout(() => resolve({ kind: "timeout" }), left); }),
          ]);
        } finally {
          if (timer !== undefined) clearTimeout(timer);
        }
      };
      const degradedTimeoutPage = () => {
        log.warn("search query exceeded its budget", { budgetMs: queryBudgetMs });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503, headers: { "x-cm-degraded": "query-timeout" } }
        );
      };
      const firstPage = await withQueryBudget(fetchPageRows(initialCountMode));
      if (firstPage.kind === "timeout") return degradedTimeoutPage();
      let queryResult = firstPage.value;
      // Same rule as the windowed branch above, and ahead of the FTS retry for the same reason: a column this select
      // names that `jobs` does not have is not an FTS problem, and spending the retry on FTS would leave the named
      // select in place and the reader with an error.
      if (queryResult.error && !proSelectFellBack && isPro && hasServiceKey && isUndefinedColumnError(queryResult.error)) {
        log.warn("pro select named a column jobs does not have; falling back to *", {
          error: queryResult.error.message || queryResult.error,
        });
        proSelectFellBack = true;
        const starRetry = await withQueryBudget(fetchPageRows(initialCountMode));
        if (starRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = starRetry.value;
      }
      if (queryResult.error && !ftsDisabled && isFtsUnsupportedError(queryResult.error)) {
        log.warn("search_vector FTS unavailable; falling back to substring matching");
        ftsDisabled = true;
        const ftsRetry = await withQueryBudget(fetchPageRows(initialCountMode));
        if (ftsRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = ftsRetry.value;
      }

      if (
        queryResult.error &&
        initialCountMode === "exact" &&
        (
          queryResult.error.code === "57014" ||
          String(queryResult.error.code) === "57014" ||
          (typeof queryResult.error.message === "string" && (
            queryResult.error.message.includes("57014") ||
            queryResult.error.message.toLowerCase().includes("timeout")
          ))
        )
      ) {
        log.warn("exact count query timed out (57014); falling back to estimated count");
        usedCountMode = "estimated";
        const estimatedRetry = await withQueryBudget(fetchPageRows("estimated"));
        if (estimatedRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = estimatedRetry.value;
      }

      // Statement timeout on the verified-first path (measured ~15s on broad guest filters): retry ONCE. The retry
      // carries the SAME order as the attempt that timed out. It used to re-issue in plain date order and lift
      // verified rows to the front of that window in app code, which reads a different population: a verified job
      // older than the newest page led the page on a load that did not time out and was absent from one that did,
      // so the same URL answered two different first pages depending on the database's mood - and every page after
      // it walked an order that changed shape underneath the cursor. Timeout-only; a normal search never gets here.
      if (queryResult.error && !isMultiWord && sortByParam === "match" && !excludedSkillKeys.length && !industryActive && isStatementTimeout(queryResult.error)) {
        log.warn("verified-first query timed out (57014); retrying once in the same order, inside the same budget");
        const sameOrderRetry = await withQueryBudget(fetchPageRows("estimated"));
        if (sameOrderRetry.kind === "timeout") return degradedTimeoutPage();
        queryResult = sameOrderRetry.value;
        usedCountMode = "estimated";
      }

      // Statement-timeout ladder (reported 10 Dec: country IN + category Logistics + sortBy=match answered 503 on
      // the live site). A filtered page that ranks a large candidate set can exceed the 15s statement timeout even after
      // the count fallbacks above (measured 12.7s cold and 29.5s on a repeat, because the scattered heap pages do not stay
      // in shared buffers). Each rung runs ONLY after a 57014 and narrows posted_at, so the worst case is a page of recent
      // jobs flagged as windowed instead of an error screen. A normal search never reaches this code.
      if (queryResult.error && isStatementTimeout(queryResult.error)) {
        for (const days of TIMEOUT_RETRY_WINDOW_DAYS) {
          const after = new Date(Date.now() - days * 86_400_000).toISOString();
          log.warn("page query timed out (57014); retrying with a posted_at window", { days });
          queryResult = await fetchPageRows("estimated", after);
          usedCountMode = "estimated";
          if (!queryResult.error) { windowDaysApplied = days; break; }
          if (!isStatementTimeout(queryResult.error)) break;
        }
      }

      // Offset past the end of the result set: PostgREST answers 416 / PGRST103. That is an empty page, not a failure.
      if (queryResult.error && isRangePastEndError(queryResult.error)) {
        queryResult = { ...queryResult, data: [], count: 0, error: null } as typeof queryResult;
      }
      // One bounded retry for a transient upstream failure on the first page. Everything with a better answer
      // than a retry is handled above (the 57014 ladder, the FTS fallback, 416 as an empty page); this is the
      // gateway/socket blip that otherwise turns a single bad answer into "Couldn't load jobs". Page 1 only:
      // a continuation has its own recovery on the client, and a retry must not change a cursor's shape.
      if (queryResult.error && page === 1 && !cursorParam && isTransientUpstreamError(queryResult.error)) {
        log.warn("page query failed with a transient upstream error; one retry before the degraded answer", {
          error: (queryResult.error as { message?: string })?.message || String(queryResult.error),
        });
        queryResult = await fetchPageRows(
          "estimated",
          windowDaysApplied ? new Date(Date.now() - windowDaysApplied * 86_400_000).toISOString() : undefined
        );
        usedCountMode = "estimated";
      }

      const { data, count, error } = queryResult;

      if (error) {
        log.error("query error", { error: error.message || error });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503 }
        );
      }

      rows = data || [];
      // Saved skill exclusions: drop the rows that list an excluded skill and keep the rest in place. The read asked
      // for EXCLUSION_OVERFETCH_ROWS extra rows, so a page is still full when a few rows drop out.
      if (needsSkillsForExclusion) rows = rows.filter((r: any) => !excludesSkill(r));
      // The database count still includes the excluded rows, so it is not the filtered total: say so, as the
      // eligibility path does.
      if (needsSkillsForExclusion) totalCountScope = "unfiltered_estimate";

      // Smarter search (flag-free, additive): a SHORT first page for a text query is topped up with related titles (stage B,
      // title-only, 2.5s budget), then with the latest title-token matches (stage C) if still empty. Exact rows stay first,
      // rows are deduped by id, and any failure or timeout just leaves the exact result as is (never an error screen).
      // No payload field is added. Page 1 only, no cursor, no excluded-skills RPC.
      if (cleanQuery && page === 1 && !cursorParam && !excludedSkillKeys.length && !industryActive && rows.length < pageSize) {
        const have = new Set(rows.map((r: any) => String(r.id)));
        const topUp = async (clause: string | null, budgetMs: number) => {
          if (!clause) return;
          // The timer aborts the request itself (not just the wait), so a slow related query stops costing the DB.
          const controller = new AbortController();
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            let q: any = buildSearchQuery(null, undefined, 0, pageSize, undefined, clause);
            if (typeof q?.abortSignal === "function") q = q.abortSignal(controller.signal);
            const res: any = await Promise.race([
              q,
              new Promise((resolve) => { timer = setTimeout(() => { controller.abort(); resolve({ data: null, error: { message: "related budget" } }); }, budgetMs); }),
            ]);
            if (res?.error || !Array.isArray(res?.data)) return;
            for (const r of res.data) {
              if (rows.length >= pageSize) break;
              if (!have.has(String(r.id))) { have.add(String(r.id)); rows.push(r); }
            }
          } catch { /* keep the exact rows */ } finally { if (timer) clearTimeout(timer); }
        };
        const before = rows.length;
        await topUp(titleOrClause(relatedTitlePatterns(cleanQuery)), 2500);
        if (rows.length === 0) await topUp(titleOrClause(titleTokenPatterns(cleanQuery)), 2500);
        if (rows.length > before) {
          relatedAppended = true;
        }
      }

      if (isMultiWord && cleanQuery) {
        const lowerQuery = cleanQuery.toLowerCase();
        const parts = lowerQuery.split(" ").filter(Boolean);

        const computeRelevance = (row: any): number => {
          let score = 0;
          const lowerTitle = (row.title || "").toLowerCase();
          const lowerCompany = (row.company || "").toLowerCase();
          const lowerCategory = (row.category || "").toLowerCase();
          const lowerDesc = (row.description || "").toLowerCase();

          if (lowerTitle.includes(lowerQuery)) score += 100;
          else if (lowerCompany.includes(lowerQuery)) score += 80;

          let titleTokens = 0;
          let descTokens = 0;
          for (const p of parts) {
            if (lowerTitle.includes(p)) titleTokens++;
            if (lowerDesc.includes(p)) descTokens++;
          }
          score += titleTokens * 25;
          score += descTokens * 5;

          if (lowerCategory.includes(lowerQuery)) score += 15;
          return score;
        };

        rows.sort((a: any, b: any) => {
          const relA = computeRelevance(a);
          const relB = computeRelevance(b);
          if (relB !== relA) return relB - relA;
          const timeA = new Date(a.posted_at || a.created_at || 0).getTime();
          const timeB = new Date(b.posted_at || b.created_at || 0).getTime();
          return timeB - timeA;
        });

        // Filter eligibility on the whole candidate set BEFORE paging, so a page is never short
        // just because its slice happened to contain ineligible rows.
        if (isEligibilityFilterActive) {
          const eligibilityResult = applyEligibilityFilter(rows, normalizedUserCountries.codes, { filterEnabled: true });
          rows = eligibilityResult.eligibleJobs;
          appliedEligibility = {
            countries: normalizedUserCountries.names,
            filteredOut: eligibilityResult.filteredOut,
          };
          totalCountScope = "unfiltered_estimate";
        }

        rows = rows.slice(from, to + 1);
      }

      if (!isMultiWord) {
        if (rows.length > pageSize) {
          hasNextPage = true;
          rows = rows.slice(0, pageSize);
          const lastItem = rows[rows.length - 1] as any;
          if (lastItem) {
            nextCursor = encodeCursor(cursorTs(lastItem.posted_at), lastItem.id, cursorKeyOpts(lastItem));
          }
        } else if (page > 1 && !cursorParam) {
          // An estimated count can over-state the total and show a phantom next page: with SEARCH_ESTIMATED_COUNT_ENABLED ON trust the count here only when exact (flag OFF keeps the old behavior).
          // The extra fetched row above already says whether another page exists.
          hasNextPage = (!(estimatedCountFlagOn && usedCountMode === "estimated") && count ? from + rows.length < count : false);
        }
      }

      if (verifiedOrderDropped) {
        // Stable sort: verified first, date order kept inside each group. The cursor above already came from the date-last row.
        rows = [...rows].sort((x: any, y: any) => Number(Boolean(y.verified)) - Number(Boolean(x.verified)));
      }

      if (!feedNoCount) approximateTotalCount = count ?? (rows.length > 0 ? (page ? Math.max(rows.length, page * pageSize) : 100000) : 0);
      // A topped-up short page: the total is what we show, never the exact-match estimate.
      if (relatedAppended && !feedNoCount) approximateTotalCount = rows.length;
    }

    // The location authority, for every branch above: the SQL clause is a substring prefilter, so an "sf" filter also
    // returns "Mansfield" unless the rows are decided here. It sits BEFORE the ladder, deliberately: the ladder is an
    // addition after the page, and a rung that gives way on place is a decision the ladder made - re-deciding place
    // after it would drop the rows it just widened to. A page the ladder fills is left to the ladder.
    if (locationFilterActive()) {
      rows = filterRowsByLocation(rows, filterBar.location);
      // The count came from the clause, not the predicate, so it includes the rows this just dropped. Claiming it as
      // the matched total would put "2 jobs" over a page of one; the country filter gets the same treatment.
      totalCountScope = "unfiltered_estimate";
    }

    // pageSize travels with the entry: the cache refuses to store a short page (owner, 13 Dec: "list rukna nhi chyiye").
    if (!rowsCache.hit) await rowsCache.store({ rows, hasNextPage, nextCursor, approximateTotalCount: approximateTotalCount ?? 0, totalCountScope, pageSize });

    // ---- Relaxation ladder (owner, 13 Dec) ---------------------------------------------------------------
    // An addition AFTER the page, never a change to how the page is built: the strict query above ran exactly as it
    // always did, and only a page that came up short is filled from the rungs. Order and labels come from
    // src/lib/jobs/relaxationLadder.ts, the same module /api/jobs/recommended reads, so the two routes cannot drift.
    let ladderAdded = 0;
    let tierProvenance: Map<string, { tier: number; relaxations: Relaxation[] }> | null = null;
    // Reader-requested widening past the floor: those rows carry the same provenance a rung's rows carry, so the card
    // says "Salary" instead of presenting a below-floor job as a strict match.
    if (belowFloor) {
      const floorUsdYearly = salaryMinToUsdYearly(parseInt(salaryMinParam, 10), (searchParams.get("salaryMinCurrency") || searchParams.get("salaryCurrency")));
      const marked = new Map<string, { tier: number; relaxations: Relaxation[] }>();
      for (const r of rows as any[]) {
        if (salaryBelowFloor(r, floorUsdYearly)) marked.set(String(r.id), { tier: 0, relaxations: [SALARY_FLOOR_RELAXATION] });
      }
      if (marked.size > 0) tierProvenance = marked;
    }
    const ladderOn = ladderEnabled({ TIER_CONTINUATION_ENABLED: getRuntimeEnv("TIER_CONTINUATION_ENABLED", cfEnv) });
    // The rungs this request can step down, planned once, outside the guard below. The ladder and the tail are the
    // same list in two states, so both read one plan: the ladder steps it, and the tail is the state past all of it.
    // Planning it inside the ladder block is what left the tail with no rungs to name on a read where the block does
    // not run - an eligibility read, an industry or excluded-skill read - and a tail row with no relaxation to name
    // prints no "Broader match" chip and is numbered tier 0, so it is scored. Owner, 13 Dec: a row that appears only
    // because a filter loosened shows no number, and every relaxation is visible.
    // Neither the work model nor the category is a rung (owner, 13 Dec): the reader asked for them, and no rung may
    // open them. They are absent from this input rather than passed and ignored, so a filter that cannot widen is
    // visible at the call site. The tail names them separately, because the tail does clear them.
    const plannedRungs: LadderRung[] = planRungs({
      job_type: Boolean(jobTypeParam && jobTypeParam.trim().toLowerCase() !== "all"),
      seniority: Boolean((levelParam && levelParam.trim().toLowerCase() !== "all")
        || (experienceParam && !["all", "all experience"].includes(experienceParam.trim().toLowerCase()))),
      place: Boolean(locationParam && locationParam.trim() && locationParam.toLowerCase() !== "all"),
      // Owner, 15 Dec: the category is the reader's own statement of what they want, and it is the second-to-last rung,
      // so it opens only after every softer filter has and only just before the country. It was planned by the
      // recommended route and not by this one, which meant the one thing he asked for on this route - keep showing his
      // category until it is genuinely exhausted, then loosen the other filters one at a time - could not happen here
      // at all: a category search that ran out widened job type and country and never left the category.
      category: Boolean(categoryResolution.kind === "resolved" || (category && category.trim().toLowerCase() !== "all")),
      other_countries: Boolean(countryCodeParam && countryCodeParam.trim() && countryCodeParam.trim().toLowerCase() !== "all"),
    });
    // The work-model chip filters in the query, and the tail is the one state that clears it, so the tail must be able
    // to name it: an on-site row under a "Remote" chip that says nothing is the same silent widening in a different
    // coat. It is not a rung, so it does not appear in `plannedRungs`.
    const workModelActive = Boolean((workModelParam && workModelParam.trim().toLowerCase() !== "all") || remoteOnly);
    const servedIds = new Set<string>((rows as any[]).map((r: any) => String(r.id)));
    // 0 is the strict query. A cursor written before the ladder existed carries no rung and decodes as 0, so an old
    // cursor continues the strict page instead of erroring or restarting the list.
    const startRung = cursor?.rung ?? 0;
    // A rung batch is never served from the strict pool's page window (the rule /api/jobs/recommended already follows).
    // The strict page that ended in a rung row left the pool EXHAUSTED below its own anchor - that is why the ladder ran
    // at all - so a row the strict read returns below a RUNG anchor is a row this walk already served. Measured on the
    // one-rung change before this line: page two came back [strict-1, category-1] with strict-1 already on page one, and
    // it would have come back again on every rung page after it. Dropping them here is what stops one rung per batch
    // from turning into repeats; nothing is lost, because a short strict page means there is no unserved strict row left.
    if (startRung > 0 && !rowsCache.hit && sessionServed === null) rows = [];
    // A page-number request carries no anchor, so the rung read below would start at the relaxed set's own top on every
    // page: page N then re-serves the window page N-1 already gave, and that window can hold strict rows the first pages
    // already served - the same shape as row 271's seven repeats. Measured live on de09ba22df8a, country IN + category
    // writing: pages 8, 9 and 10 identical id for id, while the relaxed set still had rows left. The cursor path's
    // anchor is the row its walk stopped on; here it is the strict set's last row, and the rung read starts below it,
    // offset by the rows the pages before this one already served. A cursor request needs none of this.
    let pageNumberAnchor: { posted_at: string | null; id: string } | null = null;
    let rungFrom = 0;
    let pageNumberRefused = false;
    if (ladderOn && sessionServed === null && !rowsCache.hit && !isEligibilityFilterActive && excludedSkillKeys.length === 0
      && !isMultiWord && !cursor && from > 0 && !locationFilterActive() && !deadlineCutPage && !budgetCutPage) {
      if (rows.length > 0) {
        // The strict set ended inside this page, so its last row is the anchor and nothing has to be skipped.
        const lastServed: any = rows[rows.length - 1];
        pageNumberAnchor = { posted_at: cursorTs(lastServed.posted_at) ?? null, id: String(lastServed.id) };
      } else {
        // The page came back empty, so the strict set ended on an earlier page and this request has to find it: the
        // set's size says how far into the relaxed rows the page starts, its last row is where the rung read starts.
        // Both reads run under the rungs' budget. A read that cannot answer leaves the page at its honest end, because
        // repeating the window the page before it served is the one answer that is certainly wrong.
        const countOutcome = await boundedLadderQuery(buildSearchQuery("exact", null, 0, 1), "strictCount");
        const counted = countOutcome.ok ? (countOutcome.value as any)?.count : null;
        const strictTotal = typeof counted === "number" ? counted : null;
        if (strictTotal === null) pageNumberRefused = true;
        else if (strictTotal === 0) {
          // No strict rows at all: the page is a position in the relaxed set, read from its own top.
          rungFrom = from;
        } else {
          const anchorOutcome = await boundedLadderQuery(buildSearchQuery(null, null, strictTotal - 1, 1), "strictAnchor");
          const anchorRow: any = anchorOutcome.ok ? ((anchorOutcome.value as any)?.data || [])[0] : null;
          if (!anchorRow) pageNumberRefused = true;
          else {
            pageNumberAnchor = { posted_at: cursorTs(anchorRow.posted_at) ?? null, id: String(anchorRow.id) };
            rungFrom = Math.max(0, from - strictTotal);
          }
        }
      }
    }
    // A page-number page that never located its position does not run the ladder (21 Dec). The block above computes
    // the position and requires both cuts clear, so a budget-cut page keeps pageNumberAnchor null and rungFrom 0 - and
    // the ladder would then read the relaxed set from its own top and serve page 1's rows as this page's, which is
    // exactly what page 2500 did. With no position there is no honest page to build, so the walk ends here the same way
    // a failed count ends it.
    // Only the budget cut, because that is the skip this rule is about: the position block requires both cuts clear and
    // the ladder only the deadline one, so a budget-cut page is the one that reaches the ladder without a position. A
    // deep page skipped for another reason - a location filter, for instance - is served by the narrowed window on
    // purpose (ladderFloorServe pins that), and refusing it here would take away a page that works.
    // Any page-number page that reached the ladder without a position, not only a budget-cut one: the position block also
    // stands down when a location filter is active, and that third way in was the hole. Measured live on 01fe49c878e4,
    // 22 Dec: `location=Kohima` returned the SAME 25 rows for pages 1, 2, 3, 2500 and 2501 - every page of a small city's
    // search repeated the first, which is an endless feed of one screen. With no position there is no honest page to
    // build, so the walk ends the way a failed count ends it.
    if (rows.length === 0 && from > 0 && !cursor && pageNumberAnchor === null && rungFrom === 0) pageNumberRefused = true;
    if (ladderOn && sessionServed === null && !rowsCache.hit && !isEligibilityFilterActive && excludedSkillKeys.length === 0
      && !pageNumberRefused
      // A page the handler's deadline cut is not a short page: the scan ran out of TIME, not out of rows, so there is
      // nothing to widen and no time to widen it. Stepping a rung here is what lost the rows on the first honest run of
      // this path - the cut page was built, then one unbounded rung query hung and the outer race answered 503 with
      // nothing (18 Dec). The budget cut keeps its ladder: it still has the floor and the send left to spend.
      && !deadlineCutPage && !industryActive && rows.length < pageSize) {
      const rungs = plannedRungs;
      if (rungs.length > 0) {
        const baseProvenance = new Map<string, { tier: number; relaxations: Relaxation[] }>(
          rows.map((r: any) => [String(r.id), { tier: 0, relaxations: [] as Relaxation[] }]),
        );
        for (const [id, provenance] of tierProvenance ?? []) baseProvenance.set(id, provenance);
        tierProvenance = baseProvenance;
        // The tail's own accounting: what this page already served, not what the strict scan returned.
        const have = servedIds;
        // One entry per rung, and no entry for a filter that is not one: keying this map by LadderRung is what makes
        // "a rung that clears a filter the reader can see and that is not a rung" impossible to write by accident.
        // The category is a rung again (settled 14 Dec, wired 15 Dec): it is planned second to last, after place, and it
        // can never clear before place because the order comes from LADDER_RUNGS. This route now passes the category flag,
        // so the entry below is live: a category search that has exhausted its own rows widens the category before it
        // widens the country, and every row it adds says which filter gave way.
        const cleared: Record<LadderRung, Partial<FilterBar>> = {
          job_type: { jobType: "" }, seniority: { level: "", experience: "" }, place: { location: "" },
          category: { category: "" },
          other_countries: { countryCode: "", location: "" },
        };
        const firstRungIndex = Math.max(0, startRung - 1);
        // A page-number request locates its position from the strict set's last row and an offset into the FIRST rung
        // below it. A second rung's position cannot be located that way - its offset would be relative to its own top,
        // and the pages before this one may have consumed a different number of rows from every rung in between - so
        // this walk serves one rung and, if the page is still short, ends and says so instead of restarting a rung at
        // its top and repeating rows an earlier page already served.
        const pageNumberWalk = pageNumberAnchor !== null || rungFrom > 0;
        const ladderDeadline = Date.now() + LADDER_BUDGET_MS;
        let rungsWalked = 0;
        for (let i = firstRungIndex; i < rungs.length && rows.length < pageSize; i++) {
          if (Date.now() > ladderDeadline) break;
          if (rungsWalked >= MAX_RUNGS_PER_PAGE) {
            // Stopped at the cap with the page still short. The cursor below carries the walk on, and the rows already
            // added carry the relaxed labelling, so the page never passes as a plain full-looking list.
            log.warn("search rung walk capped", { rungsWalked, rows: rows.length, pageSize });
            break;
          }
          rungsWalked++;
          const rung = rungs[i];
          // The rung the cursor came from continues from that anchor; a rung reached mid-page starts at its own top.
          // A page-number request's anchor is the strict set's last row, found above.
          const rungAnchor = i === firstRungIndex ? (cursor ?? pageNumberAnchor) : null;
          filterBar = { ...strictFilterBar, ...cleared[rung] };
          try {
            const need = pageSize - rows.length;
            const rungQuery: any = buildSearchQuery(null, rungAnchor, rungFrom, need + 1, undefined, undefined, undefined, rungAnchor ? rungFrom : 0);
            // The offset belongs to the first rung read: the rows it skips are the ones the pages before this one
            // served, and every rung after this one starts at its own top.
            rungFrom = 0;
            // The scan's budget, not a new one: a rung that cannot answer in the time left is dropped and the page keeps
            // what the strict scan found (18 Dec).
            const rungOutcome = await boundedLadderQuery(rungQuery, `rung${i + 1}`);
            if (!rungOutcome.ok) {
              ladderBudgetDropped = true;
              log.warn("search rung dropped: the scan budget is spent", { rung });
              break;
            }
            const rungResult: any = rungOutcome.value;
            if (rungResult?.error || !Array.isArray(rungResult?.data)) continue;
            const fresh = (rungResult.data as any[]).filter((r) => !have.has(String(r.id)));
            // T7: the country rung holds worldwide/open remote only - never a restricted region or an on-site row.
            const usable = rung === "other_countries"
              ? fresh.filter((r) => r.remote === true && (r.remote_scope === "worldwide" || r.remote_eligibility === "worldwide"))
              : fresh;
            // Dry below this anchor: nothing was served, so stepping on does not mix two rungs on the page.
            if (usable.length === 0) {
              if (pageNumberWalk && i < rungs.length - 1) {
                // A rung below this one is still planned, and a page number cannot say where inside it this page
                // starts; end the page rather than restart that rung at its top and repeat rows an earlier page
                // already served.
                pageNumberRefused = true;
                break;
              }
              continue;
            }
            for (const r of usable.slice(0, need)) {
              have.add(String(r.id));
              rows.push(r);
              tierProvenance.set(String(r.id), { tier: i + 1, relaxations: [RUNG_RELAXATION[rung]] });
              ladderAdded++;
            }
            // On to the next rung: one that answered short is narrow, not stingy, and the next one is broader. The
            // loop's own conditions end the walk when the page is full, the rungs run out, or the cap is reached.
            // A page-number walk stops here: the rung it just read is the only one it can locate a position in.
            if (pageNumberWalk && rows.length < pageSize && i < rungs.length - 1) {
              pageNumberRefused = true;
              break;
            }
            continue;
          } finally {
            filterBar = strictFilterBar;
          }
        }
        if (ladderAdded > 0) {
          // The next page continues from the last row served, in that row's rung.
          const lastRow: any = rows[rows.length - 1];
          if (lastRow) {
            const lastTier = tierProvenance.get(String(lastRow.id))?.tier ?? 0;
            nextCursor = encodeCursor(cursorTs(lastRow.posted_at), lastRow.id, { ...(cursorKeyOpts(lastRow) ?? {}), rung: lastTier });
            // A page that stopped on a rung can come back SHORT, because that rung had only a few rows left. That is the
            // shape of one rung per batch, not the end of the list, so the promise is made whenever a rung served a row:
            // the cursor always carries somewhere to ask from - this rung below its anchor, then the next rung, then the
            // tail. The client treats this flag and the cursor as the authority and never the page's length
            // (service.ts:949 only falls back to `rows.length >= pageSize` when the field is absent; page.tsx:2278 proves
            // the end from `!nextCursor && !hasNextPage`). A short page read as "no more jobs" would be worse than the
            // mixing this replaces, and it is the same failure as the 106-card stop.
            hasNextPage = rows.length >= pageSize || ladderAdded > 0;
          }
        }
      }
    }

    // ---- The tail: the list does not end (owner, 13 Dec: "list khatma n hone wale") ----------------------
    // /api/jobs/recommended continues past its composed ladder into rows that are not matches for the reader's
    // filters, served with no score and no claim of a match. This is the same state for search: once the strict page
    // and every softer rung are exhausted, the page continues newest-first past the oldest row served, with every
    // soft filter cleared. Two things are NOT cleared, because they are not preferences: the reader's country (an
    // ineligible row cannot appear at all) and the salary floor (a stated floor is not something the feed overrules).
    // Removed with the tail, the page simply ends where it used to - which is what the test pins.
    // The keyset sort only. Under the match sort the page order is a score order and a posted_at anchor does not
    // describe it, so a "continue past the oldest row" query would re-serve rows this walk already saw - measured:
    // 40 rows served over a 36-row corpus. The match sort is served by /api/jobs/recommended anyway (#2011).
    // An eligibility-filtered read gets the tail too, and its query carries the eligibility predicate
    // (eligibilityOrFilter, the clause /api/jobs/recommended's pool query uses) so the DATABASE drops the rows this
    // reader cannot take. That is the decision on the bounded scan, and it is deliberate rather than a raised bound:
    // the scan stays at 5 windows x 100 rows, because widening it is what made a degraded page slow (the p50 that
    // #2213 reverted), and the tail costs one extra page-sized query whose predicate is indexable. A tail that
    // filtered eligibility only in memory would fetch a page of rejects and leave the page short again, which is the
    // state the reader must never see. The in-memory check below stays as the authority it always was.
    // A page a rung served from is never topped up from the tail: that would put a second, broader batch on the same
    // page, and it would overwrite the cursor with the tail's tier, so the rungs still ahead would be skipped entirely.
    // The tail fills a page only when no rung served a row on it - the state where the ladder has nothing left to say.
    if (ladderOn && sortByParam === "newest" && sessionServed === null && !rowsCache.hit && rows.length < pageSize && ladderAdded === 0
      // A page-number request whose position could not be located is finished: the tail would read from the top of the
      // feed with no anchor, which is the repeat this whole path exists to stop.
      && !pageNumberRefused) {
      const anchorRow: any = rows.length > 0 ? rows[rows.length - 1] : null;
      const tailNeed = pageSize - rows.length;
      // The date window is NOT cleared here (main, 20 Dec 2026). It stopped being a rung for the same reason: a row
      // outside the reader's window is the one mismatch a card cannot reveal, so a page that fills from older rows
      // looks like an answer to "last 24 hours" and is not one. The tail still clears every filter a card CAN reveal -
      // the job type, the level, the place, the category - so the list still never ends inside the window the reader
      // asked for; it ends at the window's own edge, which is the one boundary the reader chose and can see.
      const tailFilters: FilterBar = {
        ...strictFilterBar, workModel: "", remoteOnly: false, jobType: "", level: "", experience: "",
        location: "", category: "",
      };
      // What the tail row stands on: every rung this request planned, plus each filter the tail clears that is not a
      // rung - the category and the work model. All of them are filters the reader set and the tail gave way on, so a
      // tail row must name every one: the list of reasons is the whole difference between a broader match and a row
      // that looks like a match with no number on it. The rungs are read from the plan, not from the ladder's own
      // bookkeeping, because the ladder does not run on an eligibility, industry or excluded-skill read - and those
      // are exactly the reads whose tail would otherwise arrive with an empty list and a score.
      const tailRelaxations: Relaxation[] = Array.from(new Set<Relaxation>([
        ...plannedRungs.map((r) => RUNG_RELAXATION[r]),
        ...(category && category !== "all" ? (["category"] as Relaxation[]) : []),
        ...(workModelActive ? (["work_model"] as Relaxation[]) : []),
      ]));
      const tailTier = tailRelaxations.length > 0 ? plannedRungs.length + 1 : 0;
      const previousFilterBar = filterBar;
      filterBar = tailFilters;
      try {
        // Where the tail continues from: the last row served, else the request's cursor, else the boundary the
        // strict scan stopped at. That last one matters on a page that came up empty - an eligibility read that
        // scanned its bound and found nothing has already advanced past everything it read, so starting the tail at
        // the top of the feed would only re-read the rows the scan rejected.
        const scanBoundary = !anchorRow && !cursor && nextCursor ? decodeCursor(nextCursor) : null;
        const tailAnchor = anchorRow
          ? { posted_at: cursorTs(anchorRow.posted_at) ?? null, id: anchorRow.id }
          : cursor
            ? { posted_at: cursor.posted_at ?? null, id: cursor.id }
            : scanBoundary
              ? { posted_at: scanBoundary.posted_at ?? null, id: scanBoundary.id }
              : null;
        // The tail honours the page's own offset for the same reason the rungs do: with no anchor and a deep page, a
        // read from 0 serves the top of the corpus as if it were that page - which is how page 1000 came back with two
        // rows after the rungs had correctly found nothing. A cursor anchor already carries where to continue from.
        const tailFrom = tailAnchor ? 0 : from;
        let tailQuery: any = buildSearchQuery(null, tailAnchor, tailFrom, tailNeed + 1);
        // Eligibility in the query as well as in memory. The strict page can filter in memory because its scan is
        // bounded; the tail's job is to fetch past what the filters match, so without the clause a reader whose
        // eligible rows sit far below the scan window gets a tail of rows that are all ineligible and an empty page
        // again. The clause is the one /api/jobs/recommended's pool query already uses (route.ts:595). The in-memory
        // check below stays as the authority it always was - eligibility.ts decides, this clause only narrows.
        if (isEligibilityFilterActive) {
          tailQuery = tailQuery.or(eligibilityOrFilter(normalizedUserCountries.codes, normalizedUserCountries.names));
        }
        const tailOutcome = await boundedLadderQuery(tailQuery, "tail");
        if (!tailOutcome.ok) ladderBudgetDropped = true;
        const tailResult: any = tailOutcome.ok ? tailOutcome.value : { error: { message: "scan budget spent" } };
        if (tailResult?.error || !Array.isArray(tailResult?.data)) {
          log.warn("search tail query failed; the page ends where the rungs ended", { error: tailResult?.error?.message });
        } else {
          const freshTail = (tailResult.data as any[]).filter((r) => !servedIds.has(String(r.id)));
          // Eligibility holds here exactly as it holds on the strict page: same predicate, same country list.
          const usable = isEligibilityFilterActive
            ? freshTail.filter((r) => isJobEligible(r, normalizedUserCountries.codes, { filterEnabled: true }))
            : freshTail;
          const take = usable.slice(0, tailNeed);
          if (take.length > 0) {
            const baseProvenance = tierProvenance ?? new Map<string, { tier: number; relaxations: Relaxation[] }>(
              (rows as any[]).map((r: any) => [String(r.id), { tier: 0, relaxations: [] as Relaxation[] }]),
            );
            for (const r of take) {
              rows.push(r);
              servedIds.add(String(r.id));
              // The terminal state says so: every rung, so the card can say why it is here and print no number.
              baseProvenance.set(String(r.id), { tier: tailTier, relaxations: tailRelaxations });
            }
            tierProvenance = baseProvenance;
            const lastTail: any = rows[rows.length - 1];
            nextCursor = encodeCursor(cursorTs(lastTail.posted_at), lastTail.id, { ...(cursorKeyOpts(lastTail) ?? {}), rung: tailTier });
            hasNextPage = rows.length >= pageSize;
          }
        }
      } catch (err) {
        log.warn("search tail threw; the page ends where the rungs ended", { error: err instanceof Error ? err.message : String(err) });
      } finally {
        filterBar = previousFilterBar;
      }
    }

    // Diversify the ORDER, not the page (companyOrder.ts). A company posting nineteen jobs used to fill nineteen of
    // the fifty rows here, and the per-page cap that "fixed" it moved its fourth row to the end of the page: the page
    // stopped being a slice of one ordered set, and once the page was a keyset slice a moved row could fall past the
    // cursor and never be served at all. The rank is computed over the membership pool this route already reads for
    // the session, so it costs one in-memory sort and no extra scan; page 1 then fetches its ids by primary key.
    // Session page 1: freeze the membership (page 1's rows as served, then the rest of the same query).
    let sessionOpened: OpenedSearchSession | null = null;
    if (sessionKey && binding && sessionServed === null && page === 1 && !cursorParam && hasNextPage && rows.length === pageSize) {
      try {
        const memberCols = `id, company_id, verified, posted_at, location, remote, remote_scope, remote_eligibility, country_code${hasServiceKey ? ", country" : ""}${needsSkillsForExclusion ? ", skills" : ""}`;
        const { data: mData, error: mErr } = await withDbTiming(buildSearchQuery(null, null, 0, MAX_MEMBERS + 1, memberCols));
        if (!mErr && Array.isArray(mData)) {
          const raw = ((mData as any[]).slice(0, MAX_MEMBERS))
            .filter((r) => !needsSkillsForExclusion || !excludesSkill(r));
          const eligible = isEligibilityFilterActive ? raw.filter((r) => isJobEligible(r, normalizedUserCountries.codes, { filterEnabled: true })) : raw;
          const ranked = rankByCompany(eligible as any[]);
          const page1Ids = ranked.slice(0, pageSize).map((r: any) => String(r.id));
          const { data: p1Data, error: p1Err } = await withDbTiming(buildSearchQuery(null, null, 0, pageSize).in("id", page1Ids));
          if (!p1Err && Array.isArray(p1Data)) {
            const byId = new Map((p1Data as any[]).map((r: any) => [String(r.id), r]));
            const served = page1Ids.map((id) => byId.get(id)).filter(Boolean) as any[];
            if (served.length === pageSize) {
              rows = served;
              // If the client loses the session and resumes from the cursor, that cursor must not re-serve a row page
              // 1 already showed: it sits below the oldest row served here.
              const oldest = rows.reduce((a: any, b: any) =>
                new Date(String(cursorTs(a.posted_at))).getTime() <= new Date(String(cursorTs(b.posted_at))).getTime() ? a : b);
              nextCursor = encodeCursor(cursorTs(oldest.posted_at), oldest.id, cursorKeyOpts(oldest));
            }
          }
          sessionOpened = await openSearchSession({
            page1Ids: rows.map((r: any) => String(r.id)),
            membershipIds: ranked.map((r: any) => String(r.id)),
            moreBeyondFetch: mData.length > MAX_MEMBERS,
            binding,
            secret: sessionKey,
            pageSize,
            now: Date.now(),
          });
        }
      } catch (sessionErr: any) {
        log.warn("search session not opened; keyset cursor only", { error: sessionErr?.message || String(sessionErr) });
        sessionOpened = null;
      }
    } else if (page === 1 && !cursorParam && sessionServed === null && !hasNextPage) {
      // No session to rank over AND nothing leaves the page: rank the page itself. Nothing can become unreachable,
      // because the page is the whole result set. A page a cursor continues is left in keyset order (22 Dec): ranking it
      // moved a company's later rows to the END of the page, which is the row the reader saw at position 18 belonging at
      // position 1 - and it made the page a set the cursor could not describe, because the cursor is one row of the
      // served order and a page that is not that order leaves rows unreachable or repeated. Measured live on 17c12e6c:
      // `location=Kohima` served 21 rows descending and then four rows dated 18:18, 17:13, 17:08 and 17:50 after one
      // dated 17:06. The pool-ranked session path above is where company diversification belongs; it ranks the whole
      // membership, not a page that a walk has to continue from.
      rows = rankByCompany(rows as any[]);
    }

    // One structured line per load, only when asked for, so a feed anomaly is pinned from the request itself: the
    // params as received, whether the service key was present (it decides the table), which query shape ran, and the
    // ids that came back. No PII, no bodies, nothing a caller did not already send.
    // Declared here so the response below can echo it: the header is what a load reads without anyone needing to tail
    // logs. Temporary diagnostic surface, gated on the same explicit param, and it goes when the engine question does.
    let diagHeader: string | null = null;

    if (searchParams.get("diag") === "1") {
      // The line names internal routing (which query shape ran, whether the service key is present, the table
      // behind the read), so it answers only to the signed-in owner. Anyone else gets the ordinary response:
      // no header, no log line.
      const diagSession = await verifyAdminSession(req).catch(() => null);
      if (diagSession?.isAdmin) {
        const diagFacts = {
          params: {
            // Aliases included: a caller using search/salary_min/source_type would otherwise report null for a param
            // the route did resolve, which would mislead whoever reads this line.
            q: searchParams.get("q") ?? searchParams.get("search"),
            page,
            pageSize,
            salaryMin: searchParams.get("salaryMin") ?? searchParams.get("salary_min"),
            salaryMinCurrency: searchParams.get("salaryMinCurrency") || searchParams.get("salaryCurrency"),
            company: searchParams.get("company"),
            sourceType: searchParams.get("sourceType") ?? searchParams.get("source_type"),
            sort: searchParams.get("sortBy"),
            cursor: Boolean(cursorParam),
          },
          hasServiceKey,
          isPro: Boolean(isPro),
          targetTable,
          queryShape,
          rowCount: rows.length,
          ids: rows.map((r: any) => String(r.id)),
        };
        log.info("[jobs/search] feed shape", diagFacts);
        // A Response header value must be Latin-1, and JSON.stringify leaves non-Latin1 characters raw, so a Hindi or
        // Chinese query would throw here and the catch would turn an instrument into a 500. The product's market is
        // India: a feed investigation hits a Hindi query within minutes. URI-encoded JSON is plain ASCII and decodes
        // back to the same object.
        diagHeader = encodeURIComponent(JSON.stringify(diagFacts));
      }
    }

    // Non-Pro responses never carry the real company_id: they get an opaque keyed hash instead (fails closed).
    let listGroupIds = new Map<string, string>();
    if (!(isPro && hasServiceKey)) {
      try {
        listGroupIds = await buildCompanyGroupIdMap(rows.map((r: any) => r.company_id), getRuntimeEnv(COMPANY_GROUP_SECRET_ENV, cfEnv));
      } catch (groupErr: any) {
        log.error("company group secret unavailable; refusing non-Pro response", { error: groupErr?.message || String(groupErr) });
        return NextResponse.json(
          { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
          { status: 503 }
        );
      }
    }

    // One read of job_descriptions for the ids on this page, before anything reads a row: the payload's description
    // field, the experience chip, the Pro keywords and the score all derive from the same row object, so hydrating it
    // once here is what makes search answer the way the pro route answers.
    // Pro and any reader whose card prints a number (scoreReadsSkills), the same population the single-id branch
    // hydrates for at its readsScoreInputs gate: the score reads the posting's text, jobs.description is empty for
    // almost every row, and without this a Free reader with a resume was scored over an empty description on the card
    // and over the real text in the detail. Measured before this line: 2 of 50 rows still disagreed after the skills
    // column landed (build ac2a81ec61c1), and the two score revisions differed in the description value.
    // Guests and readers with no resume signals still skip it: their payload masks the description and their card
    // prints no number, so the read would be cost without benefit.
    if ((isPro || scoreReadsSkills) && Array.isArray(rows) && rows.length > 0) {
      const pageDescMap = await withDbTiming(loadJobDescriptionsMap(supabaseAdmin, rows.map((r: any) => r.id)));
      for (const r of rows as any[]) {
        r.description = resolveDescription(r.description, pageDescMap.get(r.id));
      }
    }

    // Owner, 19 Dec (via main): this route served a signed-in Free reader every card masked - no open row at all -
    // because the five the feed opens were only ever built on /api/jobs/recommended. A reader whose sort is not
    // "match" lands here (service.ts:702), and Load more does too, so the rule has to hold at this response boundary
    // as well. Same helper, same count, one place.
    const openRowIdSet = new Set<string>(openRowIdsForPage(rows as any[], { enabled: Boolean(userId) && !isPro, page, roleKey: (row: any) => cardKey({ id: String(row.id), company: row.company ?? null, companyGroupId: row.company_id ? String(row.company_id) : (row.companyGroupId ? String(row.companyGroupId) : null), title: row.title ?? null }) }));

    let formattedJobs = rows.map((row: any) => {
      const resolvedLogo =
        row.logo_url || row.logoUrl || row.companies?.logo_url || null;
      const originalSalary = formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period) || row.salary_text || null;
      const displaySalary = preferredCurrency
        ? (formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period, { displayCurrency: preferredCurrency }) || row.salary_text || null)
        : originalSalary;
      const resolvedRoleCategory =
        row.role_category || detectRoleCategory(row.title, row.category, isPro && hasServiceKey ? row.skills : null);
      // Stored top_keywords are derived from the locked description: non-Pro gets title-only keywords.
      const resolvedTopKeywords = isPro && hasServiceKey && Array.isArray(row.top_keywords) && row.top_keywords.length > 0
        ? row.top_keywords.slice(0, 8)
        : extractTopKeywords(
            row.title,
            isPro && hasServiceKey ? row.description : null,
            isPro && hasServiceKey ? row.skills : null,
            8
          );

      const resolvedCompanyIndustry = isPro && hasServiceKey ? (row.companies?.industry ?? null) : null;
      if (isPro && hasServiceKey) {
        const resolvedCompanyCategory =
          row.companies?.category ||
          detectCompanyCategory(
            row.company || row.companies?.name,
            row.company_slug,
            row.companies?.canonical_domain || row.companies?.domain,
            row.country_code
          );
        const resolvedDomain =
          row.canonical_domain ||
          row.companies?.canonical_domain ||
          row.companies?.domain ||
          null;
        return withLockedFields({
          id: row.id,
          title: row.title || "Untitled Position",
          company: row.company || row.companies?.name || "",
          companyId: row.company_id || null,
          company_id: row.company_id || null,
          location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
          date: formatPostedDate(row.posted_at || row.created_at),
          salary: displaySalary || originalSalary || "",
          salary_display: displaySalary,
          salary_original: originalSalary,
          category: row.category || "other",
          role_category: resolvedRoleCategory,
          company_category: resolvedCompanyCategory,
          company_industry: resolvedCompanyIndustry,
          company_domain: resolvedDomain,
          canonical_domain: resolvedDomain,
          domain: resolvedDomain,
          top_keywords: resolvedTopKeywords,
          remote: Boolean(row.remote),
          is_remote: Boolean(row.is_remote ?? row.remote),
          remoteScope: row.remote_scope || undefined,
          remoteEligibility: row.remote_eligibility || undefined,
          country: displayCountry(row.country_code, row.country),
          type: wireJobType(row.job_type),
          directSource: Boolean(row.verified ?? true),
          applyUrl: row.apply_url || "",
          applyDestination: classifyApplyDestination(row.apply_url || ""),
          // Lean list row: description stays server-side; the single-job branch above stays complete.
          ...leanProListFields(row),
          scoreRevision: sharedDisplayScore(row, displayAnswers, isPro, scoredAt) === null ? null : scoreInputRevision(row, true, scoredAt, displayAnswers),
          // A widened row prints its number too. Owner, 13 Dec, in his own words: "har time har job ke liye dikhna
          // chahiye" - the score should show for every job. Since the formula computes a real number for a relaxed
          // row rather than a fabricated zero, printing it is honest; the tier still decides the position and the
          // "Broader match" pill still marks it.
          matchScore: sharedDisplayScore(row, displayAnswers, isPro, scoredAt),
          // The card's "why this job matches" block reads these parts. Same call and inputs as the detail's.
          matchBreakdown: sharedDisplayBreakdown(row, displayAnswers, isPro, scoredAt),
          postedAt: row.posted_at || row.created_at,
          firstSeenAt: row.first_seen_at ?? null,
          sponsorLikely: row.work_authorization_requirements?.sponsorship?.status === "stated_yes",
          applicantCount: typeof row.applicant_count === "number" ? row.applicant_count : undefined,
          companyDomain: row.companies?.domain || null,
          companyLogoUrl: row.companies?.logo_url || null,
          logoUrl: resolvedLogo,
          logo_url: resolvedLogo,
          ...(tierProvenance ? { tierProvenance: tierProvenance.get(String(row.id)) } : {}),
        }, lockOn, true);
      }

      // Guest / Free preview format — ZERO paid data leakage
      const withholdPay = withholdsSalary({ isPro, userId });

      const maskedRow = withLockedFields({
        id: row.id,
        title: row.title || "Untitled Position",
        company: "Verified Employer",
        companyGroupId: row.company_id ? listGroupIds.get(row.company_id) ?? null : null,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        date: formatPostedDate(row.posted_at || row.created_at),
        // The same rule as the single-job branch, from the same function. This builder is only reached when isPro is
        // false, so the condition reduces to "no user": !isPro is already true here. It is written the long way anyway,
        // so the two branches cannot disagree if that ever stops being true.
        salary: withholdPay ? "" : (displaySalary || originalSalary || ""),
        salary_display: withholdPay ? null : displaySalary,
        salary_original: withholdPay ? null : originalSalary,
        category: row.category || "other",
        role_category: resolvedRoleCategory,
        company_category: null,
        top_keywords: resolvedTopKeywords,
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
        // The same experience derivation the Pro branch and the detail use, from the full text this query read
        // server-side. The card renders it; the description itself still never leaves the server.
        experience: experienceFact(row),
        applicantCount: typeof row.applicant_count === "number" ? row.applicant_count : undefined,
        skills: [],
        // Same gate, masked shape (#3068): a guest carries no score and a Free reader with no parsed resume carries
        // none, so neither carries a revision either.
        scoreRevision:
          (isPro || userId) && sharedDisplayScore(row, displayAnswers, isPro, scoredAt) !== null
            ? scoreInputRevision(row, false, scoredAt, displayAnswers)
            : null,
        // Signed-in Free: score from non-paid inputs only (owner, 28 Nov). Guests stay null. A widened row prints
        // its number here too, for the same reason as the Pro branch: Pro and Free must not disagree about the same
        // row, which is what the surface parity exists to prevent.
        matchScore: (isPro || userId) ? sharedDisplayScore(row, displayAnswers, isPro, scoredAt) : null,
        // The parts behind that number travel with the row, from the same module the pro list reads, so a card opened
        // from the feed and the same job fetched by id cannot say different things. Guests get neither the number nor
        // the parts; a signed-in Free reader's parts are built from the non-paid inputs their score already used.
        matchBreakdown: (isPro || userId) ? sharedDisplayBreakdown(row, displayAnswers, isPro, scoredAt) : null,
        postedAt: row.posted_at || row.created_at,
        firstSeenAt: row.first_seen_at ?? null,
        logoUrl: null,
        logo_url: null,
        ...(tierProvenance ? { tierProvenance: tierProvenance.get(String(row.id)) } : {}),
      }, lockOn, false);

      // A signed-in reader below their five is told, on the row itself, that this card is masked: the same flag the
      // recommended route sets, so the card reads one signal instead of inferring from an empty field.
      if (!openRowIdSet.has(String(row.id))) {
        return userId && !isPro ? { ...maskedRow, comp_masked: true } : maskedRow;
      }
      // The open rows are read back from the row the server just withheld: the employer's name is the one identity a
      // masked card invents, so it comes from the row itself and nothing here is fabricated. comp_masked false is what
      // the card reads to show the employer, the place and the pay for this row alone.
      return {
        ...maskedRow,
        company: row.company || "",
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        salary: displaySalary || originalSalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
        comp_masked: false,
      };
    });

    // The count is the rule, not this builder's opinion: for a signed-in Free reader exactly OPEN_ROWS_PER_CATEGORY
    // rows of page one stay open and every other row is masked, whatever the map above decided. Pro is untouched and a
    // guest's page carries no open row, because only a row this route marked comp_masked false can be affected.
    // A new array rather than an in-place edit: this list can be the object a shared response cache is holding.
    formattedJobs = enforceOpenRowCount(formattedJobs, {
      paid: isPro,
      signedIn: Boolean(userId),
      page,
      mask: (job: any) => ({
        ...job,
        company: "Verified Employer",
        comp_masked: true,
        logoUrl: null,
        logo_url: null,
        applyUrl: "",
        applyDestination: classifyApplyDestination(""),
        description: "",
        skills: [],
      }),
    });

    log.info("search_timing", {
      cache: opts.revalidate ? "revalidate" : "miss",
      preQueryMs: tAfterCache - tStart,
      queryAndShapeMs: Date.now() - tAfterCache,
      totalMs: Date.now() - tStart,
      countMode: initialCountMode,
      pageSize,
    });
    // Owner, 14 Dec: the category the reader picked decides what the list is; the score decides the order inside it.
    // The search route pages by slice, so this orders the page it serves - a row from another category never sits
    // above one from the category the reader asked for, on any page.
    if (categoryResolution.kind === "resolved") {
      const ordered = orderByExactCategory(formattedJobs as any[], categoryResolution.key);
      formattedJobs.length = 0;
      formattedJobs.push(...ordered);
    }

    // A rung or the tail dropped for budget leaves the page short, and that is not the end of the feed: the reader ran
    // out of what we could afford this time, not out of rows. hasNextPage false there is the "feed ends" lie, so it stays
    // true and the cursor the page already carries continues the walk (18 Dec). With no cursor to continue from, the
    // flag below is the only thing left that can say the page was cut.
    if (ladderBudgetDropped && rows.length < pageSize) {
      // Claim more only when there is somewhere to continue from. The page may hold no rows because the scan's raw rows
      // were all filtered out - the cursor for the position it reached still exists, it was just never encoded - so encode
      // it and the walk moves past them instead of ending. With no position at all there is nothing to ask for, and
      // hasNextPage true would send the page back for the same request forever (18 Dec).
      if (!nextCursor && scanLastRawCursor) {
        nextCursor = encodeCursor(cursorTs(scanLastRawCursor.posted_at), String(scanLastRawCursor.id), cursorKeyOpts(scanLastRawCursor));
      }
      hasNextPage = Boolean(nextCursor);
    }

    // Owner, 13 Dec: the rungs that actually put rows on this page, named the same way as on /api/jobs/recommended.
    // In ladder order, not in the order the page happened to mention them (22 Dec): the page is one merged order now, so
    // the first row that carries a rung is not necessarily the first rung the walk opened. The reader is told which
    // filters gave way in the order they gave way.
    const ladderOrder = new Map<Relaxation, number>(LADDER_RUNGS.map((r, i) => [RUNG_RELAXATION[r] as Relaxation, i]));
    const servedRelaxations = Array.from(new Set(
      formattedJobs
        .flatMap((j: any) => (j.tierProvenance?.relaxations ?? []) as Relaxation[])
        .filter((r: any): r is Relaxation => Boolean(r)),
    )).sort((a, b) => (ladderOrder.get(a) ?? 99) - (ladderOrder.get(b) ?? 99));
    // The third cut, and the one that used to say nothing (20 Dec): a page left short because a rung or the tail was
    // dropped for budget. The reader ran out of what we could afford this time, not out of rows - the same sentence the
    // hasNextPage correction below has been acting on since 18 Dec, and until now the body and the headers never said it.
    // No length test: a drop only ever happens while the page is short (the walk and the tail both run under
    // `rows.length < pageSize`), so if one is ever dropped after the page filled, this flag over-claims and that is the
    // line to look at. The walk's own LADDER_BUDGET_MS break is the same invisibility and is NOT covered here - it needs
    // its own flag and its own cell, and a flag without a cell is not a fix.
    const ladderCutPage = ladderBudgetDropped;
    // One value for why this page is short, computed once and read by both the body and the header.
    const cutReason = cutReasonFor(budgetCutPage, deadlineCutPage, ladderCutPage);
    return NextResponse.json({
      ...occupationSearchFields(formattedJobs, getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),
      ...(servedRelaxations.length > 0 ? { relaxed: { rungs: servedRelaxations, labels: rungLabels(servedRelaxations) } } : {}),
      totalCount: approximateTotalCount,
      totalCountScope,
      // There is room on this page and a floor is still applied: rows below it may be the rest of the feed. The client
      // offers "show jobs below my floor", and that is the only thing that ever sets belowFloor=1.
      ...(salaryFloorActive && !belowFloor && !budgetCutPage && !deadlineCutPage && rows.length < pageSize ? { belowFloorAvailable: true } : {}),
      // Only present when a statement timeout forced a narrower posted_at window: the client can say so.
      ...(windowDaysApplied !== null ? { windowed: true, windowDays: windowDaysApplied } : {}),
      // A page the budget or the handler's deadline cut short: real rows, more behind them, and no total. Named so the
      // client can tell it from a complete page the way the degraded card is told from an empty result (17 Dec). Both
      // the total above and the floor's affordance below are held back for it, because a page that stopped early cannot
      // say how many rows there are or that the floor is what shortened it (18 Dec).
      ...(cutReason ? { partial: true, partialReason: cutReason } : {}),
      // A page-number request past the strict set whose size could not be established: the ladder stood down rather
      // than serving the same window again, so the page ends here and says why it cannot continue by page number.
      ...(pageNumberRefused ? { pagePastStrict: true } : {}),
      // The refusal is the end of this walk, not a note beside a page that carries on: no cursor and no next page,
      // because the next position cannot be located from a page number.
      ...(pageNumberRefused ? { nextCursor: null, hasNextPage: false } : { nextCursor, hasNextPage }),
      hasMore: hasNextPage,
      page,
      pageSize,
      isPro: Boolean(isPro && hasServiceKey),
      ...(entitlementUnknown ? { entitlementUnknown: true } : {}),
      appliedEligibility,
      ...(sessionOpened ? { session: sessionOpened } : sessionServed !== null ? { session: { page: sessionServed } } : {}),
    }, {
      headers: {
        ...(sessionOpened || sessionServed !== null ? { "Cache-Control": "no-store" } : {}),
        ...(diagHeader ? { "X-Jobs-Diag": diagHeader } : {}),
        // Same header the recommended route emits for a windowed page (#1573): one signal for both routes.
        ...(windowDaysApplied !== null ? { "x-cm-windowed": String(windowDaysApplied) } : {}),
        // A cut page said so in the body only, and every instrument we have - curl, the keeper's sweeps, the overnight
        // sampler - reads the status and the headers. A partial 200 with a short list therefore looked exactly like a
        // complete 200 there, and the only degraded answers we ever caught were the ones a header named. Same fact as
        // `partial` + `partialReason` in the body, in the place the monitors can see it: which cut, and why.
        ...(cutReason ? { "x-cm-partial": cutReason } : {}),
        ...(servedRelaxations.length > 0 ? { "x-cm-relaxed": servedRelaxations.join(",") } : {}),
      },
    });
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
        return NextResponse.json({ ...parsed, jobs: [], totalCount: null }, { status: 500 });
      }
    } catch {}
    log.error("fatal error", routeErrorContext("GET /api/jobs/search", err));
    reportRequestErrorToSentry(req, err);
    return NextResponse.json(
      { error: "Internal server error", jobs: [], totalCount: null },
      { status: 500 }
    );
  }
}

// Posted_at windows tried, in order, when a page query hits the 15s statement timeout. Narrowing the candidate set is
// the only lever a code-only change has: the timeout itself is a database setting. Kept short so the retry cannot itself
// run past the route budget.
// One rung only: the existing posted_at retry runs first, then this narrows the same page to the last 30 days. Two rungs
// would mean four page queries on a persistently slow database, each of which can burn the full 15s statement timeout.
const TIMEOUT_RETRY_WINDOW_DAYS = [30] as const;

// The ladder's own budget, separate from the page query's: a short page is filled from at most this much extra work,
// and a slow database stops the widening instead of holding the response. Owner, 13 Dec.
const LADDER_BUDGET_MS = 2500;

const isStatementTimeout = (e: any) =>
  e?.code === "57014" || String(e?.code) === "57014" || (typeof e?.message === "string" && (e.message.includes("57014") || e.message.toLowerCase().includes("statement timeout")));

/**
 * A signed-in answer from this route is about one reader: real company names, salaries and apply links for a Pro
 * reader, a score derived from their own resume, and their own saved preferences deciding the filter. Until now the
 * route pinned a directive only on the session-rotation branch below, so an ordinary authenticated page came back
 * with no Cache-Control at all, and a shared cache was free to keep that answer and hand it to the next reader.
 * The guest answer is a different thing (masked rows, no reader), and docs/cache-posture.md forbids an unconditional
 * public s-maxage here, so this pins the directive exactly where the answer stops being anonymous: on a request that
 * presented a session. An explicit directive already on the response (the rotation branch's no-store) is left alone.
 */
export async function GET(req: Request) {
  const response = await withSearchDeadline(req, (deadlineAt, debug) => handleSearch(req, deadlineAt, debug));
  // A cookie-identified answer is about one reader exactly as a bearer-identified one is: if a shared cache kept it, a
  // guest could be handed a Pro payload, which is worse than the bug this path fixes. The session cookie earns the
  // same directive the bearer does, and Vary names it so a stored guest copy is not a hit for a cookie request.
  const cookieSession = hasSessionCookie(req);
  if ((carriesReaderSession(req) || cookieSession) && !response.headers.has("Cache-Control")) {
    response.headers.set("Cache-Control", "private, no-store");
  }
  appendVaryAuthorization(response);
  if (cookieSession) appendVaryToken(response, "Cookie");
  return response;
}

/**
 * True when the request carries a Supabase session cookie. The cookie is named `sb-<ref>-auth-token` and chunked as
 * `.0`, `.1` when it is large, so the match allows the chunk suffix. It says a session may be present, not that it is
 * valid - the session read decides that, and answers null when it is not.
 */
function hasSessionCookie(req: Request): boolean {
  const cookie = req.headers.get("cookie") || "";
  return /(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/.test(cookie);
}

/**
 * The reader behind the session cookie, or null.
 *
 * Deliberately narrow: it reads the session the browser already holds, through the same server client the rest of the
 * app uses, and every failure - no cookie, an expired or rotated one, a missing env var - answers null and leaves the
 * request a guest exactly as it was before. It never writes cookies: this route does not rotate a session.
 */
async function readCookieSessionUser(): Promise<{ id: string } | null> {
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const supabase = await createClient();
    const { data } = await supabase.auth.getUser();
    return data?.user ? { id: data.user.id } : null;
  } catch {
    return null;
  }
}

/**
 * Key every answer on the header that decides whose answer it is (main, 19 Dec).
 *
 * The guest answer deliberately carries no Cache-Control: it is the anonymous, cacheable shape, and that stays. But a
 * cache that keeps it by URL alone will hand it to the next request to that URL whatever Authorization that request
 * carries, and a browser that stored a guest copy from an earlier cookie-only request then answers a later bearer
 * request from its own cache - the reader's token sits unused on the request while the page renders the guest body.
 * Measured live on the 19 Dec build: guest 200 with no cache-control and no Vary, bearer 200 with private, no-store.
 * `Vary: Authorization` makes a stored guest copy an invalid hit for a bearer request, and the bearer answer is already
 * unstorable, so neither shape can be served as the other. Nothing else about the guest answer's cacheability moves.
 */
function appendVaryToken(response: Response, token: string) {
  const existing = response.headers.get("Vary");
  if (!existing) {
    response.headers.set("Vary", token);
    return;
  }
  const already = existing.split(",").some((v) => v.trim().toLowerCase() === token.toLowerCase());
  if (!already) response.headers.set("Vary", `${existing}, ${token}`);
}

function appendVaryAuthorization(response: Response) {
  const existing = response.headers.get("Vary");
  if (!existing) {
    response.headers.set("Vary", "Authorization");
    return;
  }
  const already = existing.split(",").some((v) => {
    const t = v.trim().toLowerCase();
    return t === "authorization" || t === "*";
  });
  if (!already) response.headers.set("Vary", `${existing}, Authorization`);
}

/**
 * One wall-clock deadline around the whole handler, the rule this route was missing (17 Dec).
 *
 * Every stage inside has its own budget, and budgets add up: the query budget alone is SEARCH_QUERY_BUDGET_MS
 * (8000), the ladder adds its own, and the reads above the query (auth.getUser, entitlement, preferences, resume)
 * have none at all. A measured page load ran 36,951ms and the platform answered 502 - a failure the client reads as
 * a network error, with no card and no notice. The recommended feed has been wrapped this way since 10-11 Dec; this
 * is the same wrapper, the same default ceiling, and the same answer shape the query budget already returns.
 *
 * The work is not cancelled on expiry (a Response cannot be un-sent); the losing branch is detached inside
 * withResponseDeadline so a late rejection cannot surface after the response went out.
 */
// Module-local on purpose (17 Dec): a route module may export only Next's own entry points, and an extra export is a
// build-time failure that a typecheck never sees. The recommended feed's wrapper is imported from the lib; this one
// needs nothing from the lib but the deadline, so it stays here and the test exercises it through GET.
const SEARCH_WRAPPER_GRACE_MS = 500;

/**
 * Per-request timing trace, off unless the request asks for it (18 Dec).
 *
 * Why it exists: at the failing page-3 position every statement the route issues costs 1.5ms in the database and about
 * 190ms round trip when it is issued alone, yet the same request answers at the 6.5s handler deadline. So the seconds are
 * somewhere between two statements, and the only place the sequence is visible is inside one request. This records, in
 * order, when each statement was issued, how long it took, the gap before the next one, and - the point of the whole
 * thing - whether a statement was issued and never came back before the answer went out. That last fact separates a
 * hanging fetch from a slow query, and it is the one nothing else in the response can say.
 *
 * A reader sees nothing: with no debug header the trace is null, no work is done, and no header is set.
 */
const DEBUG_TIMING_HEADER = "x-cm-debug-timing";
type DebugMark = { name: string; at: number; durMs?: number };
type DebugTrace = {
  t0: number;
  marks: DebugMark[];
  /**
   * Set once the session answered. The trace is a diagnostic for a signed-in reader; an anonymous caller asking for it
   * with `x-cm-debug-timing: 1` gets nothing back (main, 20 Dec 2026: a public timing header tells anyone probing the
   * site how slow each stage is).
   */
  signedIn?: boolean;
};

function wantsDebugTiming(req: Request): boolean {
  const raw = req.headers.get(DEBUG_TIMING_HEADER);
  return raw === "1" || raw === "true";
}

function debugMark(trace: DebugTrace | null | undefined, name: string, durMs?: number) {
  if (!trace) return;
  trace.marks.push({ name, at: Date.now() - trace.t0, durMs });
}

/**
 * The trace as one header value: each mark in the order it happened, its own duration where it has one, the gap between a
 * statement resolving and the next being issued, and an explicit `unresolved` for a statement that was issued and never
 * came back. Names are stable so a log line and a header can be read side by side.
 */
function debugTimingHeaderValue(trace: DebugTrace): string {
  const resolved = new Set(
    trace.marks.filter((m) => m.durMs !== undefined).map((m) => m.name.replace(/_resolved$/, "")),
  );
  const parts: string[] = [];
  let lastResolvedAt: number | null = null;
  for (const m of trace.marks) {
    if (m.durMs !== undefined) {
      parts.push(`${m.name}=${m.durMs}`);
      lastResolvedAt = m.at;
      continue;
    }
    if (m.name.endsWith("_issued")) {
      const base = m.name.slice(0, -"_issued".length);
      if (lastResolvedAt !== null) parts.push(`gap_to_${base}=${Math.max(0, m.at - lastResolvedAt)}`);
      parts.push(`${base}_issued_at=${m.at}`);
      if (!resolved.has(base)) parts.push(`${base}_unresolved`);
      continue;
    }
    parts.push(`${m.name}_at=${m.at}`);
  }
  parts.push(`trace_total=${Date.now() - trace.t0}`);
  return parts.join("; ");
}

/** Attach the trace to whatever answer went out, including the ones the handler never produced itself. */
function withDebugTiming(res: Response, trace: DebugTrace | null): Response {
  // A signed-in reader only: the header is a diagnostic, and an anonymous caller could otherwise ask for it with one
  // request header and learn what each stage of the read costs.
  if (!trace || !trace.signedIn) return res;
  try {
    res.headers.set("x-cm-timing", debugTimingHeaderValue(trace));
  } catch {
    // Immutable headers on a response we do not own: the trace is diagnostic, never a reason to fail the answer.
  }
  return res;
}

async function withSearchDeadline(
  req: Request,
  work: (deadlineAt: number, debug: DebugTrace | null) => Promise<Response>,
): Promise<Response> {
  const debug = wantsDebugTiming(req) ? { t0: Date.now(), marks: [] as DebugMark[] } : null;
  const deadlineMs = resolveResponseDeadlineMs(getRuntimeEnv(SEARCH_DEADLINE_ENV));
  // The instant, not just the length: a stage inside the handler has to stop before this, or its own degraded answer
  // never gets a chance to be sent (17 Dec).
  const deadlineAt = Date.now() + deadlineMs;
  // The handler answers its own deadline now, so this timer is a backstop and must not compete with it: a 500ms grace
  // means the handler always wins its own deadline and this only fires when the handler failed outright (18 Dec).
  const requestStartedAt = Date.now();
  const outcome = await withResponseDeadline<{ kind: "handler"; res: Response } | { kind: "expired" }>(
    async () => ({ kind: "handler", res: await work(deadlineAt, debug) }),
    deadlineMs + SEARCH_WRAPPER_GRACE_MS,
    () => ({ kind: "expired" }),
  );
  // The server's own half of the gap a reader feels: this line is written at the instant the response is handed back, so
  // a client number far above it belongs to the platform or the connection, and a client number close to it belongs to
  // us. Paired with the `serialized` Server-Timing mark, which is when the body existed (18 Dec).
  if (outcome.kind === "handler") {
    requestLog(req).info("search response handed back", { path: "handler", elapsedMs: Date.now() - requestStartedAt, deadlineMs });
    return withDebugTiming(outcome.res, debug);
  }
  // A backstop that fires is a bug, so it says so in the log and in the response rather than looking like a query timeout.
  requestLog(req).error("search wrapper deadline fired: the handler failed to answer its own deadline", { deadlineMs, elapsedMs: Date.now() - requestStartedAt });
  debugMark(debug, "wrapper_expired");
  return withDebugTiming(deadlineResponse(Date.now() - deadlineAt + deadlineMs), debug);
}

/**
 * The answer a request past its ceiling gets: byte-identical to the query budget's own 503 (degradedTimeoutPage) so
 * the page draws the card and the notice it already draws, instead of an unexplained failure.
 */
function deadlineResponse(elapsedMs: number) {
  return NextResponse.json(
    { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
    { status: 503, headers: { "x-cm-degraded": "wrapper-deadline", "Server-Timing": `wrapper-deadline;dur=${elapsedMs};desc="search wrapper backstop"` } }
  );
}

/**
 * The answer when the handler's own deadline arrives with nothing to serve (18 Dec). Distinct from the wrapper's
 * deadlineResponse and from the scan's query-timeout: it carries a Server-Timing mark and a reason that says which
 * bound fired, so the next person reading a 503 can tell the three apart without a deploy.
 */
function handlerDeadlineResponse(elapsedMs: number) {
  return NextResponse.json(
    { degraded: true, jobs: [], totalCount: null, hasNextPage: false, hasMore: false, nextCursor: null },
    { status: 503, headers: { "x-cm-degraded": "handler-deadline", "Server-Timing": `handler-deadline;dur=${elapsedMs};desc="search handler deadline"` } }
  );
}

/** Same signal the handler itself uses to decide the answer is reader-specific: a Bearer session was presented. */
function carriesReaderSession(req: Request) {
  const auth = req.headers.get("authorization") || req.headers.get("Authorization");
  return Boolean(auth && auth.startsWith("Bearer "));
}

async function handleSearch(req: Request, deadlineAt?: number, debug: DebugTrace | null = null) {
  // Platform kill switch (admin, runtime). Fail-open: a flag read problem leaves search serving.
  //
  // Same shape as the recommended feed: the clock starts before the read, `flags` is appended to the answer, and the
  // read is still awaited before anything is served, so a paused platform cannot answer from a cold isolate.
  const startedAt = Date.now();
  // The limiter's round trip starts here, not after the flag read: both are database round trips and neither needs the
  // other's answer, so paying for them one after the other was the route's own cost (21 Dec: 0.26-0.8s of limiter against
  // a 1.8-2.6s request). The verdict is still awaited in the handler before any list query, so shedding is unchanged.
  // The legacy in-process limiter (tests only) and a load-test caller skip the shared call entirely, exactly as the
  // handler does - so a request that never made this call still makes none.
  const limiterPromise = isLegacyLimiter() || loadTestBypass(req) ? null : startSearchIpLimit(req);
  // A promise nothing awaits (a revalidation, or a caller that skips the limiter) must not surface as an unhandled
  // rejection: the handler awaits it when it is used, and this only marks it as handled when it is not.
  limiterPromise?.catch(() => {});
  const stopApp = startTiming();
  const stopFlagRead = startTiming();
  // Which of the three the read paid for, carried into the `flags` mark's desc below (17 Dec). Diagnostic only: the
  // mark keeps its name and its duration, and nothing branches on this.
  let flagSource: FlagReadSource | undefined;
  const paused = await runtimeFlagOn("PLATFORM_JOBS_API_PAUSED", {
    onSource: (source) => { flagSource = source; },
  });
  const flagMs = stopFlagRead();
  if (paused) return appendServerTiming(platformPausedResponse("PLATFORM_JOBS_API_PAUSED"), "flags", flagMs, flagSource);
  // The same two marks the cheap endpoints carry: `app` is this whole request, `db` is the database work inside it,
  // accumulated where each list query is awaited. A slow search then reads as one side or the other.
  const timing = { dbMs: 0, rateLimitMs: 0, dbQueries: 0 };
  // And the point the handler returns a response whose body already exists, so route work can be told apart from what
  // happens to the response afterwards (15 Dec).
  const stopSerialized = startTiming();
  // The handler answers its own deadline, held back by the send reserve so the response has time to go out. The
  // wrapper's timer stays as the backstop, and it firing is now a bug worth an alert rather than the normal answer on
  // the slow path (18 Dec): every bound inside the handler could be outlived by a single statement or by an await above
  // the scan, and the wrapper's answer carries neither Server-Timing nor rows.
  // At the deadline itself, and that is what makes this the outermost bound rather than the answer: the scan's windows
  // stop one send reserve earlier (5,800 with the production numbers) so the rows the scan already holds get formatted
  // and sent here, and the ladder floor keeps its own SEARCH_LADDER_FLOOR_MS bound instead of this one. This race is what
  // answers when nothing inside the handler returned at all - an await above the scan, or a statement that outlived every
  // bound the branch applies (18 Dec).
  const handlerDeadlineAt = deadlineAt;
  // What this handler still has in flight when its own deadline answers. Aborting it is not the same as ignoring it: a
  // detached read keeps the isolate working after the response exists, and the reader waits for the flush. Measured on
  // the #2687 build: the handler answered at 6,500ms and the browser received it at 9,323 / 9,726ms (18 Dec).
  const handlerAbort = new AbortController();
  const work = withRouteSpan("/api/jobs/search", req, () =>
    measureRouteBudget("/api/jobs/search", () => getHandler(req, { timing, deadlineAt, handlerDeadlineAt, abortSignal: handlerAbort.signal, debug, forcedDeadline: forceDeadlineRequested(req, (n) => getRuntimeEnv(n)), limiterPromise }))
  );
  let handlerRaceTimer: ReturnType<typeof setTimeout> | undefined;
  let outcome: { kind: "handler"; res: Response } | { kind: "deadline" };
  try {
    outcome = await Promise.race([
      work.then((res) => ({ kind: "handler" as const, res })),
      new Promise<{ kind: "deadline" }>((resolve) => {
        if (handlerDeadlineAt === undefined) return;
        handlerRaceTimer = setTimeout(() => {
          // Abort first, then answer: the reads behind this response must stop, not be left running.
          handlerAbort.abort();
          resolve({ kind: "deadline" });
        }, Math.max(0, handlerDeadlineAt - Date.now()));
      }),
    ]);
  } finally {
    if (handlerRaceTimer !== undefined) clearTimeout(handlerRaceTimer);
  }
  if (outcome.kind === "deadline") {
    // Nothing inside the handler answered in time, so the reason here is the handler's own bound. Whatever was being
    // waited on - a scan window, an entitlement read, a preferences read - this is the observable answer for it.
    requestLog(req).warn("search handler failed to answer its own deadline; the wrapper backstop did not have to fire", {
      handlerDeadlineAt,
      elapsedMs: Date.now() - startedAt,
    });
    return handlerDeadlineResponse(Date.now() - startedAt);
  }
  const res = outcome.res;
  // The count rides on the mark only when something was counted: a path that never reached the database has a duration
  // worth reading and no count at all, because "zero reads" is a claim we have no evidence for (main, 21 Dec).
  appendServerTiming(res, "db", timing.dbMs, dbReadCountDesc(timing.dbQueries));
  // The limiter's own share, so the gap between `app` and `db` can be read instead of guessed at.
  appendServerTiming(res, "ratelimit", timing.rateLimitMs);
  // Route work ends here: both marks above are inside the handler, and `serialized` is the point its response exists.
  appendServerTiming(res, "serialized", stopSerialized());
  const middlewareMs = middlewareTimingFrom(req.headers);
  if (middlewareMs !== null) appendServerTiming(res, "middleware", middlewareMs, "pre-handler");
  appendServerTiming(res, "app", stopApp());
  return appendServerTiming(res, "flags", flagMs, flagSource);
}
