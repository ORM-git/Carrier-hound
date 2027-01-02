/**
 * The deadline answer: the page a request serves when its handler ran out of time.
 *
 * It lives in its own module because a Next.js route file may export only its HTTP handlers and its route config -
 * `next build` rejects any other export with "does not match the required types of a Next.js Route". Keeping the
 * function here lets the route and its tests import it directly without making it a route export.
 */
import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { viewerTierOf } from "@/lib/jobs/viewerHeader";
import { readSessionCookieToken } from "@/lib/auth/cookieSession";
import { LOCATION_VIEW_REFUSAL, locationFilterNeedsTheTable } from "@/lib/jobs/locationViewGuard";
import { recommendationTiming } from "@/lib/jobs/recommendationTiming";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { jobHasAnySkill } from "@/lib/jobs/skillKey";
import { parseExcludedSkillParams } from "@/lib/preferences/advancedFilters";
import { applyLocationPoolFilter, locationAdmitsRow, resolvePlaceCountryCode } from "@/lib/jobs/locationFilter";
import { jobTypeOrClause } from "@/lib/jobs/jobFilters";
import { buildExperienceLevelOrClause } from "@/lib/jobs/experienceLevels";
import { loadDisplayScoreAnswers, sharedDisplayScore } from "@/lib/jobs/displayScore";
import { scoreInputRevision } from "@/lib/matcher/scoring";
import { scoreBasisOf } from "@/lib/jobs/scoreBasis";
import { NextResponse } from "next/server";
import { normalizeUserCountries as normalizeEligibleCountries } from "@/lib/jobs/eligibility";
import { createLogger } from "@/lib/observability/logger";
import { edgeCacheKey, readEdgePayload, writeEdgePayload } from "@/lib/cache/edgePayloadCache";
import { eligibilityIndexedFilter } from "@/lib/jobs/eligibilityPredicate";
import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { salaryForDisplay } from "@/lib/salary/parser";
import { readStoredDescriptions, resolveDescriptionRead, scoreInputRow, unavailableStoredMap } from "@/lib/jobs/descriptionRead";
import { experienceFact } from "@/lib/jobs/jobFacts";
import { LOCK_LOCATION_SALARY_FLAG, lockLocationSalaryEnabled, withLockedFields } from "@/lib/jobs/lockedFields";
import { openRowIdsForPage } from "@/lib/jobs/openRows";
import { cardKey } from "@/lib/jobs/openingsByCard";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { EXPERIENCE_BANDS_FLAG, YEARS_BANDS_PARAM, experienceBandsEnabled, parseYearsBands, yearsBandsOrExpression } from "@/lib/jobs/yearsBands";
import { displayCountry } from "@/lib/countries";
import { guestFeedCountry } from "@/lib/jobs/feedCountry";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { applyReaderClauses, readerClausePlan, type Carry, type ReaderFilter } from "@/lib/jobs/readerClauses";
import { type Relaxation } from "@/lib/checklist/tierContinuation";
import { rungLabels } from "@/lib/jobs/relaxationLadder";
import { signFeedTailCursor, readFeedTailCursor, readRankedFeedCursor, feedCursorSecret } from "@/lib/pagination/feedTailCursorSigning";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { expandCategoryFilter } from "@/lib/taxonomy";
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

/**
 * Extra rows a paged read fetches while a skill exclusion is active. The exclusion drops rows after the fetch, so
 * the over-fetch is what keeps a page of 25 at 25 when some of the fetched rows list an excluded skill.
 */
const baseLog = createLogger({ context: { route: "/api/jobs/recommended" } });

export const EXCLUSION_OVERFETCH_ROWS = 100;
// bound that remains is per request - a page asks for the rows it needs plus one probe - so no single call
// can run away, while a session can walk as far as it likes.
/**
 * Owner, 11 Dec: how long the degraded page waits for its one cheap read. It runs after a budget has already been
 * spent, so it gets a hard cap of its own - a fallback that can hang is not a fallback.
 */
/** How long the deadline answer may wait for the reader's plan before it answers the retryable state. */
export const DEADLINE_ENTITLEMENT_MS = 700;
export const CHEAP_READ_MS = 2000;
/**
 * What the location-relaxed read needs left on the clock before this answer is allowed to attempt it (22 Dec).
 *
 * The first read is bounded by CHEAP_READ_MS and by whatever is left of the allowance. A read started with less than
 * this left answers null on its own timer, and a null read is indistinguishable from "the table is empty" in the code
 * below - which is the one thing this path must never say when it has not looked. Live, 22 Dec, on a New York read:
 * the handler's own country-bounded read was attempted with `lastresort;dur=0` because the budget was already gone, and
 * that skipped read is what turned into a 503 while it looked like a read that found nothing.
 *
 * 900ms is not a guess: it is LAST_RESORT_BUDGET_MS, the budget the handler gives the same country-bounded newest read
 * (route.ts, `Math.min(CHEAP_FALLBACK_BUDGET_MS, 900)`). The same read gets the same allowance on both paths.
 */
export const LOCATION_RELAXED_READ_FLOOR_MS = 900;
/**
 * Owner, 16 Dec: how long the deadline answer may spend resolving the reader's answers when neither this request nor
 * the one-minute cache has them. It buys the numbers on the cards, and it is bounded because this answer is already
 * late: past the budget the page is composed without scores rather than not composed at all.
 */
export const DEGRADED_ANSWERS_READ_MS = 400;

/**
 * How long the answers a degraded read had to fetch are kept for the next one (20 Dec).
 *
 * It was 60 seconds, and that number is the bug the owner photographed: the handler writes this blob only after its
 * own reads succeed, and when reads are slow for longer than a minute the blob is never there - so the deadline answer
 * scores nothing, every card says "Not scored yet", and it stays that way for as long as the slowness lasts. Measured
 * on the Free feed, 20 Dec: two consecutive loads, both `deadline-fallback`, 25 rows, 0 scored.
 *
 * Hours, not minutes, because the thing being cached is the reader's onboarding answers and resume profile, which
 * change when they edit their profile and not between two page loads - the same reasoning the one-minute value stated
 * for itself. The handler still overwrites this key on every successful resolution, so an edit is picked up on the
 * next load that gets that far; this TTL only decides how long a stale copy may rescue a page that did not.
 */
export const FEED_ANSWERS_CACHE_TTL_SECONDS = 6 * 60 * 60;
/**
 * What the deadline answer may spend once the deadline itself has fired: the plan, the answers, and the one cheap read.
 *
 * Named as one number because it is the difference between the deadline and the ceiling. The request's ceiling is
 * deadline + this allowance + transfer, and today that is 6500 + 3100 = 9600ms. Reducing the allowance is how the
 * ceiling comes down, and that is a reader-visible trade (a complete page later against a degraded page sooner), so it
 * is decided on its merits rather than by editing this line.
 */
export const FALLBACK_ALLOWANCE_MS = DEADLINE_ENTITLEMENT_MS + DEGRADED_ANSWERS_READ_MS + CHEAP_READ_MS;

async function withinBudget<T>(work: PromiseLike<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const answered = Promise.resolve(work).catch(() => null);
    const expired = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); });
    return await Promise.race([answered, expired]);
  } finally {
    // Cleared on every path out - the work answering, the work rejecting, or the budget expiring - so no timer
    // outlives the race. Clearing after the budget already fired is a no-op and cannot cancel a real timeout.
    if (timer !== undefined) clearTimeout(timer);
  }
}

import { applyJobFunctionColumns, jobFunctionFilterArgs, pillBackupArgs } from "@/lib/jobs/jobFunctionFilterV3";
import { SEARCH_DEADLINE_REASON, SEARCH_DEADLINE_SENTENCE } from "@/lib/jobs/feedFailureReason";

