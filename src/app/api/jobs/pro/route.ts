import { classifyApplyDestination } from "@/lib/jobs/applyDestination";
import { withWorkAuthorizationRequirements } from "@/lib/jobs/workAuthorizationRequirements";
import { withStoredSupplementalFields } from "@/lib/jobs/supplementalJobFieldsWire";
import { leanProListFields } from "@/lib/jobs/leanList";
import { loadDisplayScoreAnswers, sharedDisplayBreakdown, sharedRawScore } from "@/lib/jobs/displayScore";
import { scoreBasisOf } from "@/lib/jobs/scoreBasis";
import { loadResumeProfileForRankingWithOutcome } from "@/lib/onboarding/resumeParse";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { NextResponse } from "next/server";
import { displaySumScore, scoreInputRevision } from "@/lib/matcher/scoring";
import { createClient } from "@supabase/supabase-js";
import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { prepoolReadBudgetMs } from "@/lib/jobs/readBudget";
import { salaryForDisplay } from "@/lib/salary/parser";
import { verifyUserNotBanned } from "@/lib/admin/auth";
import { countryEqualityOnly, countryFilter, displayCountry } from "@/lib/countries";
import { sanitizeSearchQuery } from "@/lib/api/jobs";
import { detectCompanyCategory, detectRoleCategory, extractTopKeywords } from "@/lib/jobs/highVolumeEnrichment";

import { checkRequiredEnv } from "@/lib/api/envCheck";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";

import { createLogger } from "@/lib/observability/logger";
import { evaluateCompanyProfileFreshness } from "@/lib/company-profile/enrichment";
import { isEligibleCompanyJob, sanitizeCompanyProfile, type CompanyProfile } from "@/lib/company-profile/types";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { routeErrorContext } from "@/lib/observability/routeErrorContext";
import { readStoredDescriptions, resolveDescriptionRead, scoreInputRow } from "@/lib/jobs/descriptionRead";

const baseLog = createLogger({ context: { route: "/api/jobs/pro" } });

export const runtime = "edge";

/** Cloudflare bindings (the only place server flags live there), same as the feed routes. Undefined outside Cloudflare. */
async function getCfEnv(): Promise<Record<string, any> | undefined> {
  try {
    // Loaded lazily: the package only works inside the Cloudflare runtime, and importing it must never break the route.
    const { getRequestContext } = await import("@cloudflare/next-on-pages");
    const ctx = getRequestContext();
    return ctx?.env ? (ctx.env as Record<string, any>) : undefined;
  } catch {
    return undefined;
  }
}

function getSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  const missing = checkRequiredEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    },
    "API /jobs/pro"
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }

  return createClient(supabaseUrl, serviceKey!, {
    auth: { persistSession: false },
  });
}

