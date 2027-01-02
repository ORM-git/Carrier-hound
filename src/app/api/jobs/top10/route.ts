import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { NextResponse } from "next/server";
import { wireJobType } from "@/lib/jobs/formatJobType";
import { createClient } from "@supabase/supabase-js";
import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { verifyUserNotBanned } from "@/lib/admin/auth";
import { computeFitDiagnostics, displaySumScore, scoreInputRevision, StandardJobScoringInput, withSharedScore } from "@/lib/matcher/scoring";
import { hasResumeSignals, scoreJobRecommendation } from "@/lib/jobs/recommendations";
import { salaryForDisplay } from "@/lib/salary/parser";
import { extractCandidateRelevanceTerms, LiveJob } from "@/lib/jobs/service";
import { CandidateProfile } from "@/lib/resume/types";
import { isJobEligible } from "@/lib/jobs/eligibility";
import { hydrateScoreInputRow, readStoredDescriptions } from "@/lib/jobs/descriptionRead";
import { loadDisplayScoreAnswers, sharedDisplayBreakdown } from "@/lib/jobs/displayScore";
import { experienceFact } from "@/lib/jobs/jobFacts";

import { checkRequiredEnv } from "@/lib/api/envCheck";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";

import { createLogger } from "@/lib/observability/logger";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { getActiveJobsCount } from "@/lib/jobs/activeJobsCount";
import { formatPostedDate } from "@/lib/jobs/formatPostedDate";
import { displayCountry } from "@/lib/countries";
import { routeErrorContext } from "@/lib/observability/routeErrorContext";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

const baseLog = createLogger({ context: { route: "/api/jobs/top10" } });

export const runtime = "edge";

function getSupabaseAdmin() {
  const supabaseUrl =
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") ||
    readRuntimeEnv("SUPABASE_URL") ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readRuntimeEnv("SUPABASE_SERVICE_KEY") ||
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");

  const missing = checkRequiredEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    },
    "API /jobs/top10"
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }

  return createClient(supabaseUrl, serviceKey!, {
    auth: { persistSession: false },
  });
}

interface Top10CacheEntry {
  timestamp: number;
  data: any;
}

const top10Cache = new Map<string, Top10CacheEntry>();
const TOP10_CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes in-memory cache

function getTop10CacheKey(
  userId: string,
  candidate: CandidateProfile,
  limit: number,
  currency?: string,
  eligibility?: boolean,
  /** What the reader's own saved profile says, which is what the number is computed from (26 Dec 2026). Without it a
   * reader who saved a resume or changed their roles kept the old number for the cache's whole life, because the key
   * was built from the request body alone. */
  answersFingerprint = "none",
  /** The places the country filter uses (row 686, 2 Jan 2027). They decide which rows survive the pool filter, so a
   * reader with no resume - whose fingerprint is the constant "none" - kept the old list for five minutes after
   * changing them. The user id stays in the key; this only adds what the answer depends on. */
  places: string[] = []
): string {
  const headline = (candidate.headline || "").trim().toLowerCase();
  const skills = (candidate.skills || []).map((s) => s.trim().toLowerCase()).sort().join(",");
  const loc = (candidate.location || "").trim().toLowerCase();
  const expCount = (candidate.experience || []).length;
  const placeKey = (places || []).map((place) => String(place).trim().toLowerCase()).filter(Boolean).sort().join(",");
  return `${userId}:${limit}:${headline}:${loc}:${expCount}:${skills}:${currency || "default"}:${eligibility ?? true}:${answersFingerprint}:${placeKey}`;
}

/**
 * POST /api/jobs/top10
 * 
 * Server-Side Top 10 High-Compatibility Matching:
 * Transparently prefilters against the live active jobs corpus by the candidate's
 * verified skills and role titles, executes unified scoring server-side, and returns
 * only the top N results with full unlocked Pro data.
 */
