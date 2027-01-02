import { createClient } from "@supabase/supabase-js";
import { emptyEnv } from "../../src/lib/api/envCheck";
import { getServerEntitlement } from "../../src/lib/billing/serverEntitlement";
import { verifyUserNotBanned } from "../../src/lib/admin/auth";
import { computeFitDiagnostics, displaySumScore, scoreInputRevision, StandardJobScoringInput, withSharedScore } from "../../src/lib/matcher/scoring";
import { hasResumeSignals, scoreJobRecommendation } from "../../src/lib/jobs/recommendations";
import { formatSalaryUnlessUnknown } from "../../src/lib/salary/parser";
import { extractCandidateRelevanceTerms, LiveJob } from "../../src/lib/jobs/service";
import { CandidateProfile } from "../../src/lib/resume/types";
import { isJobEligible } from "../../src/lib/jobs/eligibility";
import { safeLog } from "./_logger";
import { VISIBLE_SOURCE_FILTER } from "../../src/lib/jobs/sourcePolicy";
import { hydrateScoreInputRow, readStoredDescriptions } from "../../src/lib/jobs/descriptionRead";
import { loadDisplayScoreAnswers, sharedDisplayBreakdown } from "../../src/lib/jobs/displayScore";
import { experienceFact } from "../../src/lib/jobs/jobFacts";
import { MASKED_COMPANY_PLACEHOLDER } from "../../src/lib/jobs/radarCompanies";

function getSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const empty = !supabaseUrl || !serviceKey ? emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "Netlify /jobs-top10") : null;
  if (empty) throw new Error(JSON.stringify(empty));

  if (!supabaseUrl) {
    safeLog.error("[Netlify /jobs-top10] Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL");
    throw new Error(JSON.stringify({
      error: "Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL",
      missingVariable: "NEXT_PUBLIC_SUPABASE_URL",
    }));
  }

  if (!serviceKey) {
    safeLog.error("[Netlify /jobs-top10] Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY");
    throw new Error(JSON.stringify({
      error: "Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY",
      missingVariable: "SUPABASE_SERVICE_ROLE_KEY",
    }));
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

function formatDate(dateStr?: string | null): string {
  if (!dateStr) return "Recently";
  try {
    const d = new Date(dateStr);
    const now = new Date();
    const diffHours = Math.floor((now.getTime() - d.getTime()) / (1000 * 60 * 60));
    if (diffHours < 1) return "Just now";
    if (diffHours < 24) return `${diffHours}h ago`;
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays === 1) return "Yesterday";
    if (diffDays < 30) return `${diffDays}d ago`;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "Recently";
  }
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
  /** The reader's own saved profile, which is what the number is computed from (26 Dec 2026). Without it a reader who
   * saved a resume or changed their roles kept the old number for the cache's whole life. */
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

import { buildCorsHeaders, handleCorsPreflight } from "./_cors";

const CORS_OPTIONS = {
  allowedMethods: "POST, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export async function handler(event: any) {
  const preflight = handleCorsPreflight(event, CORS_OPTIONS);
  if (preflight) return preflight;

  const headers = {
    "Content-Type": "application/json",
    ...buildCorsHeaders(event, CORS_OPTIONS),
  };


  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" }),
    };
  }

  try {
    // 1. Verify Authorization Header (Bearer Supabase access token)
    const authHeader = event.headers.authorization || event.headers.Authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return {
        statusCode: 401,
        headers,
        body: JSON.stringify({ error: "Unauthorized. Please sign in to view Top 10 matches." }),
      };
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const supabaseAdmin = getSupabaseAdmin();

    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return {
        statusCode: 401,
        headers,
        body: JSON.stringify({ error: "Invalid or expired session. Please sign in again." }),
      };
    }


    // Ban check (fails closed on lookup error)
    const banCheck = await verifyUserNotBanned(supabaseAdmin, user.id, user.user_metadata);
    if (banCheck.isBlocked) {
      return {
        statusCode: banCheck.isServiceUnavailable ? 503 : 403,
        headers,
        body: JSON.stringify({ error: banCheck.error || "Account suspended. Access revoked by administrator." }),
      };
    }

    // 2. Server-Managed Pro Entitlement Check (Single Source of Truth)
    const entitlement = await getServerEntitlement(user.id);
    if (!entitlement.isPro) {
      return {
        statusCode: 403,
        headers,
        body: JSON.stringify({
          error: "CareerMonke Pro subscription required for Top 10 high-compatibility matches.",
          isPro: false,
          code: "PRO_REQUIRED",
        }),
      };
    }

    // 3. Parse Request Payload
    let body: any = {};
    try {
      body = JSON.parse(event.body || "{}");
    } catch (parseErr) {
      safeLog.warn("[Netlify /jobs-top10] Request body parse error", parseErr);
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Invalid JSON request body." }),
      };
    }

    const candidate: CandidateProfile = body.candidate || null;
    const limit = typeof body.limit === "number" && body.limit > 0 ? Math.min(body.limit, 25) : 10;

    if (!candidate || !Array.isArray(candidate.skills)) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Missing or invalid candidate profile.", jobs: [] }),
      };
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

    const eligibilityParam = event.queryStringParameters?.eligibility || body.eligibility;
    let isEligibilityActive = userEligibilityPref;
    if (eligibilityParam === "off") {
      isEligibilityActive = false;
      try {
        await supabaseAdmin.from("user_preferences").update({ eligibility_filter: false }).eq("user_id", user.id);
      } catch {}
    } else if (eligibilityParam === "on") {
      isEligibilityActive = true;
      try {
        await supabaseAdmin.from("user_preferences").update({ eligibility_filter: true }).eq("user_id", user.id);
      } catch {}
    }

    const preferredCurrency = event.queryStringParameters?.currency || body.currency || userSalaryCurrency || undefined;

    // Check In-Memory Cache (reduces repeat latency from ~6s to <10ms)
    // The reader's OWN saved profile, the same answers the card and the Pro detail score (26 Dec 2026). The body's
    // candidate stays required and stays the relevance prefilter; it is the scoring fallback only when the reader has
    // saved nothing.
    const storedAnswers = await loadDisplayScoreAnswers(supabaseAdmin, user.id);
    // A preferences row is not enough to score with: the number is the resume against the job, so a reader with
    // preferences and no readable resume has nothing to score. They get NO number rather than one computed from the
    // request body (26 Dec 2026, the owner's call via main, option (a)): the card and the Pro detail both answer null
    // for that reader, and a number here printed 36 on a job the other two surfaces showed no number for. The rows are
    // still served - never an empty list - they simply carry no number.
    const usingStored = Boolean(storedAnswers && hasResumeSignals(storedAnswers.resumeProfile));
    // The WHOLE answers object: the scorer reads eleven fields, so a hand-picked subset is how this rots.
    const answersFingerprint = usingStored ? JSON.stringify(storedAnswers) : "none";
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
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify(cached.data),
      };
    }

    // 4. Transparent Server-Side Prefiltering from Live Database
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
      console.error("[Netlify jobs-top10] Query error:", queryErr);
      return {
        statusCode: 500,
        headers,
        body: JSON.stringify({ error: "Failed to query jobs corpus" }),
      };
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

    // 5. ONE computation for the number and its parts, the same one the app route and the card use (26 Dec 2026).
    // This twin passed the RAW ranking score into withSharedScore while the app route passed
    // displaySumScore(ranking), so the two deployments could answer two different numbers for the same row; and both
    // served computeFitDiagnostics' own breakdown as the parts, which cannot reconstruct either number.
    const scoredAt = Date.now();
    // No fallback to the body: without a resume there is no number to compute. `explainCandidate` still reads the
    // body's candidate to explain the posting against the request, which is not a score.
    const sharedAnswers = storedAnswers!;
    // The explainer reads the same answers the number does, expressed as the CandidateProfile it takes.
    const explainCandidate: CandidateProfile = usingStored
      ? ({
          name: "", email: "", phone: "", location: "",
          headline: (storedAnswers!.resumeProfile?.jobTitles || [])[0] || "",
          summary: "", skills: [...(storedAnswers!.resumeProfile?.skills || [])],
          experience: [], education: [], certifications: [], confirmedAt: "", updatedAt: "",
        } as unknown as CandidateProfile)
      : candidate;
    // `row: any`: jobsToScore's element type comes from the query builder and does not carry descriptionState,
    // which the hydrate above writes onto the row.
    const scoredJobs = jobsToScore.flatMap((row: any) => {
      // Only a scored row can be dropped for scoring zero; an unscored row has no number, it is not a zero-match row.
      const shared = usingStored ? scoreJobRecommendation(row, sharedAnswers, scoredAt) : null;
      if (shared && shared.score <= 0) return [];
      const originalSalary =
        formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period) ||
        row.salary_text || null;
      const displaySalary = preferredCurrency
        ? (formatSalaryUnlessUnknown(row.salary_min, row.salary_max, row.currency, row.salary_period, { displayCurrency: preferredCurrency }) || row.salary_text || null)
        : originalSalary;

      const standardizedJob: StandardJobScoringInput = {
        id: row.id,
        title: row.title || "Untitled Position",
        company: row.company || MASKED_COMPANY_PLACEHOLDER,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        remote: Boolean(row.remote),
        remote_scope: row.remote_scope || (row.remote ? "worldwide" : undefined),
        category: row.category || "engineering",
        skills: Array.isArray(row.skills) ? row.skills : [],
        description: row.description || "",
        salary_text: displaySalary || originalSalary || "",
      };

      const displayScore = shared ? displaySumScore(shared.score) : null;
      const fit = withSharedScore(computeFitDiagnostics(explainCandidate, standardizedJob), displayScore ?? 0);
      // No number on this row means no number in its diagnostics either: a block carrying a score the row does not have
      // is the second number again. The cast is deliberate - the type says number because every scored row has one.
      if (displayScore === null) {
        (fit as any).score = null;
        (fit as any).scoreGrade = null;
      }
      // `score`/`scoreGrade` stay and are the row's matchScore, not a second number; `breakdown` goes - it was the
      // second set of parts, from a different scorer. The parts to read are the row's `matchBreakdown`.
      const { breakdown: _secondSetOfParts, ...diagnostics } = fit;

      const liveJob: LiveJob = {
        id: row.id,
        title: row.title || "Untitled Position",
        company: row.company || MASKED_COMPANY_PLACEHOLDER,
        location: row.location || (row.remote ? "Remote (Worldwide)" : "Remote"),
        date: formatDate(row.posted_at || row.first_seen_at),
        salary: displaySalary || originalSalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
        category: row.category || "engineering",
        remote: Boolean(row.remote),
        remoteScope: row.remote_scope || undefined,
        remoteEligibility: row.remote_eligibility || undefined,
        country: row.country_code || row.country || "",
        type: row.job_type === "internship" ? "Internship" : "Full-time",
        directSource: Boolean(row.apply_url),
        applyUrl: row.apply_url || "",
        description: row.description || "",
        // `?? null`: without it the key vanished from the JSON whenever the row was not hydrated, which reads as a
        // field that was never meant to exist.
        descriptionState: row.descriptionState ?? null,
        // The years chip, from the pair the select now carries (26 Dec 2026). This twin's select never asked for it.
        experience: experienceFact(row),
        // The number, its parts and its provenance from the one call above.
        matchScore: displayScore,
        matchBreakdown: shared ? sharedDisplayBreakdown(row, sharedAnswers, true, scoredAt) : null,
        scoreRevision: shared ? scoreInputRevision(row, true, scoredAt, sharedAnswers) : null,
        skills: Array.isArray(row.skills) ? row.skills : [],
        postedAt: row.posted_at || row.first_seen_at,
      };

      return [{ job: liveJob, diagnostics }];
    });

    // 6. Sort by Match Score descending, then Recency descending. An unscored row sorts last rather than as zero:
    // nothing is known about it, and recency is the only thing left.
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
    const { count: totalActiveCount } = await supabaseAdmin
      .from("jobs_public")
      .select("id", { count: "exact", head: true }).or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active");
    const totalCorpus = totalActiveCount ?? dedupedScoredJobs.length;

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

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify(responsePayload),
    };
  } catch (err: any) {
    safeLog.error("[Netlify /jobs-top10]", err);
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable || parsed.emptyVariable) {
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify(parsed),
        };
      }
    } catch {}
    return {
      statusCode: 500,
      headers,
      body: JSON.stringify({ error: "Internal server error" }),
    };
  }
}