/**
 * How long this path will wait for the posting text, in milliseconds.
 *
 * Row 334 (25 Dec 2026): this answer used to build every card with `description: ""` even though it selected the
 * column from the table and the text sits in `job_descriptions` for three rows in four. A reader served a fallback
 * page therefore saw a page of cards with no text - the state the owner reported as the feed looking broken.
 *
 * Deliberately small, and raced rather than awaited: this path only runs because the ranked read already missed its
 * deadline, so a missing description is the correct trade against a slower answer or a 503. A card with no text is
 * recoverable by the reader; a page that times out is not.
 */
const DESCRIPTION_HYDRATE_MS = 400;

/**
 * Everything strictly older than the anchor row, in the tail's own order (posted_at desc, nulls last, id desc).
 *
 * The same predicate getLiveJobs applies (service.ts, applyFeedTailKeyset). It lives here as well rather than being
 * imported from the service module because that module is the browser's path and importing it into this one would pull
 * the whole client surface into the route; the two are pinned to one behaviour by the cells that read both.
 */
function applyTailKeyset<T>(query: T, anchor: { at: string | null; id: string }): T {
  const q = query as any;
  if (!anchor.at) return q.is("posted_at", null).lt("id", anchor.id);
  return q.or(`posted_at.lt.${anchor.at},and(posted_at.eq.${anchor.at},id.lt.${anchor.id}),posted_at.is.null`);
}