async function verifyProUser(req: Request) {
  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { error: "Missing or invalid authorization token", status: 401, user: null };
  }

  const token = authHeader.replace("Bearer ", "").trim();
  const supabaseAdmin = getSupabaseAdmin();

  const {
    data: { user },
    error: userError,
  } = await supabaseAdmin.auth.getUser(token);

  if (userError || !user) {
    return { error: "Invalid or expired session. Please sign in again.", status: 401, user: null };
  }


  // Ban check first and on its own: a banned account must never reach the entitlement read below
  // (pinned by pro/__tests__/company-profile.test.ts), so this stays a serial hop rather than joining
  // the parallel wave.
  const banCheck = await verifyUserNotBanned(supabaseAdmin, user.id, user.user_metadata);
  if (banCheck.isBlocked) {
    return {
      error: banCheck.error || "Account suspended. Access revoked by administrator.",
      status: banCheck.isServiceUnavailable ? 503 : 403,
      user: null,
      isPro: false,
    };
  }

  // Server-managed subscription check — ONLY source of truth
  //
  // 18 Dec: this read had no budget of its own, while the feed's identical entitlement read has had one since the
  // auth-timeout patch. Same knob, RECOMMENDED_PREPOOL_BUDGET_MS, 1500ms by default, so one number governs both.
  //
  // What it cannot take is the feed's fallback. There, a timed-out entitlement read continues without the
  // decoration; here the read decides access, so there is nothing to continue without. It fails closed as a
  // retryable 503 rather than a 403, because a read that did not answer is not a "no" - a 403 would tell a paying
  // reader they are not Pro, which is a wrong statement about their own account.
  // The same reader the feed uses, with cfEnv resolved the same way: two copies of this expression is how the two
  // routes drift apart, and they had already started.
  const entitlementBudgetMs = prepoolReadBudgetMs(await getCfEnv());
  // A read that REJECTS stays a 500 through the caller's own error path (pinned by company-profile.test.ts: an
  // entitlement lookup that throws must not be reported as "you are not Pro"). Only a read that does not answer
  // inside the budget becomes the retryable 503, which is a new outcome rather than a reinterpretation of an old one.
  const PRO_ENTITLEMENT_TIMEOUT = Symbol("pro-entitlement-timeout");
  let entitlementTimer: ReturnType<typeof setTimeout> | undefined;
  // The read that FAILED must not become a verdict (28 Dec 2026). `getServerEntitlement` is the fail-closed wrapper:
  // a subscriptions read that errored, or missing service credentials, comes back as Free - and this route is deciding
  // what to SHOW, not what to allow, so "Free" here is a statement about a paying reader's own account. The OrNull
  // reader answers null for a failed read, and null takes the same retryable 503 a timeout already takes.
  let entitlementOrTimeout: Awaited<ReturnType<typeof getServerEntitlementOrNull>> | typeof PRO_ENTITLEMENT_TIMEOUT;
  try {
    entitlementOrTimeout = await Promise.race([
      getServerEntitlementOrNull(user.id, supabaseAdmin),
      new Promise<typeof PRO_ENTITLEMENT_TIMEOUT>((resolve) => {
        entitlementTimer = setTimeout(() => resolve(PRO_ENTITLEMENT_TIMEOUT), entitlementBudgetMs);
      }),
    ]);
  } finally {
    // The timer is cleared in a finally in the same scope that set it, so a rejected read cannot leave it running -
    // and so the lifecycle-cleanup guard can see the pair (it reads scopes, not promise chains).
    clearTimeout(entitlementTimer);
  }
  if (entitlementOrTimeout === PRO_ENTITLEMENT_TIMEOUT || entitlementOrTimeout === null) {
    // A read that did not answer and a read that FAILED are the same fact to the reader: we do not know their plan.
    // Both answer the retryable 503 with the sentence this route already had; neither may answer 403, which would tell
    // a paying reader they are not Pro.
    return {
      error: "We could not check your plan just now. Please try again.",
      status: 503,
      user,
      isPro: false,
    };
  }
  const entitlement = entitlementOrTimeout;
  if (!entitlement.isPro) {
    return {
      error: "Pro subscription required to access full job details.",
      status: 403,
      user,
      isPro: false,
    };
  }

  return { error: null, status: 200, user, isPro: true };
}

/**
 * One read of the preference row for the whole request: the display-score columns, the preferred-skill list
 * and the salary currency all live on that row. Returns ok:false on any error so the caller can fall back to
 * the three separate reads, which is what a schema missing one of these columns still needs.
 */
async function loadProPreferenceRow(supabaseAdmin: any, userId: string): Promise<{ ok: boolean; row: any }> {
  try {
    const { data, error } = await supabaseAdmin
      .from("user_preferences")
      .select("roles, experience_level, remote_preference, locations, employment_types, categories, min_salary, salary_currency, preferred_skills")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return { ok: false, row: null };
    return { ok: true, row: data };
  } catch {
    return { ok: false, row: null };
  }
}

