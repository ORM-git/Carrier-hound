import { createClient } from "@supabase/supabase-js";
import { countRetainedJobsToday } from "../../src/lib/api/retainedJobsToday";
import { twinRateLimitByIp } from "../../src/lib/security/netlifyTwinRateLimit";

function getSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL;
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl) {
    safeLog.error("[Netlify /stats] Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL");
    throw new Error(JSON.stringify({
      error: "Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL",
      missingVariable: "NEXT_PUBLIC_SUPABASE_URL",
    }));
  }

  if (!serviceKey) {
    safeLog.error("[Netlify /stats] Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY");
    throw new Error(JSON.stringify({
      error: "Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY",
      missingVariable: "SUPABASE_SERVICE_ROLE_KEY",
    }));
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

import { buildCorsHeaders, handleCorsPreflight } from "./_cors";
import { safeLog } from "./_logger";
import { VISIBLE_SOURCE_FILTER } from "../../src/lib/jobs/sourcePolicy";

const CORS_OPTIONS = {
  allowedMethods: "GET, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export async function handler(event?: any) {
  const preflight = handleCorsPreflight(event, CORS_OPTIONS);
  if (preflight) return preflight;

  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "public, max-age=300, s-maxage=300, stale-while-revalidate=600",
    ...buildCorsHeaders(event, CORS_OPTIONS),
  };

  try {
    const limited = await twinRateLimitByIp("stats", event, headers); // #1098 P3, flag OFF: null
    if (limited) return limited;

    const supabase = getSupabaseAdmin();
    const authHeader = event?.headers?.authorization || event?.headers?.Authorization;

    let isAuthenticated = false;
    let isApproved = false;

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
        safeLog.warn("[Netlify /stats] Token verification error", authErr);
      }
    }

    // 1. Retained job records created today (IST), raw public.jobs, no status/active/source filter.
    // See lib/api/retainedJobsToday.ts: single-flight, hard deadline, rows not unique vacancies.
    const retained = await countRetainedJobsToday(supabase);
    const recentJobs = retained.count as number;
    const isoNow = retained.asOf;
    const recentErr = !retained.ok;

    if (recentErr || typeof recentJobs !== "number" || !Number.isSafeInteger(recentJobs) || recentJobs < 0) {
      return {
        statusCode: 503,
        headers: {
          ...headers,
          "Cache-Control": "no-store",
        },
        body: JSON.stringify({ error: "Service unavailable" }),
      };
    }

    // Anonymous caller: return ONLY fields the public UI needs
    // (jobsToday, updatedAt). Strictly DO NOT expose totalJobs, companiesScanned,
    // activeJobs, or companies (zero aggregate job counts).
    if (!isAuthenticated) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({
          jobsToday: recentJobs,
          updatedAt: isoNow,
        }),
      };
    }

    // 2. Authenticated + approved users: query and return complete corpus metrics
    const { count: totalActive, error: activeErr } = await supabase
      .from("jobs")
      .select("id", { count: "exact", head: true }).or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active");

    if (activeErr) {
      return {
        statusCode: 503,
        headers: {
          ...headers,
          "Cache-Control": "no-store",
        },
        body: JSON.stringify({ error: "Service unavailable" }),
      };
    }

    const { count: companyCount, error: companyErr } = await supabase
      .from("companies")
      .select("id", { count: "exact", head: true });

    if (companyErr) {
      return {
        statusCode: 503,
        headers: {
          ...headers,
          "Cache-Control": "no-store",
        },
        body: JSON.stringify({ error: "Service unavailable" }),
      };
    }

    // These counts are exactly what the anonymous branch above withholds, so this response must never be
    // stored by a shared cache and must never be served to a request whose Authorization differs. Origin
    // stays in Vary because the CORS helper put it there.
    const authenticatedHeaders = {
      ...headers,
      "Cache-Control": "no-store",
      Vary: [(headers as any).Vary, "Authorization"].filter(Boolean).join(", "),
    };

    return {
      statusCode: 200,
      headers: authenticatedHeaders,
      body: JSON.stringify({
        activeJobs: totalActive ?? 0,
        companies: companyCount ?? 0,
        jobsToday: recentJobs,
        totalJobs: totalActive ?? 0,
        companiesScanned: companyCount ?? 0,
        updatedAt: isoNow,
      }),
    };
  } catch (err: any) {
    safeLog.error("[Netlify /stats]", err);
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
        // A configuration error is still a response from this handler: no-store, like every other error here.
        return {
          statusCode: 500,
          headers: {
            ...headers,
            "Cache-Control": "no-store",
          },
          body: JSON.stringify(parsed),
        };
      }
    } catch {}
    return {
      statusCode: 500,
      headers: {
        ...headers,
        "Cache-Control": "no-store",
      },
      body: JSON.stringify({
        error: "temporarily unavailable",
      }),
    };
  }
}
