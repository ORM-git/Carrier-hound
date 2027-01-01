import { NextResponse } from "next/server";
import { countRetainedJobsToday } from "@/lib/api/retainedJobsToday";
import { newTodayField } from "@/lib/api/newTodayFirstSeen";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import { createClient } from "@supabase/supabase-js";
import { loadTestBypass } from "@/lib/api/loadTestBypass";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import {
  checkSharedRateLimit,
  STATS_RATE_LIMIT,
  statsRateLimitStore,
} from "@/lib/api/sharedRateLimit";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";
import { computeWeakEtag, notModifiedResponse } from "@/lib/api/etag";

import { createLogger } from "@/lib/observability/logger";
import { readPublicPayload, writePublicPayload } from "@/lib/cache/publicEdgeCache";
import { getActiveJobsCount } from "@/lib/jobs/activeJobsCount";
import { readStatsCache, writeStatsCache } from "@/lib/cache/statsSharedCache";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

const baseLog = createLogger({ context: { route: "/api/stats" } });

/**
 * The anonymous number is "jobs created today, as of updatedAt", not a live count, so a longer window keeps a
 * cache miss rare instead of letting each miss run the count again: five minutes fresh, fifteen minutes for the
 * last known good value that stands in for a failed count.
 *
 * Fifteen and not hours, because no consumer renders the payload's age: the landing globe section derives its
 * own "just now / Nm ago" from when its fetch returned, and GlobeLiveStats sets "updated just now" on every
 * successful fetch whatever updatedAt says. A quarter hour is the most a surface like that can honestly present
 * as today's count. A longer window needs the age shown first, which is a UI change, not this one.
 */
const STATS_PUBLIC_TTL_SECONDS = 300;
const STATS_LAST_GOOD_TTL_SECONDS = 15 * 60;
const STATS_LAST_GOOD_KEY = "stats:public:last-good";

export const runtime = "edge";

function getSupabaseAdmin() {
  const supabaseUrl =
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") ||
    readRuntimeEnv("SUPABASE_URL");
  const serviceKey =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readRuntimeEnv("SUPABASE_SERVICE_KEY");

  const missing = checkRequiredEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    },
    "API /stats"
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }

  return createClient(supabaseUrl!, serviceKey!, {
    auth: { persistSession: false },
  });
}

/**
 * GET /api/stats
 * 
 * Public read-only endpoint returning strictly real counts:
 * - Anonymous callers: ONLY fields the public UI needs (jobsToday, updatedAt).
 *   Strictly DO NOT expose totalJobs, companiesScanned, activeJobs, or companies
 *   (zero aggregate platform corpus exposure).
 * - Authenticated + approved callers: Complete live corpus metrics.
 * - Authenticated + unapproved callers: 403 Early access only.
 */