/** Same rule the route has always applied: ignore the default 'USD', otherwise upper-case the saved code. */
function salaryCurrencyFromRow(row: any): string | undefined {
  const value = row?.salary_currency;
  if (typeof value !== "string") return undefined;
  const upper = value.trim().toUpperCase();
  return upper && upper !== "USD" ? upper : undefined;
}

/** The old salary-currency read, kept for the fallback path. */
async function readSalaryCurrency(supabaseAdmin: any, userId: string): Promise<string | undefined> {
  try {
    const { data: prefs } = await supabaseAdmin
      .from("user_preferences")
      .select("salary_currency")
      .eq("user_id", userId)
      .maybeSingle();
    return salaryCurrencyFromRow(prefs);
  } catch {
    return undefined;
  }
}

async function loadCompanyProfiles(supabaseAdmin: any, jobs: any[], currentJobId?: string) {
  const companyIds = Array.from(new Set(jobs.map((job) => job?.company_id).filter((id): id is string => typeof id === "string" && id.length > 0)));
  if (!companyIds.length) return new Map<string, CompanyProfile>();
  const [factsResult, leadersResult, newsResult, refreshResult] = await Promise.all([
    supabaseAdmin.from("company_profile_facts").select("company_id,fact_key,fact_value,source_url,source_kind,retrieved_at,observed_at,fact_status,conflict_value,conflict_source_url,conflict_source_kind,conflict_retrieved_at,conflict_observed_at").in("company_id", companyIds),
    supabaseAdmin.from("company_profile_leadership").select("id,company_id,name,role,role_as_of,source_url,retrieved_at").in("company_id", companyIds).order("role_as_of", { ascending: false, nullsFirst: false }).limit(120),
    supabaseAdmin.from("company_profile_news").select("id,company_id,headline,published_at,source_url,excerpt,retrieved_at").in("company_id", companyIds).order("published_at", { ascending: false }).limit(80),
    supabaseAdmin.from("company_profile_refresh_state").select("company_id,status,last_attempted_at,last_succeeded_at,next_refresh_at,last_error").in("company_id", companyIds),
  ]);
  const jobsByCompany = new Map<string, CompanyProfile["jobs"]>();
  if (currentJobId && companyIds.length === 1) {
    const companyId = companyIds[0];
    try {
      const { data: sameCompanyJobs, error } = await supabaseAdmin.from("jobs")
        .select("id,company_id,status,is_active,title,company,location,posted_at,companies(logo_url)").or(VISIBLE_SOURCE_FILTER)
        .eq("company_id", companyId).eq("status", "active").eq("is_active", true).neq("id", currentJobId)
        .order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(5);
      jobsByCompany.set(companyId, error ? { status: "error", jobs: [] } : {
        status: "ready",
        jobs: (sameCompanyJobs || []).filter((job: any) => isEligibleCompanyJob(job, companyId, currentJobId)).slice(0, 5).map((job: any) => ({ id: job.id, title: job.title ? cleanJobTitle(job.title) : "Untitled Position", company: job.company || "", location: job.location || "", postedAt: job.posted_at || null, logoUrl: job.companies?.logo_url || null })),
      });
    } catch {
      jobsByCompany.set(companyId, { status: "error", jobs: [] });
    }
  }
  const result = new Map<string, CompanyProfile>();
  for (const companyId of companyIds) {
    const facts: Record<string, any> = {};
    for (const row of factsResult.data || []) if (row.company_id === companyId) facts[row.fact_key] = { value: row.fact_value, sourceUrl: row.source_url, sourceKind: row.source_kind, retrievedAt: row.retrieved_at, observedAt: row.observed_at, status: row.fact_status, conflict: row.conflict_value ? { value: row.conflict_value, sourceUrl: row.conflict_source_url, sourceKind: row.conflict_source_kind, retrievedAt: row.conflict_retrieved_at, observedAt: row.conflict_observed_at } : null };
    const leaderRows = (leadersResult.data || []).filter((row: any) => row.company_id === companyId);
    const newsRows = (newsResult.data || []).filter((row: any) => row.company_id === companyId);
    const leadership = leaderRows.slice(0, 12).map((row: any) => ({ id: row.id, name: row.name, role: row.role, roleAsOf: row.role_as_of, sourceUrl: row.source_url, retrievedAt: row.retrieved_at }));
    const news = newsRows.slice(0, 8).map((row: any) => ({ id: row.id, headline: row.headline, publishedAt: row.published_at, sourceUrl: row.source_url, excerpt: row.excerpt }));
    const jobs = jobsByCompany.get(companyId) || { status: "unknown" as const, jobs: [] };
    const refreshState = (refreshResult.data || []).find((row: any) => row.company_id === companyId);
    const freshness = evaluateCompanyProfileFreshness({ now: new Date().toISOString(), state: refreshState, facts: Object.fromEntries(Object.entries(facts).map(([key, fact]: [string, any]) => [key, { retrievedAt: fact.retrievedAt, status: fact.status }])), leadership: leaderRows.map((row: any) => ({ retrievedAt: row.retrieved_at })), news: newsRows.map((row: any) => ({ publishedAt: row.published_at, retrievedAt: row.retrieved_at })) });
    result.set(companyId, sanitizeCompanyProfile({ companyId, facts, leadership, news, jobs, freshness: freshness.status })!);
  }
  return result;
}