export async function POST(req: Request) {
  return withRouteSpan("/api/jobs/top10", req, async () => {
    const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
    try {
    // 1. Verify Authorization Header (Bearer Supabase access token)
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Unauthorized. Please sign in to view Top 10 matches." },
        { status: 401 }
      );
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabaseAdmin = getSupabaseAdmin();

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return NextResponse.json(
        { error: "Invalid or expired session. Please sign in again." },
        { status: 401 }
      );
    }


    // Ban check (fails closed on lookup error)
    const banCheck = await verifyUserNotBanned(supabaseAdmin, user.id, user.user_metadata);
    if (banCheck.isBlocked) {
      return NextResponse.json(
        { error: banCheck.error || "Account suspended. Access revoked by administrator." },
        { status: banCheck.isServiceUnavailable ? 503 : 403 }
      );
    }

    // 2. Server-Managed Pro Entitlement Check (Single Source of Truth)
    // OrNull (28 Dec 2026): a subscriptions read that failed is not a verdict about the reader. Fail-closed is right
    // for a gate on an ACTION; this decides what to SHOW, so a failed read answers the retryable 503 the per-job route
    // already uses for the same fact, and only a row that was actually read can answer 403.
    const entitlement = await getServerEntitlementOrNull(user.id);
    if (entitlement === null) {
      return NextResponse.json(
        { error: "We could not check your plan just now. Please try again." },
        { status: 503 }
      );
    }
    if (!entitlement.isPro) {
      return NextResponse.json(
        {
          error: "CareerMonke Pro subscription required for Top 10 high-compatibility matches.",
          isPro: false,
          code: "PRO_REQUIRED",
        },
        { status: 403 }
      );
    }

    // 3. Parse Candidate Profile & Parameters
    const body = await req.json().catch(() => ({}));
    const candidate: CandidateProfile = body.candidate || null;
    const limit = typeof body.limit === "number" && body.limit > 0 ? Math.min(body.limit, 25) : 10;

    if (!candidate || !Array.isArray(candidate.skills)) {
      return NextResponse.json(
        { error: "Missing or invalid candidate profile.", jobs: [] },
        { status: 400 }
      );
    }

    // Fetch user preferences for eligibility filter and preferred currency
    let userLocations: string[] = [];
    let userSalaryCurrency: string | undefined;
    let userEligibilityPref = true;

    try {
      const { data: prefs } = await supabaseAdmin
        .from("user_preferences")
        .select("locations, eligibility_filter, salary_currency")
        .eq("user_id", user.id)
        .maybeSingle();

      if (prefs) {
        userLocations = Array.isArray(prefs.locations) ? prefs.locations : [];
        userSalaryCurrency = (prefs.salary_currency && prefs.salary_currency.trim().toUpperCase() !== "USD")
          ? prefs.salary_currency.trim().toUpperCase()
          : undefined;
        userEligibilityPref = prefs.eligibility_filter !== false;
      }
    } catch {}

    const { searchParams } = new URL(req.url);
    const eligibilityParam = searchParams.get("eligibility") || body.eligibility;
    let isEligibilityActive = userEligibilityPref;
    // Scope only, never a write (28 Dec 2026). This route persisted the parameter too, so a GET could change a reader's
    // saved filter - see the same change in /api/jobs/search. The settings path owns the preference; a feed request only
    // says what it wants for itself.
    if (eligibilityParam === "off") {
      isEligibilityActive = false;
    } else if (eligibilityParam === "on") {
      isEligibilityActive = true;
    }

    const preferredCurrency = searchParams.get("currency") || body.currency || userSalaryCurrency || undefined;

    // The reader's OWN saved profile, which is what the number is computed from (26 Dec 2026, the owner's call via
    // main: "top10 scores the saved profile"). It is the same answers the card and the Pro detail score, so the same
    // job can no longer answer two numbers on two surfaces. The request body's candidate stays REQUIRED and stays the
    // relevance prefilter below - it decides which rows are candidates - and never scores a row: a reader with no
    // resume gets no number at all (option (a), 26 Dec 2026), the same null the card and the detail answer.
    const storedAnswers = await loadDisplayScoreAnswers(supabaseAdmin, user.id);
    // Whether the saved profile is what scores this request. A preferences row is not enough: the number is the
    // resume against the job, so a reader with preferences and no readable resume has nothing to score.
    //
    // 26 Dec 2026, the owner's call via main - option (a): that reader gets NO number here, not a number computed from
    // the request body. The card and the Pro detail both answer null for them (`sharedDisplayScore` and
    // `sharedDisplayBreakdown` return null without a resume signals), so scoring the body here printed 36 with a
    // breakdown on a job that showed no number at all on the other two surfaces. One job, one answer. The rows are
    // still served - the owner's rule that the feed is never an empty list stands - they simply carry no number.
    const usingStored = Boolean(storedAnswers && hasResumeSignals(storedAnswers.resumeProfile));
    // The WHOLE answers object, not a hand-picked subset: the scorer reads roles, experience level, work model,
    // locations, employment types, categories, minimum salary, currency, the resume and the preferred skills
    // (displayScore.ts:68, and the gates at recommendations.ts:1148-1153, :1278-1284). A subset is how this rots the
    // next time the scorer reads one more field and the key does not move.
    const answersFingerprint = usingStored ? JSON.stringify(storedAnswers) : "none";

    // Check In-Memory Cache (brings latency down from ~6s to <10ms for returning dashboard loads)
    const cacheKey = getTop10CacheKey(
      user.id,
      candidate,
      limit,
      preferredCurrency,
      isEligibilityActive,
      answersFingerprint,
      userLocations
    );
    const cached = top10Cache.get(cacheKey);
    if (cached && Date.now() - cached.timestamp < TOP10_CACHE_TTL_MS) {
      return NextResponse.json(cached.data);
    }

    // 4. Transparent Server-Side Prefiltering from Live Database
    // Strategy: Filter candidate's verified skills & title keywords across active jobs
    const relevanceTerms = extractCandidateRelevanceTerms(candidate);

    let query = supabaseAdmin
      .from("jobs")
      .select(
        "id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, experience_years_min, experience_years_max"
      ).or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active");

    if (relevanceTerms.length > 0) {
      const orClauses = relevanceTerms.map((t) => `title.ilike.%${t}%`).join(",");
      query = query.or(orClauses);
    }

    // Trimmed to 120 most relevant rows: fast network transfer while providing plenty of candidates
    const { data: candidatePool, error: queryErr } = await query
      .order("posted_at", { ascending: false, nullsFirst: false })
      .limit(120);

    if (queryErr) {
      log.error("Query error", { error: queryErr?.message || String(queryErr) });
      return NextResponse.json({ error: "Failed to query jobs corpus" }, { status: 500 });
    }

    let rawPool = candidatePool || [];
    // Apply country eligibility auto-filtering to candidate pool BEFORE scoring
    if (isEligibilityActive && userLocations.length > 0) {
      rawPool = rawPool.filter((j) => isJobEligible(j, userLocations, { filterEnabled: true }));
    }

    let jobsToScore = rawPool;

    // Row 685, 2 Jan 2027: the pool was the newest 120 postings and the eligibility filter ran after that cut, so when
    // the newest rows were closed to this reader the older good ones were never read at all. One deeper read now
    // follows the cut, filtered the same way, and fills the pool from what it finds. Not a bigger 120: every request
    // would pay for it and most readers do not need it. A deeper read that fails serves the first rows, as before.
    const POOL_FILL_MIN = 20;
    const DEEPER_POOL_LIMIT = 1000;
    if (isEligibilityActive && userLocations.length > 0 && jobsToScore.length < POOL_FILL_MIN) {
      try {
        const { data: deeperPool } = await supabaseAdmin
          .from("jobs")
          .select(
            "id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, experience_years_min, experience_years_max"
          )
          .or(VISIBLE_SOURCE_FILTER)
          .eq("is_active", true)
          .eq("status", "active")
          .order("posted_at", { ascending: false, nullsFirst: false })
          .limit(DEEPER_POOL_LIMIT);

        const alreadyIn = new Set(jobsToScore.map((row: any) => row.id));
        for (const row of (deeperPool || []) as any[]) {
          if (alreadyIn.has(row.id)) continue;
          if (isJobEligible(row, userLocations, { filterEnabled: true })) {
            alreadyIn.add(row.id);
            jobsToScore.push(row);
          }
        }
      } catch {}
    }

    // Fallback: If candidate terms returned fewer than 20 results, widen pool with active verified jobs
    if (jobsToScore.length < 20) {
      const { data: fallbackPool } = await supabaseAdmin
        .from("jobs")
        .select(
          "id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, experience_years_min, experience_years_max"
        ).or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active")
        .order("posted_at", { ascending: false, nullsFirst: false })
        .limit(50);

      const existingIds = new Set(jobsToScore.map((j) => j.id));
      for (const f of fallbackPool || []) {
        if (!existingIds.has(f.id)) {
          if (!isEligibilityActive || userLocations.length === 0 || isJobEligible(f, userLocations, { filterEnabled: true })) {
            jobsToScore.push(f);
          }
        }
      }
    }

    // The posting body before the score, and before the card (score issue, 25 Dec 2026). This route selected
    // `description` and scored it as read: `jobs.description` is empty on most rows and the body lives in
    // `job_descriptions`, and on the Free path `jobs_public` hard-codes `NULL::text AS description`, so every row here
    // was scored on no text at all. One rule, the same one the feed and both details use, and the state travels with
    // the row so a card can say what the read came to.
    if (jobsToScore.length > 0) {
      const storedById = await readStoredDescriptions(supabaseAdmin, jobsToScore.map((r: any) => String(r.id)));
      for (const row of jobsToScore as any[]) hydrateScoreInputRow(row, storedById.get(String(row.id)));
    }

    // 5. ONE computation for the number and its parts (26 Dec 2026). This route used to serve two: the number was
    // `displaySumScore(shared.score)` - the ranking score pushed through the display scale - while the parts were
    // `computeFitDiagnostics`' own breakdown, and `withSharedScore` overwrote the fit score with the ranking one. With
    // ZERO_MATCH_DISPLAY = 35, every row whose raw ranking score landed between 1 and 35 printed exactly 35 next to
    // parts that could not reconstruct it: ten rows at 35, breakdowns spanning -15.83 to +24.67, measured live on
    // 3cb1d2abab1b. The card and both details already answer from one call (`sharedDisplayScore` +
    // `sharedDisplayBreakdown`), and this route now answers from the same one. `computeFitDiagnostics` keeps what it is
    // actually for - matched and missing skills, inferred signals, why-you-fit, gaps - and no longer carries a second
    // score or a second set of parts.
    const scoredAt = Date.now();
    // The saved profile when there is one. There is no fallback to the body: without a resume there is no number to
    // compute, which is the whole of option (a). `explainCandidate` below still uses the body's candidate to build the
    // fit explanation - what matched and what is missing is a reading of the posting against the request, not a score.
    const sharedAnswers = storedAnswers!;
    // computeFitDiagnostics takes a CandidateProfile, so the saved answers are expressed as one - the resume's skills,
    // titles and headline - rather than the body's candidate. When the reader has saved nothing this is the body's
    // candidate, which is then also what scored the row.
    const explainCandidate: CandidateProfile = usingStored
      ? ({
          name: "",
          email: "",
          phone: "",
          location: "",
          headline: (storedAnswers!.resumeProfile?.jobTitles || [])[0] || "",
          summary: "",
          skills: [...(storedAnswers!.resumeProfile?.skills || [])],
          experience: [],
          education: [],
          certifications: [],
          confirmedAt: "",
          updatedAt: "",
        } as unknown as CandidateProfile)
      : candidate;
    // `row: any`: jobsToScore's element type comes from the query builder and does not carry descriptionState,
    // which the hydrate above writes onto the row.
    const scoredJobs = jobsToScore.flatMap((row: any) => {
      // Only a scored row can be dropped for scoring zero. An unscored row is not a zero-match row - it is a row with
      // no number at all, and the card and the detail both serve it.
      const shared = usingStored ? scoreJobRecommendation(row, sharedAnswers, scoredAt) : null;
      if (shared && shared.score <= 0) return [];
      const originalSalary =
        salaryForDisplay(row);
      const displaySalary = preferredCurrency
        ? salaryForDisplay(row, { displayCurrency: preferredCurrency })
        : originalSalary;

      const standardizedJob: StandardJobScoringInput = {
        id: row.id,
        title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
        company: row.company || "",
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        remote: Boolean(row.remote),
        remote_scope: row.remote_scope || (row.remote ? "worldwide" : undefined),
        category: row.category || "other",
        skills: Array.isArray(row.skills) ? row.skills : [],
        description: row.description || "",
        salary_text: displaySalary || originalSalary || "",
      };

      // The one number, from the same call the card and the detail use, so the row's parts sum to it.
      const displayScore = shared ? displaySumScore(shared.score) : null;
      // The explainer reads the SAME answers the number does (26 Dec 2026). It used to read the request body's
      // candidate while the number, the parts and the revision came from the saved profile, so a row explained a
      // saved-profile number with the body's matched and missing skills - and the two surfaces then agreed on the
      // number and disagreed on the skills. The Pro detail answers both from displayAnswers (pro/route.ts:408-410);
      // this is the same rule with the same inputs.
      const fit = withSharedScore(computeFitDiagnostics(explainCandidate, standardizedJob), displayScore ?? 0);
      // `withSharedScore` needs a number and there is none here. A diagnostics block carrying a score the row does not
      // have would be the second number again, so the unscored row states null in both fields. The cast is deliberate:
      // the type says number because every other caller of this block has one.
      if (displayScore === null) {
        (fit as any).score = null;
        (fit as any).scoreGrade = null;
      }
      // `score` and `scoreGrade` stay for a caller that already reads them - they are the same number as the row's
      // matchScore now, not a second one. `breakdown` goes: it was the second set of parts, computed by a different
      // scorer, and it is what made a row print a number its own parts could not reconstruct. The parts a caller should
      // read are the row's `matchBreakdown`, from the same call as the number.
      const { breakdown: _secondSetOfParts, ...diagnostics } = fit;

      const liveJob: LiveJob = {
        id: row.id,
        title: row.title ? cleanJobTitle(row.title) : "Untitled Position",
        company: row.company || "",
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        date: formatPostedDate(row.posted_at || row.first_seen_at),
        salary: displaySalary || originalSalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
        category: row.category || "other",
        remote: Boolean(row.remote),
        remoteScope: row.remote_scope || undefined,
        remoteEligibility: row.remote_eligibility || undefined,
        country: displayCountry(row.country_code, row.country),
        type: wireJobType(row.job_type),
        directSource: Boolean(row.apply_url),
        applyUrl: row.apply_url || "",
        applyDestination: classifyApplyDestination(row.apply_url || ""),
        description: row.description || "",
        // `?? null`, not the bare field: without it the key disappeared from the JSON exactly when the row was not
        // hydrated, which is indistinguishable from a field that was never meant to exist - and that is how a whole
        // night went into asking whether the route carried it at all.
        descriptionState: row.descriptionState ?? null,
        // The card's years chip, from the row's own text and the pair the select now carries (26 Dec 2026). This route
        // never selected experience_years_min / experience_years_max, so a top10 row could not draw a chip at all.
        experience: experienceFact(row),
        // The number, its parts and its provenance, all from the one call above. A row served without a revision is a
        // number nobody can check against the inputs it was computed from.
        matchScore: displayScore,
        matchBreakdown: shared ? sharedDisplayBreakdown(row, sharedAnswers, true, scoredAt) : null,
        scoreRevision: shared ? scoreInputRevision(row, true, scoredAt, sharedAnswers) : null,
        skills: Array.isArray(row.skills) ? row.skills : [],
        postedAt: row.posted_at || row.first_seen_at,
      };

      return [{ job: liveJob, diagnostics }];
    });

    // 6. Sort by Match Score descending, then Recency descending
    // Null scores sort last rather than as zero: nothing is known about them, and recency is the only thing left.
    scoredJobs.sort((a, b) => {
      const sa = a.diagnostics.score ?? -1;
      const sb = b.diagnostics.score ?? -1;
      if (sb !== sa) {
        return sb - sa;
      }
      const timeA = new Date(a.job.postedAt || 0).getTime();
      const timeB = new Date(b.job.postedAt || 0).getTime();
      return timeB - timeA;
    });

    // 7. Deduplicate identical jobs (same title+company+location) and duplicate company postings
    const seenDedupe = new Set<string>();
    const seenCompanyRole = new Set<string>();
    const dedupedScoredJobs: typeof scoredJobs = [];

    for (const item of scoredJobs) {
      const normTitle = (item.job.title || "").trim().toLowerCase().replace(/\s+/g, " ");
      const normCompany = (item.job.company || "").trim().toLowerCase();
      const normLoc = (item.job.location || "").trim().toLowerCase().replace(/\s+/g, " ");

      // Exact title + company + location key
      const exactKey = `${normTitle}|${normCompany}|${normLoc}`;
      if (seenDedupe.has(exactKey)) {
        continue;
      }
      seenDedupe.add(exactKey);

      // Ensure identical base role at the same company doesn't appear multiple times
      // (e.g. Fastly "Threat Detection Analyst" posted in multiple regions)
      const baseTitle = normTitle.replace(/\([^)]*\)/g, "").trim();
      const companyRoleKey = `${baseTitle}|${normCompany}`;
      if (baseTitle.length >= 4 && seenCompanyRole.has(companyRoleKey)) {
        continue;
      }
      if (baseTitle.length >= 4) {
        seenCompanyRole.add(companyRoleKey);
      }

      dedupedScoredJobs.push(item);
    }

    const topRanked = dedupedScoredJobs.slice(0, limit);

    // Query exact active count for totalCorpus (same source as /api/stats)
    // The same count as /api/stats, and the same reason for reading the table rather than the view: an exact count
    // through `jobs_public` evaluates its per-row plan lookup and cannot use an index. Same number - the view's own
    // filter is `is_active = true`, which this query already states.
    // Through the shared cache: the same number serves every reader (21 Dec).
    const totalCorpus = (await getActiveJobsCount(supabaseAdmin)).count ?? dedupedScoredJobs.length;

    const responsePayload = {
      jobs: topRanked,
      // This counts rows the scorer evaluated, not the number of results returned.
      totalScored: usingStored ? dedupedScoredJobs.length : 0,
      jobsReturned: topRanked.length,
      totalCorpus,
      isPro: true,
    };

    // Cache the result for 5 minutes
    top10Cache.set(cacheKey, {
      timestamp: Date.now(),
      data: responsePayload,
    });

    return NextResponse.json(responsePayload);
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable || parsed.emptyVariable) {
        return NextResponse.json(parsed, { status: 500 });
      }
    } catch {}
    log.error("fatal error", routeErrorContext("GET /api/jobs/top10", err));
    reportRequestErrorToSentry(req, err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  });
}