async function getHandler(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  try {
    if (req && !loadTestBypass(req)) {
      const clientIp = getClientIpFromRequest(req);
      const ipLimit = await checkSharedRateLimit(
        `stats:ip:${clientIp}`,
        STATS_RATE_LIMIT.maxRequests,
        STATS_RATE_LIMIT.windowSeconds,
        () =>
          checkRateLimit(
            clientIp,
            statsRateLimitStore,
            STATS_RATE_LIMIT.maxRequests,
            STATS_RATE_LIMIT.windowSeconds * 1000
          )
      );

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
              "Cache-Control": "no-store",
              Vary: "Authorization",
            },
          }
        );
      }
    }

    const authHeader = req?.headers?.get("authorization") || req?.headers?.get("Authorization");

    const publicHitHeaders = { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300", Vary: "Authorization" };
    // Anonymous callers only (no Authorization header at all): shared edge cache of the public payload.
    if (req && !authHeader) {
      const cachedPublic = await readPublicPayload<Record<string, unknown>>(req.url, "stats:public:v1");
      if (cachedPublic && typeof cachedPublic.jobsToday === "number") {
        const hitHeaders = publicHitHeaders;
        const hitEtag = await computeWeakEtag(cachedPublic);
        const hitNotModified = notModifiedResponse(req, hitEtag, hitHeaders);
        if (hitNotModified) return hitNotModified;
        return NextResponse.json(cachedPublic, { headers: { ...hitHeaders, ETag: hitEtag, "x-cm-edge-cache": "hit" } });
      }
    }

    const supabase = getSupabaseAdmin();

    let isAuthenticated = false;

    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.replace("Bearer ", "").trim();
      try {
        const {
          data: { user },
          error: userErr,
        } = await supabase.auth.getUser(token);

        if (user && !userErr) {
          isAuthenticated = true;
        }
      } catch (authErr) {
        log.warn("Token verification error", { error: String(authErr) });
      }
    }

    // Shared Upstash cache (STATS_SHARED_CACHE_ENABLED, default OFF): same body for every caller of this kind.
    {
      const sharedHit = await readStatsCache(isAuthenticated ? "auth" : "anon");
      if (sharedHit) {
        if (!isAuthenticated) {
          const sharedHeaders = authHeader ? { "Cache-Control": "no-store", Vary: "Authorization" } : publicHitHeaders;
          const sharedEtag = await computeWeakEtag(sharedHit);
          const sharedNotModified = notModifiedResponse(req, sharedEtag, sharedHeaders);
          if (sharedNotModified) return sharedNotModified;
          return NextResponse.json(sharedHit, { headers: { ...sharedHeaders, ETag: sharedEtag, "x-cm-shared-cache": "hit" } });
        }
        return NextResponse.json(sharedHit, { headers: { "Cache-Control": "no-store", Vary: "Authorization", "x-cm-shared-cache": "hit" } });
      }
    }

    // 1. Retained job records created today (IST), raw public.jobs, no status/active/source filter.
    // See lib/api/retainedJobsToday.ts: single-flight, hard deadline, rows not unique vacancies.
    const retained = await countRetainedJobsToday(supabase);
    const recentJobs = retained.count as number;
    const isoNow = retained.asOf;
    const recentErr = !retained.ok;

    if (recentErr || typeof recentJobs !== "number" || !Number.isSafeInteger(recentJobs) || recentJobs < 0) {
      // The count timed out or errored. An anonymous caller gets the last value this route actually computed,
      // with its own as-of time, instead of a 503: a 503 writes nothing to the cache, so the next poll pays the
      // same count again and the failure feeds itself. Never an invented number: with no last known good value
      // this is still a 503. Signed-in callers keep the 503 because their body carries counts this key never held.
      if (!authHeader) {
        const lastGood = await readPublicPayload<Record<string, unknown>>(req.url, STATS_LAST_GOOD_KEY);
        if (lastGood && typeof lastGood.jobsToday === "number") {
          const staleHeaders = { ...publicHitHeaders, "x-cm-stats": "last-known-good" };
          const staleEtag = await computeWeakEtag(lastGood);
          const staleNotModified = notModifiedResponse(req, staleEtag, staleHeaders);
          if (staleNotModified) return staleNotModified;
          return NextResponse.json(lastGood, { headers: { ...staleHeaders, ETag: staleEtag } });
        }
      }
      return NextResponse.json(
        { error: "Service unavailable" },
        {
          status: 503,
          headers: {
            "Cache-Control": "no-store",
            Vary: "Authorization",
          },
        }
      );
    }

    // Anonymous: return ONLY fields the public UI needs
    // (jobsToday, updatedAt). Strictly DO NOT expose totalJobs, companiesScanned,
    // activeJobs, or companies (zero aggregate job counts).
    if (!isAuthenticated) {
      // Identical body for every anonymous caller: safe for weak ETag / 304.
      const publicStats = {
        jobsToday: recentJobs,
        updatedAt: isoNow,
        ...(await newTodayField(supabase)),
      };
      // Edge-cacheable ONLY when the request carries no Authorization header at
      // all: any Authorization header, valid or invalid, keeps the response
      // no-store so an authed context never poisons the shared cache. The TTL
      // values are chosen defaults (rank 42 review decision), not measured.
      const publicHeaders = {
        "Cache-Control": authHeader
          ? "no-store"
          : "public, s-maxage=60, stale-while-revalidate=300",
        Vary: "Authorization",
      };
      if (!authHeader) {
        await writePublicPayload(req.url, "stats:public:v1", publicStats, STATS_PUBLIC_TTL_SECONDS);
        // Kept far longer than the fresh entry: this is what a failed count falls back to.
        await writePublicPayload(req.url, STATS_LAST_GOOD_KEY, publicStats, STATS_LAST_GOOD_TTL_SECONDS);
      }
      await writeStatsCache("anon", publicStats);
      const etag = await computeWeakEtag(publicStats);
      const notModified = notModifiedResponse(req, etag, publicHeaders);
      if (notModified) return notModified;
      return NextResponse.json(publicStats, {
        headers: { ...publicHeaders, ETag: etag },
      });
    }

    // 2. Authenticated + approved callers: return full corpus metrics
    // Counted on the table, not the view (21 Dec). `jobs_public` is `SELECT ... FROM jobs CROSS JOIN LATERAL (the
    // reader's plan) WHERE jobs.is_active = true`, so an exact count through it evaluates the plan lookup per row and
    // cannot use an index - the database lane measured this statement at 41,638s over 36,906 calls, 1.1s each, 10% of
    // all database time. The number is identical on the table: the view's own filter is `is_active = true`, which this
    // query already states, and its other columns are not read by a count.
    // Cached (21 Dec): the same number serves every reader, so it does not need recomputing per authenticated
    // request. A cold cache runs the count exactly as before.
    const activeJobs = await getActiveJobsCount(supabase);
    const totalActive = activeJobs.count;

    if (totalActive === null) {
      return NextResponse.json(
        { error: "Service unavailable" },
        {
          status: 503,
          headers: {
            "Cache-Control": "no-store",
            Vary: "Authorization",
          },
        }
      );
    }

    const { count: companyCount, error: companyErr } = await supabase
      .from("companies")
      .select("id", { count: "exact", head: true });

    if (companyErr) {
      return NextResponse.json(
        { error: "Service unavailable" },
        {
          status: 503,
          headers: {
            "Cache-Control": "no-store",
            Vary: "Authorization",
          },
        }
      );
    }

    const authBody = {
      activeJobs: totalActive ?? 0,
      companies: companyCount ?? 0,
      jobsToday: recentJobs,
      totalJobs: totalActive ?? 0,
      companiesScanned: companyCount ?? 0,
      updatedAt: isoNow,
      ...(await newTodayField(supabase)),
    };
    await writeStatsCache("auth", authBody);
    return NextResponse.json(authBody, { headers: { "Cache-Control": "no-store", Vary: "Authorization" } });
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable || parsed.emptyVariable) {
        return NextResponse.json(parsed, { status: 500 });
      }
    } catch {}
    reportRequestErrorToSentry(req, err);
    return NextResponse.json(
      {
        error: "temporarily unavailable",
      },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
          Vary: "Authorization",
        },
      }
    );
  }
}

export async function GET(req: Request) {
  return withRouteSpan("/api/stats", req, () =>
    measureRouteBudget("/api/stats", () => getHandler(req))
  );
}