// GET: Unlocks a single job by id or returns filtered jobs for a verified Pro subscriber
//
// Owner, 14 Dec: "every card carries a score ... No card may render without a number." A row the scorer rated at
// exactly 0 was scored, so it prints 0 here too. This route used to turn that 0 into null plus matchScoreSuppressed,
// which made the browser-pool unlock path the last surface where a card rendered the "Not scored yet" placeholder for
// a row that had been scored, and left the card and the detail disagreeing about the same job.
//
// Only a row with no score at all (no answers to score against) stays null. scoreBasis names which case this is, the
// same word the recommended route sends and the card reads through scoreIsComputed.
function proScoreFields(
  row: any,
  answers: Awaited<ReturnType<typeof loadDisplayScoreAnswers>>,
  scoredAt: number,
  /** The resume read did not answer, so a null here is a failure and not a fact about the reader (#3659). */
  resumeReadFailed = false,
) {
  const raw = sharedRawScore(row, answers, true, scoredAt);
  const matchScore = raw == null ? null : displaySumScore(raw);
  const scoreBasis = matchScore == null && resumeReadFailed ? ("read-failed" as const) : scoreBasisOf(matchScore);
  return { matchScore, scoreBasis };
}

export async function GET(req: Request) {
  return withRouteSpan("/api/jobs/pro", req, async () => {
    const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
    try {
    const authCheck = await verifyProUser(req);
    if (authCheck.error || !authCheck.user) {
      return NextResponse.json(
        { error: authCheck.error, isPro: false },
        { status: authCheck.status }
      );
    }

    const { searchParams } = new URL(req.url);
    const id = searchParams.get("id");
    const countryCodeParam = searchParams.get("country_code") || searchParams.get("country");

    const supabaseAdmin = getSupabaseAdmin();
    const cfEnv = await getCfEnv();
    // One read of the preference row now serves the display answers, the preferred-skill list and the salary
    // currency. It starts here and is awaited together with the jobs query below, so those two round trips
    // overlap instead of stacking. A failed read falls back to the three separate reads, as before.
    const preferenceRowPromise = loadProPreferenceRow(supabaseAdmin, authCheck.user.id);
    // One reference instant per response: every score and revision below is computed at it.
    const scoredAt = Date.now();

    // Filled from the single preference read, or from the fallback reads when that one failed.
    const resolved: { answers: Awaited<ReturnType<typeof loadDisplayScoreAnswers>>; currency: string | undefined } = {
      answers: null,
      currency: undefined,
    };
    // The resume profile is read HERE, once, with the feed's second chance, and passed in (#3659). The builder used to
    // issue this read itself, which left the detail with no retry and no way to say a failed read was a failure: a
    // reader whose profile did not arrive was shown the same "no score" as a reader who has no resume at all.
    let resumeProfile: Awaited<ReturnType<typeof loadResumeProfileForRankingWithOutcome>>["profile"] = null;
    let resumeReadFailed = false;
    let resumeLoadStarted = false;
    const loadResumeOnce = async () => {
      if (resumeLoadStarted) return;
      resumeLoadStarted = true;
      if (!isOnboardingStep2EnabledServer(cfEnv)) return;
      let outcome = await loadResumeProfileForRankingWithOutcome(supabaseAdmin, authCheck.user.id);
      if (outcome.failed) {
        // One retry, exactly as the feed retries a read that missed its budget: scoring a row needs nothing from a
        // slow store, and a second attempt is cheap next to telling a paid reader they have no resume.
        outcome = await loadResumeProfileForRankingWithOutcome(supabaseAdmin, authCheck.user.id);
      }
      resumeProfile = outcome.profile;
      resumeReadFailed = outcome.failed;
    };
    const applyPreferences = async (preferenceRow: Awaited<ReturnType<typeof loadProPreferenceRow>>) => {
      await loadResumeOnce();
      const fromRow = preferenceRow.ok
        ? { answers: await loadDisplayScoreAnswers(supabaseAdmin, authCheck.user.id, cfEnv, { row: preferenceRow.row, resumeProfile }), currency: salaryCurrencyFromRow(preferenceRow.row) }
        : { answers: await loadDisplayScoreAnswers(supabaseAdmin, authCheck.user.id, cfEnv), currency: await readSalaryCurrency(supabaseAdmin, authCheck.user.id) };
      resolved.answers = fromRow.answers;
      // Convert only when the caller or the saved preference names a currency that is not the default 'USD'.
      resolved.currency = searchParams.get("currency") || fromRow.currency || undefined;
    };

    if (!id) {
      if (countryCodeParam) {
        const code = sanitizeSearchQuery(countryCodeParam).toUpperCase().trim();
        let query = supabaseAdmin
          .from("jobs")
          .select("id, company_id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote, logo_url, companies(name, logo_url, category, canonical_domain, domain)").or(VISIBLE_SOURCE_FILTER)
          .eq("status", "active")
          .eq("is_active", true);

        const countryClause = countryFilter(code, countryEqualityOnly());
        if (countryClause.kind === "or") {
          query = query.or(countryClause.expr);
        } else {
          query = query.eq("country_code", countryClause.code);
        }

        const [jobsResponse, preferenceRow] = await Promise.all([
          query.order("posted_at", { ascending: false, nullsFirst: false }).limit(50),
          preferenceRowPromise,
        ]);
        const { data: jobs, error } = jobsResponse as any;
        if (error) {
          return NextResponse.json({ error: "Failed to query jobs" }, { status: 500 });
        }

        const rawJobs = jobs || [];
        await applyPreferences(preferenceRow);
        const displayAnswers = resolved.answers;
        const preferredCurrency = resolved.currency;
        const [descMap, profileMap] = await Promise.all([
          readStoredDescriptions(supabaseAdmin, rawJobs.map((j: any) => j.id)),
          loadCompanyProfiles(supabaseAdmin, rawJobs),
        ]);

        const formattedJobs = rawJobs.map((j: any) => {
          const originalSalary = salaryForDisplay(j);
          const displaySalary = preferredCurrency
            ? salaryForDisplay(j, { displayCurrency: preferredCurrency })
            : originalSalary;
          const descriptionRead = resolveDescriptionRead(j.description, descMap.get(j.id));
          const resolvedDesc = descriptionRead.text;
          // The scorer reads the same body the reader does (24 Dec). jobs.description is empty on almost every row -
          // 40,504 active rows against 766,418 in job_descriptions - so scoring the raw row scored a job on no text
          // at all and printed a different number here than /api/jobs/search printed for the same job. The map was
          // already in hand; it was applied to the returned object one line too late.
          const scoredRow = resolvedDesc === j.description ? j : { ...j, description: resolvedDesc };
          const unlockScoreFields = proScoreFields(scoredRow, displayAnswers, scoredAt, resumeReadFailed);
          return {
            ...j,
            applyDestination: classifyApplyDestination(j.apply_url),
            companyProfile: j.company_id ? profileMap.get(j.company_id) || null : null,
            description: resolvedDesc,
            descriptionState: descriptionRead.state,
            // 21 Dec 2026 (#3068): the third call site. A Pro row served without a computed score carries no revision -
            // the same rule as the search list, the search detail and the recommended route. This path stamped
            // unconditionally, so an unscored unlock row advertised a revision for a score that did not exist.
            scoreRevision: unlockScoreFields.matchScore === null ? null : scoreInputRevision(scoredRow, true, scoredAt, displayAnswers),
            ...unlockScoreFields,
            role_category: j.role_category || detectRoleCategory(j.title, j.category, j.skills),
            top_keywords: Array.isArray(j.top_keywords) && j.top_keywords.length > 0
              ? j.top_keywords.slice(0, 8)
              : extractTopKeywords(j.title, resolvedDesc, j.skills, 8),
            is_remote: Boolean(j.is_remote ?? j.remote),
            company_category: j.companies?.category || detectCompanyCategory(j.company, null, null, j.country_code),
            country: displayCountry(j.country_code, j.country),
            salary_text: displaySalary || originalSalary || "",
            salary_display: displaySalary,
            salary_original: originalSalary,
          };
        });

        // Same reference instant the scores above were computed at (row 43 card-vs-detail).
        return NextResponse.json({ jobs: formattedJobs, isPro: true, referenceInstant: new Date(scoredAt).toISOString() });
      }

      return NextResponse.json({ error: "Missing required query parameter: id" }, { status: 400 });
    }

    const [jobResponse, preferenceRow] = await Promise.all([
      (supabaseAdmin as any)
        .from("jobs")
        .select("id, company_id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote, logo_url, companies(name, logo_url, category, canonical_domain, domain)").or(VISIBLE_SOURCE_FILTER)
        .eq("id", id)
        .maybeSingle(),
      preferenceRowPromise,
    ]);
    const { data: job, error }: any = jobResponse;

    if (error || !job) {
      return NextResponse.json({ error: "Job not found" }, { status: 404 });
    }

    await applyPreferences(preferenceRow);
    const displayAnswers = resolved.answers;
    const preferredCurrency = resolved.currency;
    const [descMap, profileMap] = await Promise.all([
      readStoredDescriptions(supabaseAdmin, [job.id]),
      loadCompanyProfiles(supabaseAdmin, [job], job.id),
    ]);

    const row: any = job;
    const originalSalary = salaryForDisplay({ ...job, salary_min: row.salary_min });
    const displaySalary = preferredCurrency
      ? salaryForDisplay({ ...job, salary_min: row.salary_min }, { displayCurrency: preferredCurrency })
      : originalSalary;
    const isInactive = Boolean(row.is_active === false || row.status === "expired" || row.status === "closed");
    const singleDescriptionRead = resolveDescriptionRead(job.description, descMap.get(job.id));
    const resolvedSingleDesc = singleDescriptionRead.text;
    // The detail read scores the body the reader sees, as both list branches do (score issue, 25 Dec 2026). The body
    // resolver supplied the text for the returned object; the score, the revision and the breakdown were still made
    // from the raw row, whose column is empty on most rows, so the detail printed a lower number than the card.
    const scoredRow = scoreInputRow(row, descMap.get(job.id));
    const scoreFields = proScoreFields(scoredRow, displayAnswers, scoredAt, resumeReadFailed);
    const formattedJob = {
      ...job,
      companyProfile: job.company_id ? profileMap.get(job.company_id) || null : null,
      description: resolvedSingleDesc,
      descriptionState: singleDescriptionRead.state,
      scoreRevision: scoreFields.matchScore === null ? null : scoreInputRevision(scoredRow, true, scoredAt, displayAnswers),
      ...scoreFields,
      matchBreakdown: scoreFields.matchScore === null ? null : sharedDisplayBreakdown(scoredRow, displayAnswers, true, scoredAt),
      role_category: job.role_category || detectRoleCategory(job.title, job.category, job.skills),
      top_keywords: Array.isArray(job.top_keywords) && job.top_keywords.length > 0
        ? job.top_keywords.slice(0, 8)
        : extractTopKeywords(job.title, resolvedSingleDesc, job.skills, 8),
      is_remote: Boolean(job.is_remote ?? job.remote),
      company_category: job.companies?.category || detectCompanyCategory(job.company, null, null, job.country_code),
      country: displayCountry(job.country_code, job.country),
      salary_text: displaySalary || originalSalary || "",
      salary_display: displaySalary,
      salary_original: originalSalary,
      isExpired: isInactive,
      is_expired: isInactive,
      status: isInactive ? "expired" : (row.status || "active"),
      apply_url: isInactive ? "" : job.apply_url,
      applyDestination: classifyApplyDestination(isInactive ? "" : job.apply_url),
    };

    // Same reference instant the scores above were computed at (row 43 card-vs-detail).
    return NextResponse.json({ job: withWorkAuthorizationRequirements(await withStoredSupplementalFields(formattedJob, supabaseAdmin as never)), isPro: true, referenceInstant: new Date(scoredAt).toISOString() });
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
        return NextResponse.json(parsed, { status: 500 });
      }
    } catch {}
    log.error("GET error", routeErrorContext("GET /api/jobs/pro", err));
    reportRequestErrorToSentry(req, err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  });
}

