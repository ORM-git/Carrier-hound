import { createClient } from "@supabase/supabase-js";
import { formatSalaryUnlessUnknown } from "../../src/lib/salary/parser";
import { verifyUserNotBanned } from "../../src/lib/admin/auth";
import { COUNTRY_CODE_TO_NAME, getCountryFilterClause } from "../../src/lib/countries";
import { sanitizeSearchQuery } from "../../src/lib/api/jobs";
import { detectCompanyCategory, detectRoleCategory, extractTopKeywords } from "../../src/lib/jobs/highVolumeEnrichment";
import { safeLog } from "./_logger";
import { VISIBLE_SOURCE_FILTER } from "../../src/lib/jobs/sourcePolicy";

function getSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  if (!supabaseUrl) {
    safeLog.error("[Netlify /jobs-pro] Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL");
    throw new Error(JSON.stringify({
      error: "Missing required environment variable: NEXT_PUBLIC_SUPABASE_URL",
      missingVariable: "NEXT_PUBLIC_SUPABASE_URL",
    }));
  }

  if (!serviceKey) {
    safeLog.error("[Netlify /jobs-pro] Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY");
    throw new Error(JSON.stringify({
      error: "Missing required environment variable: SUPABASE_SERVICE_ROLE_KEY",
      missingVariable: "SUPABASE_SERVICE_ROLE_KEY",
    }));
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

async function verifyProUser(event: any) {
  const authHeader = event.headers.authorization || event.headers.Authorization;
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


  // Ban check (fails closed on lookup error)
  const banCheck = await verifyUserNotBanned(supabaseAdmin, user.id, user.user_metadata);
  if (banCheck.isBlocked) {
    return {
      error: banCheck.error || "Account suspended. Access revoked by administrator.",
      status: banCheck.isServiceUnavailable ? 503 : 403,
      user: null,
      isPro: false,
    };
  }

  // Check subscription table directly on server
  const { data: sub, error: subError } = await supabaseAdmin
    .from("subscriptions")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (subError || !sub) {
    return {
      error: "Pro subscription required to access full job details.",
      status: 403,
      user,
      isPro: false,
    };
  }

  const now = new Date();
  const periodEnd = sub.current_period_end ? new Date(sub.current_period_end) : null;
  const graceEnd = sub.grace_period_end ? new Date(sub.grace_period_end) : null;

  const isGraceActive = sub.status === "in_grace_period" && graceEnd && graceEnd > now;
  const isActive = (sub.status === "active" || sub.status === "trialing") && (!periodEnd || periodEnd > now);

  if (!isActive && !isGraceActive) {
    return {
      error: "Subscription is expired or inactive.",
      status: 403,
      user,
      isPro: false,
    };
  }

  return { error: null, status: 200, user, isPro: true };
}

function resolveDescription(jobDescription: any, descriptionText: any): string {
  if (typeof jobDescription === "string" && jobDescription.trim().length > 0) {
    return jobDescription;
  }
  if (typeof descriptionText === "string" && descriptionText.trim().length > 0) {
    return descriptionText;
  }
  return "";
}

async function loadJobDescriptionsMap(supabaseAdmin: any, ids: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const validIds = Array.from(new Set(ids.filter(Boolean)));
  if (validIds.length === 0) return map;

  try {
    const { data: descRows } = await (supabaseAdmin as any)
      .from("job_descriptions")
      .select("job_id, description_text")
      .in("job_id", validIds);

    if (Array.isArray(descRows)) {
      for (const row of descRows) {
        if (row?.job_id && typeof row.description_text === "string") {
          map.set(row.job_id, row.description_text);
        }
      }
    }
  } catch {}

  return map;
}

import { buildCorsHeaders, handleCorsPreflight } from "./_cors";

const CORS_OPTIONS = {
  allowedMethods: "GET, POST, OPTIONS",
  allowedHeaders: "Content-Type, Authorization",
};

export async function handler(event: any) {
  const preflight = handleCorsPreflight(event, CORS_OPTIONS);
  if (preflight) return preflight;

  // The payload is unlocked for one subscriber, so no response from this function may be stored or shared:
  // no-store on every return, and Vary: Authorization so a cache can never hand one subscriber's unlock to
  // another. Origin stays in Vary because the CORS helper put it there.
  const corsHeaders = buildCorsHeaders(event, CORS_OPTIONS);
  const headers = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...corsHeaders,
    Vary: [corsHeaders?.Vary, "Authorization"].filter(Boolean).join(", "),
  };


  try {
    const authCheck = await verifyProUser(event);
    if (authCheck.error || !authCheck.user) {
      return {
        statusCode: authCheck.status,
        headers,
        body: JSON.stringify({ error: authCheck.error, isPro: false }),
      };
    }

    const supabaseAdmin = getSupabaseAdmin();

    // Fetch user preferences for preferred currency (convert only when explicitly set, not default 'USD')
    let userSalaryCurrency: string | undefined;

    try {
      const { data: prefs } = await supabaseAdmin
        .from("user_preferences")
        .select("salary_currency")
        .eq("user_id", authCheck.user.id)
        .maybeSingle();

      if (prefs?.salary_currency && prefs.salary_currency.trim().toUpperCase() !== "USD") {
        userSalaryCurrency = prefs.salary_currency.trim().toUpperCase();
      }
    } catch {}

    if (event.httpMethod === "GET") {
      const id = event.queryStringParameters?.id;
      const countryCodeParam = event.queryStringParameters?.country_code || event.queryStringParameters?.country;
      const preferredCurrency = event.queryStringParameters?.currency || userSalaryCurrency || undefined;

      if (!id) {
        if (countryCodeParam) {
          const code = sanitizeSearchQuery(countryCodeParam).toUpperCase().trim();
          let query = supabaseAdmin
            .from("jobs")
            .select("id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote, companies(name, logo_url, category, canonical_domain, domain)").or(VISIBLE_SOURCE_FILTER)
            .eq("status", "active")
            .eq("is_active", true);

          const orClause = getCountryFilterClause(code);
          if (orClause) {
            query = query.or(orClause);
          } else {
            query = query.eq("country_code", code);
          }

          const { data: jobs, error } = await query.order("posted_at", { ascending: false, nullsFirst: false }).limit(50);
          if (error) {
            return {
              statusCode: 500,
              headers,
              body: JSON.stringify({ error: "Failed to query jobs" }),
            };
          }

          const rawJobs = jobs || [];
          const descMap = await loadJobDescriptionsMap(supabaseAdmin, rawJobs.map((j: any) => j.id));

          const formattedJobs = rawJobs.map((j: any) => {
            const originalSalary = formatSalaryUnlessUnknown(j.salary_min, j.salary_max, j.currency, j.salary_period) || j.salary_text || null;
            const displaySalary = preferredCurrency
              ? (formatSalaryUnlessUnknown(j.salary_min, j.salary_max, j.currency, j.salary_period, { displayCurrency: preferredCurrency }) || j.salary_text || null)
              : originalSalary;
            const resolvedDesc = resolveDescription(j.description, descMap.get(j.id));
            return {
              ...j,
              description: resolvedDesc,
              role_category: j.role_category || detectRoleCategory(j.title, j.category, j.skills),
              top_keywords: Array.isArray(j.top_keywords) && j.top_keywords.length > 0
                ? j.top_keywords.slice(0, 8)
                : extractTopKeywords(j.title, resolvedDesc, j.skills, 8),
              is_remote: Boolean(j.is_remote ?? j.remote),
              company_category: j.companies?.category || detectCompanyCategory(j.company, null, null, j.country_code),
              country: j.country_code || j.country || "",
              salary_text: displaySalary || originalSalary || "",
              salary_display: displaySalary,
              salary_original: originalSalary,
            };
          });

          return {
            statusCode: 200,
            headers,
            body: JSON.stringify({ jobs: formattedJobs, isPro: true }),
          };
        }

        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Missing required query parameter: id" }),
        };
      }

      const { data: job, error }: any = await (supabaseAdmin as any)
        .from("jobs")
        .select("id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote, companies(name, logo_url, category, canonical_domain, domain)").or(VISIBLE_SOURCE_FILTER)
        .eq("id", id)
        .maybeSingle();

      if (error || !job) {
        return {
          statusCode: 404,
          headers,
          body: JSON.stringify({ error: "Job not found" }),
        };
      }

      const descMap = await loadJobDescriptionsMap(supabaseAdmin, [job.id]);

      const row: any = job;
      const originalSalary = formatSalaryUnlessUnknown(row.salary_min, job.salary_max, job.currency, job.salary_period) || job.salary_text || null;
      const displaySalary = preferredCurrency
        ? (formatSalaryUnlessUnknown(row.salary_min, job.salary_max, job.currency, job.salary_period, { displayCurrency: preferredCurrency }) || job.salary_text || null)
        : originalSalary;
      const isInactive = Boolean(row.is_active === false || row.status === "expired" || row.status === "closed");
      const resolvedSingleDesc = resolveDescription(job.description, descMap.get(job.id));
      const formattedJob = {
        ...job,
        description: resolvedSingleDesc,
        role_category: job.role_category || detectRoleCategory(job.title, job.category, job.skills),
        top_keywords: Array.isArray(job.top_keywords) && job.top_keywords.length > 0
          ? job.top_keywords.slice(0, 8)
          : extractTopKeywords(job.title, resolvedSingleDesc, job.skills, 8),
        is_remote: Boolean(job.is_remote ?? job.remote),
        company_category: job.companies?.category || detectCompanyCategory(job.company, null, null, job.country_code),
        country: job.country_code || job.country || "",
        salary_text: displaySalary || originalSalary || "",
        salary_display: displaySalary,
        salary_original: originalSalary,
        isExpired: isInactive,
        is_expired: isInactive,
        status: isInactive ? "expired" : (row.status || "active"),
        apply_url: isInactive ? "" : job.apply_url,
      };

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ job: formattedJob, isPro: true }),
      };
    }

    if (event.httpMethod === "POST") {
      let body: any = {};
      try {
        body = JSON.parse(event.body || "{}");
      } catch (err) {
        safeLog.warn("[Netlify /jobs-pro] Request body parse error", err);
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Invalid JSON body" }),
        };
      }

      const { ids, eligibility: bodyEligibility, currency: bodyCurrency } = body;
      if (!Array.isArray(ids) || ids.length === 0) {
        return {
          statusCode: 400,
          headers,
          body: JSON.stringify({ error: "Missing 'ids' array" }),
        };
      }

      const preferredCurrency = event.queryStringParameters?.currency || bodyCurrency || userSalaryCurrency || undefined;

      const { data: jobs, error }: any = await (supabaseAdmin as any)
        .from("jobs")
        .select("id, title, company, location, salary_text, salary_min, salary_max, currency, salary_period, description, skills, apply_url, remote, remote_scope, remote_eligibility, job_type, category, country, country_code, posted_at, first_seen_at, status, is_active, role_category, top_keywords, is_remote, companies(name, logo_url, category, canonical_domain, domain)").or(VISIBLE_SOURCE_FILTER)
        .in("id", ids.slice(0, 100));

      if (error) {
        return {
          statusCode: 500,
          headers,
          body: JSON.stringify({ error: "Failed to retrieve unlocked jobs" }),
        };
      }

      const rawJobs = jobs || [];
      const descMap = await loadJobDescriptionsMap(supabaseAdmin, rawJobs.map((j: any) => j.id));

      const formattedJobs = rawJobs.map((j: any) => {
        const originalSalary = formatSalaryUnlessUnknown(j.salary_min, j.salary_max, j.currency, j.salary_period) || j.salary_text || null;
        const displaySalary = preferredCurrency
          ? (formatSalaryUnlessUnknown(j.salary_min, j.salary_max, j.currency, j.salary_period, { displayCurrency: preferredCurrency }) || j.salary_text || null)
          : originalSalary;
        const resolvedDesc = resolveDescription(j.description, descMap.get(j.id));
        return {
          ...j,
          description: resolvedDesc,
          role_category: j.role_category || detectRoleCategory(j.title, j.category, j.skills),
          top_keywords: Array.isArray(j.top_keywords) && j.top_keywords.length > 0
            ? j.top_keywords.slice(0, 8)
            : extractTopKeywords(j.title, resolvedDesc, j.skills, 8),
          is_remote: Boolean(j.is_remote ?? j.remote),
          company_category: j.companies?.category || detectCompanyCategory(j.company, null, null, j.country_code),
          country: j.country_code || j.country || "",
          salary_text: displaySalary || originalSalary || "",
          salary_display: displaySalary,
          salary_original: originalSalary,
        };
      });

      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ jobs: formattedJobs, isPro: true }),
      };
    }

    return {
      statusCode: 405,
      headers,
      body: JSON.stringify({ error: "Method not allowed" }),
    };
  } catch (err: any) {
    safeLog.error("[Netlify /jobs-pro]", err);
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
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