export async function cheapDegradedResponse(
  req: Request,
  timing: ReturnType<typeof recommendationTiming>,
  elapsedMs: number,
  budgetMs: number,
  cfEnv?: Record<string, any>,
  resolved: { isPro: boolean | null; userId?: string | null; answers?: any; timingReader?: boolean } = { isPro: null },
  // A snapshot of what the handler collected before the deadline fired, taken synchronously where the response is
  // built. Passed in rather than reached for, so this function stays free of the handler's internals - and so that
  // "read once, never wait" is visible at the call site rather than implied.
  marks: { server: string[]; stage: string[]; on: boolean; requested?: boolean; reasons?: string[] } = { server: [], stage: [], on: false },
  // The absolute moment this answer's own reads must be done by: the request deadline plus the fallback's allowance.
  // Stated as an instant rather than as "time left", because "time left" measured from the deadline that just fired is
  // zero on every expiry, which would silently stop the signed-in answer resolving the plan and the answers at all.
  fallbackDeadlineAt?: number,
): Promise<Response> {
  const fallbackRoomMs = () => (typeof fallbackDeadlineAt === "number" ? Math.max(0, fallbackDeadlineAt - Date.now()) : Number.POSITIVE_INFINITY);
  // Owner, 14 Dec: this answer is composed before the entitlement read has completed, so the one thing it can know is
  // whether the request carried a session. A signed-in reader gets no Free verdict from it. Measured live: a signed-in
  // Pro request that hit this deadline came back isPro:false with 0 of 25 rows scored, so a paying reader was told they
  // were Free. The card already has an honest state for "we do not know" ("Plan unconfirmed"); this path has to say so
  // instead of claiming Free.
  // Identity comes from EITHER credential, exactly as the two routes already do it (`readerToken = bearerToken ||
  // readSessionCookieToken(req)`): a browser carries the session cookie and no header, so reading the header alone made
  // every signed-in reader look like a guest on this path. Measured 22 Dec on build 9bae39be3: a signed-in browser with
  // no headers answered `x-cm-viewer: guest`, personalized false, every card masked, while the next two requests on the
  // same session answered free and personalized - the degraded path was dropping identity, not losing the session.
  // One token and one boolean, so the entitlement read below cannot gate on a different answer than the viewer word does.
  const bearerToken = (req.headers.get("authorization") || req.headers.get("Authorization") || "")
    .replace(/^Bearer\s+/i, "")
    .trim();
  const readerToken = bearerToken || readSessionCookieToken(req) || "";
  const signedIn = Boolean(readerToken);
  // Which of the three sources the answers came from, as one of four state words. Published as a header (20 Dec): the
  // only witness used to be a worker-tail log line, and every diagnosis of "why is this page unscored" tonight was
  // inference from numbers that could not distinguish a cold cache from a reader with no resume. Declared here because
  // the response helper below reads it, and set where the answers are resolved.
  let answersSourceWord: "resolved" | "resolved-empty" | "cache" | "read" | "none" = "none";
  // Marks about this answer's OWN reads, kept apart from the handler's snapshot. `marks` is what the handler collected
  // before the deadline fired; this is what happened after it, and a reader of the header has to be able to tell the
  // two apart - the 22 Dec 503 was misdiagnosed exactly once by reading the handler's `lastresort;dur=0` as "a read
  // that found nothing" when it meant "a read that never ran".
  const fallbackMarks: string[] = [];
  const answer = (body: any, status: number, reason: string, relaxedHeader: string = "none") => {
    timing.finish(status);
    const response = NextResponse.json(body, {
      status,
      headers: {
        "x-cm-degraded": reason,
        // Four state words, nothing about the reader and nothing a caller could act on: where the answers this page was
        // scored with came from, or that there were none.
        "x-cm-answers-source": answersSourceWord,
        // Always present, and `none` only when this answer really did keep every filter the reader set. It used to be
        // hardcoded `none` under a comment saying a degraded page has relaxed nothing, while the read below ignored
        // location, country, level, job type, work model, salary floor, experience and date: the one answer that
        // dropped everything claimed it had dropped nothing, and the page and the feed's end-of-list logic both read
        // this header to decide whether rungs gave way.
        "x-cm-relaxed": relaxedHeader,
        ...(status >= 500 ? { "Retry-After": "2" } : {}),
        // The deadline mark names an internal budget; an unresolved reader gets the coarse total like every other path.
        //
        // AND the stage marks, composed the same way timingHeaderValue composes them. This branch used to build a fresh
        // bare total and never consult the marks at all, so everything collected before the deadline fired was thrown
        // away at the exact moment it mattered: on the deadline-fallback shape - the one the performance lane measures -
        // a request with `x-cm-timing: full` and one without returned the identical bare `total;dur=`. The instrument
        // was dark on the only path it was built for, and every green row in the suite exercised the normal path.
        //
        // `prebuilder` is pushed before any pool work, so it is always present here even when nothing else is known:
        // the fallback can say how long the pre-pool phase took, which is the one span between "request received" and
        // "the query work started" nobody has ever seen on an anonymous read.
        //
        // For a resolved reader this branch used to publish the deadline mark ALONE and drop the collected marks on the
        // floor - so the one reader the instrument exists for got a deadline answer with nothing in it, which reads as
        // a complete instrument that found nothing rather than as a truncated one. It now composes what was collected,
        // and when nothing was, it says which of the two reasons applies: the identity never confirmed (so the marks
        // were never switched on), or they were on and the deadline simply arrived before anything was measured.
        "Server-Timing": resolved.timingReader
          ? [
              `deadline;dur=${Math.round(elapsedMs)};desc="budget ${budgetMs}"`,
              ...marks.server,
              ...marks.stage,
              ...fallbackMarks,
              ...(marks.reasons ?? []),
              ...(marks.server.length + marks.stage.length > 0
                ? []
                : marks.on
                  ? [`marks;dur=0;desc="none collected before deadline"`]
                  : marks.requested
                    ? [`marks;dur=0;desc="unavailable: deadline before identity"`]
                    : []),
            ].join(", ")
          : marks.on
            ? [`total;dur=${Math.round(elapsedMs)}`, ...marks.server, ...marks.stage, ...fallbackMarks, ...(marks.reasons ?? [])].join(", ")
            : [`total;dur=${Math.round(elapsedMs)}`, ...fallbackMarks, ...(marks.reasons ?? [])].join(", "),
      },
    });
    response.headers.set("X-CM-Request-ID", timing.requestId);
    response.headers.set("Cache-Control", "private, no-store");
    // The same witness the route publishes, on the answer a reader gets when the route ran out of time. Here it is
    // read from the request itself: a bearer that arrived but could not be resolved answers "unknown", which is the
    // state that reads on screen exactly like a guest page and was misdiagnosed as one.
    response.headers.set("x-cm-viewer", viewerTierOf({ signedIn, isPro: resolved.isPro }));
    return response;
  };
  const params = new URL(req.url).searchParams;
  // The normal read binds q/search before it takes a page. This cheap read cannot promise that same slice.
  // Say so and let Retry run the real query; do not spend the fallback allowance on unrelated newest rows.
  if ((params.get("q") || params.get("search") || "").trim()) {
    return answer({
      error: SEARCH_DEADLINE_SENTENCE,
      jobs: [],
      totalCount: null,
      degraded: SEARCH_DEADLINE_REASON,
    }, 200, SEARCH_DEADLINE_REASON);
  }
  // The same rule on this path (decided 16 Dec): for a signed-in reader this answer must know the plan before it
  // serves rows, because the masked shape is fabricated content for a reader who has a plan (it invents an employer
  // name and, with no answers behind the page, one identical score for every card). The handler died before it
  // resolved the plan, so ask here, bounded - the plan is the one thing that decides whether this page may carry
  // employer names at all. If the read does not answer, the honest answer is the retryable one. Guests are untouched.
  let deadlineIsPro: boolean | null = resolved?.isPro ?? null;
  if (signedIn && deadlineIsPro === null) {
    const token = readerToken;
    if (token) {
      const adminForEntitlement = getSupabaseAdminClient(cfEnv, true);
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const verdict = await Promise.race([
          (async () => {
            const { data: { user } } = await adminForEntitlement.auth.getUser(token);
            if (!user) return "unknown" as const;
            const entitlement = await getServerEntitlementOrNull(user.id, adminForEntitlement);
            return entitlement === null ? ("unknown" as const) : entitlement;
          })().catch(() => "unknown" as const),
          new Promise<"unknown">((resolve) => { timer = setTimeout(() => resolve("unknown"), Math.min(DEADLINE_ENTITLEMENT_MS, fallbackRoomMs())); }),
        ]);
        if (verdict !== "unknown") deadlineIsPro = Boolean((verdict as any).isPro);
      } finally {
        // The handle is cleared on both settle paths: the read answering first must not leave a live timer behind on
        // the response path (the same rule the two races above follow).
        if (timer !== undefined) clearTimeout(timer);
      }
    }
  }
  if (signedIn && deadlineIsPro === null) {
    return answer(
      {
        error: "We could not confirm your plan just now. Please try again.",
        jobs: [],
        totalCount: null,
        degraded: "entitlement-unknown",
        entitlementUnknown: true,
      },
      503,
      "entitlement-unknown"
    );
  }
  try {
    const rawPageSize = Number(params.get("pageSize"));
    const pageSize = Number.isFinite(rawPageSize) && rawPageSize >= 1 ? Math.min(50, Math.floor(rawPageSize)) : 25;
    const admin = getSupabaseAdminClient(cfEnv, true);
    const hasServiceKey = Boolean(getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv));
    const targetTable = hasServiceKey ? "jobs" : "jobs_public";
    // A location filter cannot run against the view (21 Dec): its location column is a CASE that returns nothing for
    // an unpaid viewer - 0 of 754,399 rows carry it - so the filter can only match nothing, and the reader would get an
    // empty page that reads as "no jobs there" rather than as a refusal. See locationViewGuard.
    if (locationFilterNeedsTheTable(targetTable, new URL(req.url).searchParams.get("location"))) {
      return answer(
        {
          error: "A location filter needs the jobs table, and this request did not reach it. Please try again.",
          jobs: [],
          totalCount: null,
          degraded: LOCATION_VIEW_REFUSAL,
        },
        503,
        LOCATION_VIEW_REFUSAL
      );
    }
    // The job function, resolved by the same function every other read uses (audit, 25 Dec): it resolves case, so
    // "healthcare" and "Healthcare" are one pick here too, as they are on the pool since 96af40a1. A PILL needs the
    // pill-map join, which this direct read cannot express, so a pill is read as the sections that hold it, and the
    // answer names the job function as the filter that gave way (row 567; it was refused with an error card before). A
    // pill with no section is still refused: the unfiltered page under a filter's name is the one answer this path may
    // not give.
    const askedJobFunction = jobFunctionFilterArgs({
      category: params.get("jobFunctionCategory"),
      section: params.get("jobFunctionSection"),
      pill: params.get("jobFunctionPill"),
    });
    const pillBackup = hasServiceKey ? pillBackupArgs(askedJobFunction) : null;
    const jobFunctionPick = pillBackup ?? askedJobFunction;
    if (jobFunctionPick?.p_pill?.length) {
      return answer({ error: "Jobs are taking too long right now. Please try again.", jobs: [], totalCount: null, degraded: "deadline-empty" }, 503, "deadline-empty");
    }
    // Owner, 14 Dec: when this request already resolved the reader as Pro, this answer must not be the masked shape.
    // Measured live: a Pro reader whose request hit this deadline was served "Verified Employer" cards with no apply
    // link, and the page then dropped the rows it could not prove matched. Pro gets the columns a Pro card reads; a
    // reader whose entitlement is still unknown keeps the masked shape and says the plan is unknown.
    const proShape = deadlineIsPro === true && hasServiceKey;
    // The same flag the handler reads (owner decision 5 Dec): location and salary are withheld from guests and Free.
    // This function is outside the handler, so it reads the flag itself rather than reaching for a variable that is
    // not in its scope - the first version of this masking threw a ReferenceError here and turned five deadline tests
    // into 503s, which is what a scope mistake on a fallback path looks like from outside.
    const lockOn = lockLocationSalaryEnabled(getRuntimeEnv(LOCK_LOCATION_SALARY_FLAG, cfEnv));
    // description and the salary columns are here because a page from this path must be able to carry a real score
    // (owner, 15 Dec): a card that says "Not scored yet" is the state a reader reads as broken. description is the
    // expensive column, which is why the row count below is cut when this path has answers to score with.
    const proCols = "id, title, company, location, remote, remote_scope, remote_eligibility, job_type, salary_text, salary_min, salary_max, salary_period, currency, apply_url, logo_url, posted_at, created_at, first_seen_at, category, category_source, country, country_code, skills, description, experience_years_min, experience_years_max";
    // Only the columns a masked card reads: no description, no skills, no apply_url, no company identity.
    //
    // `company` joins that list for the one reader whose page will open rows, because those rows print it. The open
    // branch below reads `row.company`; until 20 Dec the query never fetched it, so all five open rows fell back to
    // the same three words a masked row prints. Live that evening: a signed-in Free reader's deadline page carried
    // five open rows and every one of its 25 cards read "Verified Employer", so the page looked entirely masked - the
    // open rows differed only in their place and their empty pay slot. A guest's read stays exactly as narrow as it
    // was, because a guest's page has no open row to name.
    //
    // This widens no response either way: the masked branch hardcodes "Verified Employer" whatever the row carries,
    // so only a row this page has already decided to open can name an employer, and the picker opens five.
    // The column choice follows the open set, not the entitlement read (21 Dec). A row this page marks open must never
    // be built from maskedCols: that is how five open cards came to print an employer with no apply destination, and
    // it depends on a value (deadlineIsPro) that can be null on the very requests that open rows. proShape already
    // covers the paid shape; every other signed-in reader can have open rows, so every one of them reads the columns
    // those rows print. The picker still decides per row - this widens what is read, never what is shown.
    const opensRows = signedIn && !proShape;
    // The years pair on both shapes (25 Dec 2026): a fallback page is not an edge case on this route - eight of eight
    // samples take one - and its cards print the same chip as the feed's. Without the pair every card of a deadline
    // answer fell back to "0+ years", which is the defect the Free feed had for the same reason.
    const maskedCols = "id, title, location, remote, remote_scope, remote_eligibility, job_type, posted_at, created_at, first_seen_at, category, country, country_code, skills, salary_text, salary_min, salary_max, salary_period, currency, description, experience_years_min, experience_years_max";
    // The open rows need their apply destination (21 Dec): the five cards a signed-in Free reader gets are real cards,
    // and without apply_url their apply affordance fell through to the detail page instead of the employer's own site.
    // It is read for the whole page and blanked below for every row that is not open - the same shape as `company`,
    // which is selected for the page and kept only on an open row.
    const openCols = `${maskedCols}, apply_url`;
    const cols = proShape
      ? proCols
      : opensRows
        ? `${openCols}, company`
        : maskedCols;
    // An excluded skill the reader can see in their own filter bar is not something this answer may ignore: measured live
    // on the globe's own path (/jobs?city=San Francisco&location=San Francisco) the drawer footer listed Terraform as
    // excluded and the deadline answer served rows with no relation to it. The exclusion is applied to the rows in hand,
    // the same predicate the pool uses, so the response never carries a row it should have dropped.
    // The answers this request already resolved, or the copy the last successful load left in the cache. Without them
    // this path serves the page it always did - unscored - rather than a number from inputs scoring never saw.
    // Owner, 16 Dec: `answers` is set by the handler even when it resolved to "no answers", so an own-property check
    // tells a resolved-null apart from a request whose pre-pool group never finished. Only the second is worth a read.
    const answersResolved = Boolean(resolved && Object.prototype.hasOwnProperty.call(resolved, "answers"));
    let scoreAnswers: any = answersResolved ? (resolved as any).answers : (resolved?.userId
      ? await readEdgePayload<any>(edgeCacheKey(req.url, `feedanswers:v1:${resolved.userId}`))
      : null);
    // The cache covers the common miss, but a cold isolate has nothing in it and the pre-pool group may be the exact
    // thing that ran out of time. A bounded read of the two rows the handler reads is cheaper than a page of cards
    // with no number on them, and it cannot hang this answer: it gets DEGRADED_ANSWERS_READ_MS, then the page is
    // composed without it. Owner, 16 Dec: no card reaches a reader who can be scored without a score.
    /* Which source answered, and why none did (20 Dec). Every measurement of this page today was inference: the
       numbers said the answers leg could not have spent its budget, and nothing in the response said which of the
       three sources it came from. One line on this path only, durations and source names, nothing about the reader. */
    const answersSource = answersResolved
      ? (scoreAnswers ? "resolved" : "resolved-empty")
      : scoreAnswers
        ? "cache"
        : "none";
    answersSourceWord = answersSource;
    if (!scoreAnswers && !answersResolved && resolved?.userId && hasServiceKey) {
      scoreAnswers = await withinBudget(loadDisplayScoreAnswers(admin, resolved.userId, cfEnv), Math.min(DEGRADED_ANSWERS_READ_MS, fallbackRoomMs()));
      if (scoreAnswers) answersSourceWord = "read";
      // Write back what this answer had to fetch (20 Dec): a degraded read that pays for the answers leaves them for
      // the next one, so a slow minute cannot empty the cache and take every number with it.
      if (scoreAnswers && resolved.userId) {
        try {
          await writeEdgePayload(edgeCacheKey(req.url, `feedanswers:v1:${resolved.userId}`), scoreAnswers, FEED_ANSWERS_CACHE_TTL_SECONDS);
        } catch {
          // A cache write never changes this response.
        }
      }
    }
    try {
      baseLog.warn("[deadline-fallback] answers", {
        source: scoreAnswers ? (answersSource === "none" ? "read" : answersSource) : "none",
        reason: scoreAnswers
          ? undefined
          : !resolved?.userId
            ? "no_user"
            : !hasServiceKey
              ? "no_service_key"
              : answersResolved
                ? "resolved_empty"
                : "cache_miss_and_read_miss",
        hasServiceKey,
        scored: Boolean(scoreAnswers),
      });
    } catch {
      // Telemetry never changes the response.
    }
    // The one reference instant for this answer, the same rule the handler follows: every score and revision below is
    // computed at it, never at a fresh Date.now() per row.
    const scoredAt = Date.now();
    // Owner, 16 Dec: the page is the page again - every row it serves carries a number, so there is nothing left for a
    // shorter row count to buy. The cap at ten (15 Dec) was set against scoring cost, and scoring is not where the cost
    // is: 25 rows of the display score measure 6.35ms against 3.07ms for 10, at 500, 4,000 and 12,000-character
    // descriptions (20 reps each). The 25-row read with description is also not new here - this path already issues it
    // on the branch where it has no answers to score with. A short page cost the reader fifteen cards and bought
    // nothing.
    const rowLimit = pageSize;
    const excludedParse = parseExcludedSkillParams(params);
    const excludedSkillKeys = hasServiceKey && excludedParse.ok ? excludedParse.keys : [];
    const slug = (params.get("category") || "").toLowerCase().trim();
    const cats = slug && slug !== "all" ? expandCategoryFilter([slug]).filter((c) => /^[a-z0-9-]+$/.test(c)) : [];
    // The reader's filters, read here because this answer is composed outside the handler that normally parses them.
    // It used to read pageSize and category only: a Pro session with Location = San Francisco was answered with a
    // Front Desk Coordinator in New York and an SDR in New York, on roughly one load in three.
    const locationParam = (params.get("location") || "").trim();
    // A signed-out request that names no place keeps the feed's default country here too, as in the handler.
    const countryCodeParam = (params.get("country_code") || params.get("countryCode") || (signedIn ? "" : guestFeedCountry(params))).trim();
    const countryParam = (params.get("country") || "").trim();
    const jobTypeParam = (params.get("jobType") || "").trim();
    const levelParam = (params.get("level") || "").trim();
    const experienceParam = (params.get("experience") || params.get("exp") || "").trim();
    const workModelParam = (params.get("workModel") || "").trim();
    const remoteOnly = params.get("remoteOnly") === "true";
    const dateParam = (params.get("datePosted") || params.get("date") || "").trim();
    const salaryFloor = Number.parseInt((params.get("salaryMin") || params.get("salary_min") || "").trim(), 10);
    // The years band is CARRIED here, not dropped (25 Dec 2026). This path rebuilds its own query from the params it
    // understands, and the band was not one of them: a `0-1` request that fell through to it was answered with 6+ and 5+
    // rows, marked only `slow_search`, whose meaning is "the query was cheaper", not "a filter gave way". So the reader
    // was served rows their filter excluded and told nothing. The band is a clause this read can carry, so it carries it.
    const yearsBandsPicked = experienceBandsEnabled(getRuntimeEnv(EXPERIENCE_BANDS_FLAG, cfEnv))
      ? parseYearsBands(params.get(YEARS_BANDS_PARAM))
      : [];
    const yearsBandsExpr = yearsBandsOrExpression(yearsBandsPicked);
    // jobs_public has neither experience column, so a band cannot be applied on it. That IS a filter giving way, and this
    // path names what it gives up, so it goes into the header rather than disappearing.
    // Both tables carry the pair since 25 Dec 2026: jobs_public gained experience_years_min/max at 16:15:45Z (verified
    // through the view). Excluding it here would refuse a band this read can apply, on the exact path a Free reader
    // reaches - and name `experience` as dropped when it was not.
    const bandCarried = Boolean(yearsBandsExpr);
    const eligibilityCodes = normalizeEligibleCountries([countryCodeParam, countryParam].filter(Boolean)).codes;
    const eligibilityNames = countryParam ? [countryParam] : [];
    // What this read still cannot carry, named instead of hidden. The rung vocabulary is the ladder's own, so the page
    // and the end-of-list logic read one language: job type, seniority, work model, date and the country filter are not
    // carried here; the location and the reader's eligibility are (below). The salary floor is carried, never dropped -
    // a stated floor is not something this route gets to overrule.
    const droppedFilters: Relaxation[] = [];
    // 21 Dec 2026: these two used to be dropped unconditionally, and that is what produced a deadline page of seven
    // identical 35s - a score made only of the skills part, on newest-rows-corpus-wide, because the reader's job type and
    // level were never applied. Measured on build 26b23e6aae98: 81, 73, 73, ... then seven flat 35s against the
    // pool-timeout page's 93-to-73 spread for the same account and filters. They are applied below now, so the header
    // only names them when a clause could not be built.
    const deadlineJobTypeClause = jobTypeParam && jobTypeParam.toLowerCase() !== "all" ? jobTypeOrClause(jobTypeParam) : null;
    const deadlineLevelClause = levelParam ? buildExperienceLevelOrClause(levelParam) : null;
    // Derived from the read's plan rather than kept by hand beside the read (21 Dec 2026). The four pushes that used to
    // live here had to stay in step with what the read below actually attached, and they drifted once already - they
    // named the country as dropped while the read was still applying it. A filter is named here only when the plan says
    // this read drops it AND the reader actually set it, which is the same rule as before, computed instead of typed.
    const readerSetFilters: ReaderFilter[] = [
      ...(jobTypeParam && jobTypeParam.toLowerCase() !== "all" ? (["job_type"] as ReaderFilter[]) : []),
      ...(levelParam || experienceParam ? (["seniority"] as ReaderFilter[]) : []),
      ...(workModelParam || remoteOnly ? (["work_model"] as ReaderFilter[]) : []),
      ...(dateParam ? (["date"] as ReaderFilter[]) : []),
    ];
    const deadlinePlanOverrides: Partial<Record<ReaderFilter, Carry>> = {
      // The two filters this path carries only when it can build a clause for them. When it cannot, that is a drop and
      // the header has to say so; when it can, they are applied below and the header stays quiet about them.
      job_type: deadlineJobTypeClause ? "query" : "dropped",
      seniority: deadlineLevelClause ? "query" : "dropped",
    };
    for (const filter of readerClausePlan("deadline", {}, deadlinePlanOverrides).dropped) {
      if (readerSetFilters.includes(filter)) droppedFilters.push(filter as Relaxation);
    }
    if (pillBackup) droppedFilters.push("job_function");
    // No `experience` entry in droppedFilters: both tables carry the pair since 25 Dec 2026 (jobs_public gained
    // experience_years_min/max at 16:15:45Z), so this read can always apply a band it parsed. Naming a drop here would
    // be the same lie pointing the other way - telling the reader a filter gave way when it did not.
    // The country is NOT listed here, and this is the one thing on this path that is a report rather than a widening.
    // The reader's country still bounds this read - it goes into eligibilityIndexedFilter below, exactly as it does on
    // the pool - so a header saying "Country" gave way told the reader their country filter had been dropped when it had
    // not, and the relaxed header is what the page and the cards are read from (main, 20 Dec 2026, from the live
    // samples: a San Francisco full-time read reported relaxed ["job_type","other_countries"] while the country was
    // still bounding it). Only what actually stopped applying is named. The order and the eligibility filter are
    // untouched: this changes the report, not what the read does.
    // Reassignable: the read below can widen further, and when it does the header has to name what actually gave way
    // in that second read rather than what this line predicted.
    let relaxedHeader = droppedFilters.length > 0 ? droppedFilters.join(",") : "none";
    let relaxedBody = droppedFilters.length > 0 ? { relaxed: { rungs: droppedFilters, labels: rungLabels(droppedFilters) } } : {};
    // withLocation is the one widening this read can do that the reader can see on the card, and it is the widening the
    // 22 Dec 503 needed: a reader's location filter is what emptied the rows this read did return, and there was no
    // second attempt without it. Passed as an argument rather than read from a mutable flag so a call site states what
    // it is doing, and so the `relaxed` report below can name what actually gave way.
    // The reader's place in a recency walk (25 Dec 2026). This read always started from the top of the corpus and the
    // answer below echoed the cursor it was handed, so a second request served the same 25 rows and handed the same
    // cursor back: measured live on build a5b7a85bdb27, Software/Internet/AI page 2's cursor was byte-identical to page
    // 1's, and its rows were page 1's rows. The keyset is the tail's own (posted_at desc, nulls last, id desc), the same
    // one getLiveJobs applies (service.ts applyFeedTailKeyset), so a recency walk advances. A RANKED cursor is still
    // echoed untouched: a fallback page never walked the rank, and re-anchoring a reader who is mid-rank would move them
    // to a place they never asked for - that rule (22 Dec) is unchanged.
    const incomingCursor = params.get("cursor");
    const cursorSecret = feedCursorSecret(cfEnv);
    const incomingTailAnchor = incomingCursor ? await readFeedTailCursor(incomingCursor, cursorSecret) : null;
    const read = async (withCategory: boolean, withTypedFilters = true, withLocation = true) => {
      // What this read actually attached, so the answer can name the difference between two reads instead of a list
      // written by hand. The bug this path is fixing was a header claiming a filter gave way that was never dropped.
      const applied: Relaxation[] = [];
      let q = admin.from(targetTable).select(cols).or(VISIBLE_SOURCE_FILTER).eq("status", "active");
      if (hasServiceKey) q = q.eq("is_active", true);
      // The filters this path CAN carry, using the same predicates the pool itself uses so the rows are the reader's:
      // the location filter through the shared resolver (the trigram clause the pool applies), the eligibility subset
      // the route already probes with (eligibilityIndexedFilter: the partial btree on country_code and the GIN trigram
      // on location), and the salary floor. If one of these makes the cheap read too slow it answers null and the 503
      // below says so - being slow is recoverable, answering a San Francisco filter with New York is not.
      // The plan decides which of the reader's filters this read carries and in what order (readerClauses.ts, read
      // "deadline"); the clauses are the same shared builders as before, so the query this read assembles is unchanged.
      const plan = readerClausePlan("deadline", {
        category: withCategory && cats.length > 0 ? (x: any) => x.in("category", cats) : undefined,
        location: withLocation && locationParam ? (x: any) => applyLocationPoolFilter(x, locationParam) : undefined,
        job_type: withTypedFilters && deadlineJobTypeClause ? (x: any) => x.or(deadlineJobTypeClause) : undefined,
        seniority: withTypedFilters && deadlineLevelClause ? (x: any) => x.or(deadlineLevelClause) : undefined,
        eligibility: eligibilityCodes.length > 0 || eligibilityNames.length > 0 ? (x: any) => x.or(eligibilityIndexedFilter(eligibilityCodes, eligibilityNames)) : undefined,
        salary: Number.isFinite(salaryFloor) && salaryFloor > 0 ? (x: any) => x.gte("salary_min", salaryFloor) : undefined,
      });
      let withPlan = applyReaderClauses(q, plan);
      // Below the rows this path already served, when the reader is walking recency (see incomingTailAnchor above).
      if (incomingTailAnchor) withPlan = applyTailKeyset(withPlan, incomingTailAnchor);
      // The taxonomy filter, which this path never learned. Six of the reader's seven filters were wired here; the job
      // function was added to the feed afterwards and only ever reached the pool query, so a fallback page served
      // "newest jobs from anywhere" under a banner that said only the ORDER had changed. Measured live 24 Dec on the Pro
      // account: ?jobFunctionCategory=Healthcare returned 200, degraded "deadline-fallback", 25 rows, none of them
      // healthcare.
      //
      // The value comes from the SAME parser the search route uses (jobFunctionFilterArgs: same parser, plus case resolution), not from the raw
      // param: that parser is a pass-through with normalisation (split on commas, collapse whitespace, drop "all"), so a
      // comma-separated pick is several values and a raw single-value .in() would match nothing. Reading it here keeps the
      // two paths resolving one vocabulary - if the taxonomy is ever renamed, this filter renames with it instead of
      // silently diverging into an empty page. No RPC needed: the column predicate is the one search already applies
      // (search/route.ts:1110), and if it makes the cheap read too slow the read answers null and the 503 says so.
      // Both levels: a reader who picks a SECTION with no category is the common case, and filtering on the category
      // alone leaves that reader completely unfiltered. A pill arrives here as the sections that hold it (see above).
      withPlan = applyJobFunctionColumns(withPlan, jobFunctionPick);
      for (const step of plan.steps) {
        if (step.filter === "job_type" || step.filter === "seniority") applied.push(step.filter as Relaxation);
      }
      // The band rides this read, after every other clause is on it. Carrying it can make this path answer empty on a
      // sparse band, and that is the correct outcome: an honest short page under a `0-1` filter beats a full page of
      // `6+` under it. Filling a thin band deliberately is the ladder rung's job, and it says so on every row it serves.
      if (bandCarried) withPlan = withPlan.or(yearsBandsExpr as string);
      const query = Promise.resolve(withPlan.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(rowLimit + (excludedSkillKeys.length > 0 ? EXCLUSION_OVERFETCH_ROWS : 0)));
      query.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      // Whether the allowance cut this read off before it answered (27 Dec 2026). It is carried out of the race because
      // `null` cannot say which happened: `rowsOf(null)` is `[]`, so a read that never returned and a table with nothing
      // in it arrive at the same `if (rows.length === 0)` below, and the answer there is a claim about the data.
      let timedOut = false;
      try {
        const result = await Promise.race([
          query.then((result: any) => result),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => {
              timedOut = true;
              resolve(null);
            }, Math.min(CHEAP_READ_MS, fallbackRoomMs()));
          }),
        ]);
        return { result, applied, timedOut };
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    };
    const rowsOf = (r: any): any[] => (r && !r.error && Array.isArray(r.data) ? r.data : []);
    // The exclusion, applied to the rows already fetched - a job that lists an excluded skill is dropped, a job with no
    // skill data is kept, the same rule the pool applies. A page that comes up short because of it is honest; a page that
    // carries the excluded skill is not.
    // The location, decided by the same row function every other path calls: the SQL clause above is an ILIKE prefilter
    // and matches a pattern inside a longer word, which is how "sf" matched a Sales Advisor in Mansfield, Massachusetts
    // on this exact answer. It is locationAdmitsRow rather than the text predicate because the clause has a second arm -
    // `remote.eq.true` for a "remote" filter - and a text-only decision dropped a remote job whose location names a city
    // on this path alone. One function, so this answer cannot disagree with the pool about what the filter means.
    // The row-level location decision follows the read that produced the rows: a read that dropped the location must not
    // have its rows dropped again here, or the widening would fetch rows and then discard exactly the ones it went
    // looking for. Every other path keeps the shared decision.
    const rowsFor = (f: any[], withLocation = true): any[] => (excludedSkillKeys.length > 0
      ? f.filter((row: any) => !jobHasAnySkill(row?.skills, excludedSkillKeys))
      : f).filter((row: any) => !withLocation || locationAdmitsRow(row, locationParam, resolvePlaceCountryCode(countryCodeParam)));
    // One read, category applied when there is one: another category's rows under this heading would be a silent lie
    // about what the user picked.
    // Apply the reader's job type and level; if what comes back SERVES NOTHING, one re-read without them (21 Dec 2026).
    // A deadline page that answers 503 because the filters matched nothing is worse than one that serves the newest
    // rows and says which filter gave way - this path exists because something else already failed. Emptiness is judged
    // after the row filters below, not on the raw read: a read full of another city's rows is empty to this reader.
    // Bounded to a single re-read - no loop, no ladder behind it - and if the second read serves nothing either, the 503
    // below stands as it is today.
    const firstRead = await read(true);
    let rows: any[] = rowsFor(rowsOf(firstRead.result));
    let gaveWay: Relaxation[] = [];
    // The read whose result this answer stands on, and whether its allowance cut it off. A retry replaces the first
    // read's outcome, so it replaces this too.
    let lastTimedOut = firstRead.timedOut;
    // The reader's location, as the handler names it: a filter that is set and is not "all". Named "place" in the
    // ladder's vocabulary, which is what the page and the header already read.
    const locationBound = Boolean(locationParam) && locationParam.toLowerCase() !== "all";
    // A timed-out read gets the same second attempt even when the reader set nothing to relax (27 Dec 2026). The gate
    // used to read "nothing to relax" as "nothing to try", which left the one shape that cannot be relaxed - a work
    // model, which this read drops by decision (readerClauses.ts READER_DECISIONS.deadline) - with no second look at
    // all. Retrying is not relaxing: with room left on the clock the same read is worth taking again, and the retry
    // below is still the single re-read this path is allowed.
    const retryAfterTimeout = firstRead.timedOut && fallbackRoomMs() >= LOCATION_RELAXED_READ_FLOOR_MS;
    if (rows.length === 0 && (firstRead.applied.length > 0 || locationBound || retryAfterTimeout)) {
      // One retry, never two (main, 22 Dec): this is the single widened attempt, and it drops the location only when
      // the allowance can pay for the read. A read that cannot be afforded is not attempted, because a skipped read and
      // an empty table look the same from here and only one of them is the truth - so the retryable 503 stands instead.
      const roomMs = fallbackRoomMs();
      const roomForPlace = roomMs >= LOCATION_RELAXED_READ_FLOOR_MS;
      // The one retry gives way to the LADDER's order, not to what is convenient: job type and seniority open before the
      // place does (relaxationLadder). So the place is only the rung this retry drops when there is no typed filter ahead
      // of it - a reader who set both gets the softer rung dropped and the city kept, which is the page the live samples
      // demanded on 21 Dec ("answering a city filter with another city's jobs is the one thing a job search must not
      // do"). The 22 Dec 503 set a city and no job type, which is the shape this widening exists for.
      const dropLocation = locationBound && roomForPlace && firstRead.applied.length === 0;
      if (locationBound && !dropLocation) {
        // Named so the header never leaves a widening silently unattempted, and says which of the two reasons applies:
        // the allowance could not pay for the read, or a softer rung was ahead of the place in the ladder.
        fallbackMarks.push(roomForPlace
          ? `lastresort;dur=0;desc="place kept ladder order"`
          : `lastresort;dur=0;desc="place kept no room"`);
      }
      // The same three reasons the gate above admits, or this block would open the door and then not walk through it:
      // a timed-out read with room left is retried here even when there is no filter to drop.
      if (firstRead.applied.length > 0 || dropLocation || retryAfterTimeout) {
        const relaxedStart = Date.now();
        const relaxedRead = await read(true, false, !dropLocation);
        lastTimedOut = relaxedRead.timedOut;
        const relaxedRows = rowsFor(rowsOf(relaxedRead.result), !dropLocation);
        if (dropLocation) {
          fallbackMarks.push(`lastresort;dur=${Date.now() - relaxedStart};desc="place given way"`);
        }
        if (relaxedRows.length > 0) {
          rows = relaxedRows;
          // The difference between what the first read attached and what the second did - not a hand-written pair. The
          // bug this path is fixing was a header claiming a filter gave way that was never dropped. The location is
          // named only when this retry actually stopped applying it.
          gaveWay = firstRead.applied.filter((f) => !relaxedRead.applied.includes(f));
          if (dropLocation) gaveWay = Array.from(new Set<Relaxation>([...gaveWay, "place" as Relaxation]));
        }
      }
    }
    if (gaveWay.length > 0) {
      const named = Array.from(new Set<Relaxation>([...droppedFilters, ...gaveWay]));
      relaxedHeader = named.join(",");
      relaxedBody = { relaxed: { rungs: named, labels: rungLabels(named) } };
    }
    if (rows.length === 0) {
      // A read whose allowance ran out is not a table with nothing in it (27 Dec 2026). `rowsOf(null)` answers [] for a
      // read that never returned, and this sentence is a claim about the data - it told a reader that this filter set
      // has no jobs when the truth was that we did not finish looking. The file already names this sin at
      // LOCATION_RELAXED_READ_FLOOR_MS ("a null read is indistinguishable from 'the table is empty' in the code below -
      // which is the one thing this path must never say when it has not looked"); that fix went into the decision to
      // retry, not into the answer. Two answers, two names: the card reads the name, and `deadline-empty` is the one
      // that claims the data.
      if (lastTimedOut) {
        fallbackMarks.push(`read;dur=${Math.round(elapsedMs)};desc="timed out, nothing served"`);
        return answer({ error: "Jobs are taking too long right now. Please try again.", jobs: [], totalCount: null, degraded: "deadline-read-timeout" }, 503, "deadline-read-timeout");
      }
      return answer({ error: "Jobs are taking too long right now. Please try again.", jobs: [], totalCount: null, degraded: "deadline-empty" }, 503, "deadline-empty");
    }
    const reason = "deadline-fallback";
    // Owner, 19 Dec, via main: this answer is a fallback, not a different product. Every other path serves a guest a
    // row with the location and the salary withheld (withLockedFields, the same call the two main row builders make),
    // and this one served the real city - live, 18-19 Dec: a guest's pool-timeout answer carried location "" and
    // salary "" with comp_masked true, while the deadline-fallback answer on the same request carried "San Francisco,
    // California, United States" and no marker at all. A fallback is not an edge case on this route when eight of eight
    // samples take one, so the masking is the shared function here, not a rule re-implemented for this path.
    // Owner, 19 Dec (via main): this path serves the same page as the ranked one, so it opens the same rows. Live that
    // day, a signed-in Free reader's fallback page carried no open card at all, because this path had no open-row
    // logic; the rule and the count now come from the shared helper, so no copy of "five" lives here.
    const servedRows = rows.slice(0, rowLimit);
    // Row 1 (21 Dec): this answer is a fallback, not a licence to print numbers in an order that contradicts them.
    // Measured on the served build 89b0218ad7aa as a Free reader: the first page read 80, 73, 66, 49, 49, 80, 80, 80...
    // because this path kept the cheap read's posted_at order and only decorated it with scores. The disclosure says the
    // ranking is weaker; it does not make a page whose 49 sits above its 80s honest. Same rows, no second scoring pass:
    // score the window once and order it by the number each card will print, recency breaking ties and the read order
    // breaking those. The cursor below still mints from `rows`, the read's last row, so the walk continues where the
    // read ended rather than where this page's order ended.
    // The posting text, from the table this path already reads for the score and from `job_descriptions` when the
    // column is empty - the same rule `resolveDescription` gives the ranked feed and search, so the three paths agree.
    // Read BEFORE the window is scored (score issue, 25 Dec 2026): it used to be read after, so every number on a
    // fallback page was the job scored on no text at all while the detail scored the body. Same rows, same read, moved.
    const descIds = servedRows.map((r: any) => String(r.id)).filter(Boolean);
    const descRead = servedRows.length > 0
      ? await withinBudget(
          readStoredDescriptions(admin, descIds),
          Math.min(DESCRIPTION_HYDRATE_MS, fallbackRoomMs())
        )
      : null;
    // A budget that ran out used to hand back an empty map, which this path then served as "no description" on every
    // row. It is now `unavailable` per id, so the page can word the absence for what it is.
    const descMap = descRead ?? unavailableStoredMap(descIds);
    // Scored on the body the card is built from; the row itself is left as read, so the description state below
    // still says where the text came from. The revision hashes the same scored row.
    const scoredRowOf = (row: any): any => scoreInputRow(row, descMap.get(String(row.id)));
    const scoreByRow = new Map<any, number | null>();
    const scoreOf = (row: any): number | null => {
      if (!scoreByRow.has(row)) scoreByRow.set(row, scoreAnswers ? sharedDisplayScore(scoredRowOf(row), scoreAnswers, proShape, scoredAt) : null);
      return scoreByRow.get(row) ?? null;
    };
    const windowScored = servedRows.map((row: any, index: number) => ({ row, index, score: scoreOf(row) }));
    windowScored.sort((a, b) => {
      if (a.score !== b.score) return (b.score ?? -1) - (a.score ?? -1);
      const ap = a.row.posted_at ?? "";
      const bp = b.row.posted_at ?? "";
      if (ap !== bp) return ap < bp ? 1 : -1;
      return a.index - b.index;
    });
    const servedOrdered = windowScored.map((entry) => entry.row);
    const openRowSet = new Set(openRowIdsForPage(servedOrdered, { enabled: opensRows, page: 1, roleKey: (row: any) => cardKey({ id: String(row.id), company: row.company ?? null, companyGroupId: row.company_id ? String(row.company_id) : (row.companyGroupId ? String(row.companyGroupId) : null), title: row.title ?? null }) }));
    const jobs = servedOrdered.map((row: any) => {
      const isOpen = openRowSet.has(String(row.id));
      // The number AND the label that lets a card print it, computed once for both row shapes (20 Dec). This path built
      // `matchScore` and left off `scoreRevision`, which is the tag the card's gate reads: a Free reader's card prints a
      // server number only when the revision carries the ".f." audience segment (displayScore.ts, `jobMatchScore`), so
      // every row of a fallback page was a number the page then refused to draw - live, a deadline-fallback answer
      // carried matchScore on all 25 rows and rendered 25 "Not scored yet" cards. The gate is right; this path was
      // incomplete. Stamped with `proShape`, not `false`: when the entitlement read is unknown this path does not know
      // the reader is Free, and a ".f" tag on a Pro row would mislabel the lane in the cache even though a Pro card
      // ignores the tag. `scoreBasis` rides along because the card's placeholder reads it, so the number and the copy
      // cannot disagree about whether a row was scored.
      const rowScore = scoreOf(row);
      const scoreFields = {
        matchScore: rowScore,
        scoreRevision: rowScore === null ? null : scoreInputRevision(scoredRowOf(row), proShape, scoredAt, scoreAnswers),
        scoreBasis: scoreBasisOf(rowScore),
      };
      const salaryText = salaryForDisplay(row) || "";
      const descriptionRead = resolveDescriptionRead(row.description, descMap.get(String(row.id)));
      return withLockedFields(proShape ? {
      id: row.id,
      title: row.title || "Untitled Position",
      company: row.company || "",
      companyGroupId: null,
      location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
      date: formatPostedDate(row.posted_at || row.created_at || row.first_seen_at),
      salary: salaryForDisplay(row) || "",
      salary_display: salaryForDisplay(row),
      salary_original: null,
      category: row.category || "other",
      remote: Boolean(row.remote),
      remoteScope: row.remote_scope || undefined,
      remoteEligibility: row.remote_eligibility || undefined,
      country: displayCountry(row.country_code, row.country),
      type: wireJobType(row.job_type),
      directSource: Boolean(row.verified ?? true),
      applyUrl: row.apply_url || "",
      applyDestination: classifyApplyDestination(row.apply_url || ""),
      description: descriptionRead.text,
      // The card's years chip, from the pair this read now selects. One derivation (experienceFact) for the feed, both
      // details and this page, so a fallback card cannot print different years for a job than its ranked card does.
      experience: experienceFact(row),
      descriptionState: descriptionRead.state,
      skills: [],
      postedAt: row.posted_at || row.created_at,
      firstSeenAt: row.first_seen_at ?? null,
      logoUrl: row.logo_url ?? null,
      logo_url: row.logo_url ?? null,
      ...scoreFields,
    } : {
      id: row.id,
      title: row.title || "Untitled Position",
      company: isOpen ? (row.company || "") : MASKED_COMPANY_PLACEHOLDER,
      companyGroupId: null,
      location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
      date: formatPostedDate(row.posted_at || row.created_at || row.first_seen_at),
      salary: isOpen ? salaryText : "",
      salary_display: isOpen ? (salaryText || null) : null,
      salary_original: isOpen ? (salaryText || null) : null,
      category: row.category || "other",
      remote: Boolean(row.remote),
      remoteScope: row.remote_scope || undefined,
      remoteEligibility: row.remote_eligibility || undefined,
      country: displayCountry(row.country_code, row.country),
      type: wireJobType(row.job_type),
      directSource: Boolean(row.verified ?? true),
      // An open card carries the employer's own destination; a masked one carries none, so the field is not a hole a
      // reader can read a masked card's apply link out of.
      applyUrl: isOpen ? (row.apply_url || "") : "",
      applyDestination: classifyApplyDestination(isOpen ? (row.apply_url || "") : ""),
      // Description is a PAID field, and this is the masked branch (25 Dec 2026, #3513 review): the first cut of row
      // 334 resolved it here as well as in the pro shape above, which handed every guest and Free reader the full
      // posting body on every fallback card. Description is withheld from a Free reader everywhere else - the
      // recommended route's masked shape sets "" with that comment (route.ts:4259), the search route sets "" for a
      // non-Pro reader - so this branch keeps the empty string it had before, and the pro shape above is the one that
      // carries the text. `skills` is empty here for the same reason.
      description: "",
      experience: experienceFact(row),
      skills: [],
      postedAt: row.posted_at || row.created_at,
      firstSeenAt: row.first_seen_at ?? null,
      logoUrl: null,
      logo_url: null,
      ...scoreFields,
      }, lockOn, proShape || isOpen);
    });
    // A page that carries rows must not look like the end of the list. This answer has no total (unknown, never a
    // false zero) and used to carry neither a cursor nor hasNextPage, so the reader's page had nothing to continue
    // from and simply stopped - the exact end-of-list the owner keeps reporting, just without the sentence. The rows
    // in hand anchor the next request: it either finds more below them or finds none, and finding none honestly is a
    // different thing from claiming the list ended here.
    // Owner, 14 Dec: these rows were never part of the ranked walk, so they must not decide where the walk resumes.
    // Anchoring at the cheap read's last row resumed after rows the walk had not reached, or past a band it had, which
    // is how a reload lost cards. The answer hands back the cursor it was called with and says there is more.
    // `incomingCursor` and `cursorSecret` are read above, before the cheap read, because the read needs the anchor.
    const lastServed = jobs.length ? rows[Math.min(rows.length, jobs.length) - 1] : null;
    // An unverifiable cursor is treated as no cursor everywhere else in the route, so it is treated as no cursor here
    // too - including for the promise of another page. Echoing a cursor we cannot verify, or promising more because
    // one arrived, is a promise made without evidence (owner, 15 Dec).
    // A cursor the reader holds is a place in a walk, and a fallback page did not walk: its rows came from the cheap read
    // and were never part of the chain. So this page echoes the cursor it was called with, whatever rows the pool has
    // left, and the retry from that cursor serves the page the fallback displaced (owner, 14 Dec: the chain must not
    // shorten because a read was slow). That holds for BOTH cursor kinds - a ranked cursor is verified here too, so a
    // reader walking rank keeps their place instead of being re-anchored to a tail cursor they never asked for (22 Dec).
    // A verified RANKED cursor is echoed; anything else (a recency cursor, or one we cannot verify) advances from the
    // rows just served. Echoing a recency cursor is what made page 2 of a degraded category a copy of page 1.
    // (The earlier `incomingCursorVerified` covered both kinds and is gone: with a recency cursor no longer echoed, its
    // only reader was the echo, and an unused binding is a lint error rather than a harmless leftover.)
    const incomingRankedVerified = incomingCursor
      ? Boolean(await readRankedFeedCursor(incomingCursor, cursorSecret))
      : false;
    const mintFromServed: { nextCursor?: string } = lastServed
      ? { nextCursor: await signFeedTailCursor({ at: lastServed.posted_at || null, id: String(lastServed.id), served: incomingTailAnchor?.served }, cursorSecret) }
      : {};
    const anchor: { nextCursor?: string } = incomingCursor
      ? incomingRankedVerified
        ? { nextCursor: incomingCursor }
        // An incoming cursor we cannot verify is not a cursor, and it is not evidence that nothing follows either: the
        // rows this page served are. Minting from the last row served is what a page-1 request does on this path, and it
        // is the only honest alternative to promising more with nothing to ask with - measured live 16 Dec, the same
        // failure in the other direction: a short page (19, 20, 23 rows against 25) that said hasNextPage true and
        // carried no cursor, because Boolean(jobs.length) was standing in for "there is more".
        : mintFromServed
      : mintFromServed;
    // A guest is genuinely Free (no session, no answers); a signed-in reader's entitlement is unknown here, so the body
    // omits isPro rather than asserting false and flags the unknown instead. The client keeps its own answer when the
    // field is absent, and the card renders the "Plan unconfirmed" state for the rows this page carries.
    return answer({
      jobs,
      // This answer's rows are the cheap read's newest-first rows, so the order it is SERVING is recency - and until now
      // it was the one response that did not say so (22 Dec). A reader walked from a ranked page into this one had no way
      // to tell what they were looking at, and a client keying on `order` read an absent field as "no claim".
      order: "recency",
      // `orderNext` follows the cursor this answer hands back, so the claim and the cursor cannot disagree: an echoed
      // ranked cursor continues the ranked walk the reader was already in, an echoed or minted tail cursor continues
      // recency, and a page that carries no cursor promises nothing.
      ...(anchor.nextCursor
        ? { orderNext: (anchor.nextCursor === incomingCursor && (String(incomingCursor).startsWith("r1|") || String(incomingCursor).startsWith("r2|")) ? "ranked" : "recency") as "ranked" | "recency" }
        : {}),
      totalCount: null,
      degraded: reason,
      ...relaxedBody,
      // True only when this answer hands back a way to ask: the reader's own cursor when it verified, or one minted from
      // the last row served. The promise follows the cursor, not the row count - a page that cannot be continued is the
      // end of this answer whatever it served, and a page that carries a cursor has earned the promise.
      hasNextPage: Boolean(anchor.nextCursor),
      // This path rebuilds its own query, so it reports the bands ITS read carried, not the bands the caller asked for
      // (2 Jan 2027). `bandCarried` is exactly whether the clause was attached above.
      ...(bandCarried && yearsBandsPicked.length > 0 ? { yearsBandsApplied: yearsBandsPicked } : {}),
      // A resolved Pro reader is told Pro, and the rows above are theirs to read. Only a request whose entitlement is
      // still unknown says so, instead of claiming Free.
      ...(proShape ? { isPro: true } : signedIn ? { entitlementUnknown: true } : { isPro: false }),
      // A degraded answer is still the reader's own answer when it was scored from their own answers (22 Dec). This field was
      // a hardcoded false, so a Pro reader's fallback page came back as `personalized: false` beside `isPro: true`, unmasked
      // rows and 25 of 25 scored - live on 65c83637, San Francisco, x-cm-degraded: deadline-fallback. A client that keys on
      // this field renders the guest experience for a reader whose rows say otherwise, which is the same defect the identity
      // fix closed one field up. `scoreAnswers` is the same evidence the rows above were scored from, so the two cannot disagree.
      personalized: Boolean(scoreAnswers),
      page: 1,
      pageSize,
      ...anchor,
    }, 200, reason, relaxedHeader);
  } catch (err: any) {
    baseLog.error("Deadline fallback failed", { error: err?.message || err });
    return answer({ error: "Jobs are taking too long right now. Please try again.", jobs: [], totalCount: null, degraded: "deadline-empty" }, 503, "deadline-empty");
  }
}