// POST: Unlocks a list of jobs by IDs for a verified Pro subscriber
export async function POST(req: Request) {
  return withRouteSpan("/api/jobs/pro", req, async () => {
    const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
    try {
    const authCheck = await verifyProUser(req);
    if (authCheck.error || !authCheck.user) {
      return NextResponse.json(
        { error: authCheck.error, isPro: false },
        { status: authCheck.status }
      );
    }

    const body = await req.json().catch(() => ({}));
    const { ids, currency: bodyCurrency } = body;
    // Lean batch (list feeds): leave the description out of each row and send the derived Experience buckets instead.
    // Default stays the full record. Single-job GET is always full.
    const leanBatch = body?.lean === true;

    if (!Array.isArray(ids) || ids.length === 0) {
      return NextResponse.json(
        { error: "Missing required parameter 'ids' (non-empty string array)" },
        { status: 400 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();
    // One user_preferences read per request. The same row feeds the display score answers and the preferred
    // currency, and reading it twice put a second round trip on the response path for data already in hand.
    const displayColumns =
      "roles, experience_level, remote_preference, locations, employment_types, categories, min_salary, salary_currency, preferred_skills";
    let preferenceRow: any = null;
    try {
      const { data } = await supabaseAdmin
        .from("user_preferences")
        .select(displayColumns)
        .eq("user_id", authCheck.user.id)
        .maybeSingle();
      preferenceRow = data ?? null;
    } catch {}

    // Same explicit read and one retry as GET (#3659), so a failed read here is a failure and not a reader who has
    // no resume. The builder issues no resume read of its own once it is handed the profile.
    let resumeProfile: Awaited<ReturnType<typeof loadResumeProfileForRankingWithOutcome>>["profile"] = null;
    let resumeReadFailed = false;
    if (isOnboardingStep2EnabledServer(await getCfEnv())) {
      let outcome = await loadResumeProfileForRankingWithOutcome(supabaseAdmin, authCheck.user.id);
      if (outcome.failed) outcome = await loadResumeProfileForRankingWithOutcome(supabaseAdmin, authCheck.user.id);
      resumeProfile = outcome.profile;
      resumeReadFailed = outcome.failed;
    }
    const displayAnswers = await loadDisplayScoreAnswers(
      supabaseAdmin,
      authCheck.user.id,
      await getCfEnv(),
      preferenceRow ? { row: preferenceRow, resumeProfile } : undefined,
    );
    // One reference instant per response: every score and revision below is computed at it.
    const scoredAt = Date.now();

    // Preferred currency: convert only when explicitly set, never for the default USD.
    const currencyFromRow =
      typeof preferenceRow?.salary_currency === "string" ? preferenceRow.salary_currency.trim().toUpperCase() : "";
    const userSalaryCurrency: string | undefined = currencyFromRow && currencyFromRow !== "USD" ? currencyFromRow : undefined;

    const { searchParams } = new URL(req.url);
    const preferredCurrency = searchParams.get("currency") || bodyCurrency || userSalaryCurrency || undefined;

    const { data: jobs, error }: any = await (supabaseAdmin as any)
      .from("jobs")
      .select("id, company_id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote, logo_url, companies(name, logo_url, category, canonical_domain, domain)").or(VISIBLE_SOURCE_FILTER)
      .in("id", ids.slice(0, 100));

    if (error) {
      return NextResponse.json({ error: "Failed to retrieve unlocked jobs" }, { status: 500 });
    }

    const rawJobs = jobs || [];
    const descMap = await readStoredDescriptions(supabaseAdmin, rawJobs.map((j: any) => j.id));
    // A lean batch is a list response, and no list card reads companyProfile: the detail view fetches the company
    // block for the job it opens. Four company_profile reads per list request were fetched, joined and shipped for
    // nothing. The full record (a detail unlock) still carries them.
    const profileMap = leanBatch
      ? new Map<string, CompanyProfile>()
      : await loadCompanyProfiles(supabaseAdmin, rawJobs);

    const formattedJobs = rawJobs.map((j: any) => {
      const originalSalary = salaryForDisplay(j);
      const displaySalary = preferredCurrency
        ? salaryForDisplay(j, { displayCurrency: preferredCurrency })
        : originalSalary;
      const descriptionRead = resolveDescriptionRead(j.description, descMap.get(j.id));
      const resolvedDesc = descriptionRead.text;
      // Same rule on the list branch: the number is computed from the body the card shows, not from the column.
      const scoredRow = resolvedDesc === j.description ? j : { ...j, description: resolvedDesc };
      const listScoreFields = proScoreFields(scoredRow, displayAnswers, scoredAt, resumeReadFailed);
      return {
        ...j,
        applyDestination: classifyApplyDestination(j.apply_url),
      companyProfile: j.company_id ? profileMap.get(j.company_id) || null : null,
        ...(leanBatch
          ? leanProListFields({ title: j.title, description: resolvedDesc, skills: j.skills, category: j.category })
          : { description: resolvedDesc, descriptionState: descriptionRead.state }),
        scoreRevision: listScoreFields.matchScore === null ? null : scoreInputRevision(scoredRow, true, scoredAt, displayAnswers),
        ...listScoreFields,
        role_category: j.role_category || detectRoleCategory(j.title, j.category, j.skills),
        top_keywords: Array.isArray(j.top_keywords) && j.top_keywords.length > 0
          ? j.top_keywords.slice(0, 8)
          : extractTopKeywords(j.title, resolvedDesc, j.skills, 8),
        is_remote: Boolean(j.is_remote ?? j.remote),
        company_category: j.companies?.category || detectCompanyCategory(j.company, null, null, j.country_code),
        country: displayCountry(j.country_code, j.country),
        salary_text: displaySalary || originalSalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
      };
    });

    return NextResponse.json({ jobs: formattedJobs, isPro: true });
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
        return NextResponse.json(parsed, { status: 500 });
      }
    } catch {}
    log.error("POST error", { error: err?.message || String(err) });
    reportRequestErrorToSentry(req, err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
  });
}
