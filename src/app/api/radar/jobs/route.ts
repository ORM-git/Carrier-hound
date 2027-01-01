import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

import { getServerEntitlementOrNull } from "@/lib/billing/serverEntitlement";
import { resolveRadarCity } from "@/lib/geo/radarCityBucket";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { jobFunctionOrExpression } from "@/lib/jobs/jobFunctionFilter";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { createErrorResponse } from "@/lib/api/errorResponse";
import { reportErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";
import { createLogger } from "@/lib/observability/logger";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";
import { seniorityExperience } from "@/lib/jobs/seniorityExperience";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

/**
 * GET /api/radar/jobs - the jobs behind one radar pin.
 *
 * The drawer used to read jobs_public straight from the browser with the anon key and filter
 * `location ilike %City%`. jobs_public masks location to '' unless the reader is service_role or a
 * paying subscriber, so that query matched nothing for every anonymous and every free viewer: the
 * drawer showed the pin's count above "No active openings match the current filter". The filter has
 * to run where the column is readable and the masking happens on the way out, which is what this
 * route does (same shape as /api/jobs/search: base table with the service key, masking per viewer).
 *
 * The city predicate is the pin's own bucket, not just the city's display name: the trusted city
 * registry matches a name substring plus word-bounded aliases, and /api/radar counts its pins that
 * way. San Francisco is the whole Bay Area there (San Jose, Oakland, Palo Alto, ...), so a drawer
 * that filtered on the display name alone would list 19,176 of the 31,619 jobs the pin promises.
 *
 * No total is counted. A count over the alias predicate measured ~10s against production on
 * 12 Dec, which is the same statement-timeout shape that forced FEED_NO_COUNT on the feed. The
 * drawer shows the pin's own count for the unfiltered bucket and the loaded row count once a
 * filter is applied; hasNextPage comes from the extra row.
 */
// A route file may only export the handler and the route fields, so the city helper lives in
// @/lib/geo/radarCityBucket and is imported here.
export const runtime = "edge";

const baseLog = createLogger({ context: { route: "/api/radar/jobs" } });

const PAGE_SIZE_DEFAULT = 10;
const PAGE_SIZE_MAX = 25;

const ROW_COLUMNS =
  "id, title, company, location, country_code, remote_scope, remote_eligibility, job_type, salary_text, verified, source_type, apply_url, posted_at, discovered_at, last_seen_at, category, canonical_domain, logo_url, companies(logo_url, domain)";

// Same clause the drawer has always applied for the Internships toggle: stored job_type first, then
// the titles the ingest leaves as full_time.
const INTERNSHIP_OR =
  "job_type.eq.internship,title.imatch.\\yinternship\\y,title.imatch.\\yinternships\\y,title.imatch.\\yintern\\y,title.imatch.\\yco-?op\\y";

const REMOTE_OR = "remote_scope.eq.worldwide,remote_scope.eq.remote,location.ilike.%remote%";

function getSupabaseAdmin() {
  const supabaseUrl =
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") ||
    readRuntimeEnv("SUPABASE_URL") ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  // No anon fallback. The anon key cannot read public.jobs, so falling back to it made checkRequiredEnv pass on a
  // key that cannot do the job: a missing service key then surfaced as a 503 on a request instead of a configuration
  // error naming the variable. The gate has to be asked about the thing it actually needs.
  const serviceKey =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readRuntimeEnv("SUPABASE_SERVICE_KEY");

  const missing = checkRequiredEnv(
    { NEXT_PUBLIC_SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: serviceKey },
    "API /radar/jobs"
  );
  if (missing) throw new Error(JSON.stringify(missing));

  return createClient(supabaseUrl, serviceKey!, { auth: { persistSession: false } });
}

function twoLetterCountry(raw: string | null): string | null {
  const code = (raw || "").trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

export async function GET(req: Request) {
  return withRouteSpan("/api/radar/jobs", req, async () => {
    const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
    try {
      const { searchParams } = new URL(req.url);

      const cityParam = searchParams.get("city") || "";
      const worldwideRemote = ["worldwide-remote", "remote"].includes(cityParam.trim().toLowerCase());
      const cityResolution = worldwideRemote ? null : resolveRadarCity(cityParam);
      // An alias two cities claim is refused with its own code, so a caller can tell "we do not know this place" from
      // "two places answer to it" (gurgaon: gurugram and delhi-ncr). Picking one by registry order would make the
      // answer depend on line order in a file nobody reads.
      if (cityResolution?.kind === "ambiguous") {
        // The names live in the message: the error-shape contract sanctions `error`, `code`, `retryAfter` and `ok`
        // only, so a `cities` field would be dropped on the way out and read as if it had been sent.
        return createErrorResponse(400, `City name is ambiguous: ${cityResolution.cities.map((c) => c.name).join(" or ")}`, {
          code: "AMBIGUOUS_CITY",
        });
      }
      const bucket = cityResolution?.kind === "city" ? cityResolution.bucket : null;

      if (!worldwideRemote && !bucket) {
        return createErrorResponse(400, "Unknown city", { code: "UNKNOWN_CITY" });
      }

      const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
      const rawPageSize = parseInt(searchParams.get("pageSize") || String(PAGE_SIZE_DEFAULT), 10);
      const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.isFinite(rawPageSize) ? rawPageSize : PAGE_SIZE_DEFAULT));

      const supabaseAdmin = getSupabaseAdmin();

      // Optional viewer: a paying subscriber gets the real company, location and salary the
      // jobs_public view would have shown them; everyone else gets the masked row.
      let isPaid = false;
      let planUnknown = false;
      const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
      if (authHeader && authHeader.startsWith("Bearer ")) {
        const token = authHeader.replace("Bearer ", "").trim();
        try {
          const { data: { user } } = await supabaseAdmin.auth.getUser(token);
          if (user) {
            // OrNull (28 Dec 2026): a failed read is not "not paid". The rows this route serves are shaped by the
            // viewer, so answering a paying reader the masked shape on a read that failed is the same wrong statement
            // the detail page was making - it now answers the retryable 503 instead.
            const entitlement = await getServerEntitlementOrNull(user.id);
            if (entitlement === null) planUnknown = true;
            else isPaid = Boolean(entitlement.isPro);
          }
        } catch {
          isPaid = false;
        }
      }
      if (planUnknown) {
        // A read that did not answer is not "not paid": the rows below are shaped by the viewer, so the honest answer is
        // the retryable one, with the sentence the per-job route already uses for this same fact.
        return createErrorResponse(503, "We could not check your plan just now. Please try again.", { code: "PLAN_UNKNOWN" });
      }

      const from = (page - 1) * pageSize;
      const to = from + pageSize; // one extra row decides hasNextPage

      let query = supabaseAdmin
        .from("jobs")
        .select(ROW_COLUMNS)
        .or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active");

      if (worldwideRemote) {
        query = query.or(REMOTE_OR);
      } else {
        query = query.or(bucket!.orFilter);
        if (bucket!.countryFilter) query = query.or(bucket!.countryFilter);
        if (bucket!.uncodedFilter) query = query.or(bucket!.uncodedFilter);
      }

      const country = twoLetterCountry(searchParams.get("country"));
      if (country) query = query.eq("country_code", country);

      const category = (searchParams.get("category") || "").trim();
      if (category && category.toLowerCase() !== "all") {
        // The same predicate the feed uses. A raw `category ilike %x%` ORed with a title substring is exactly the
        // defect #1953 and #1964 removed from /api/jobs/search: it answers a chip with rows filed in another category
        // ("Policy Design Lead, Health" answered healthcare because of the word "health"). jobFunctionOrExpression
        // resolves the slug to its stored values and only falls back to title phrases for slugs that have none, so the
        // drawer and the feed cannot disagree about what a chip means. No flag gate here: this route shipped today, so
        // it has no legacy path of its own to migrate.
        const expr = jobFunctionOrExpression(category);
        if (expr) query = query.or(expr);
      }

      if (searchParams.get("remote") === "true") query = query.or(REMOTE_OR);
      if (searchParams.get("internship") === "true") query = query.or(INTERNSHIP_OR);
      if (searchParams.get("verified") === "true") query = query.eq("verified", true);

      const { data, error } = await query
        // Ordered on the column the feed's index serves. Ordering by discovered_at made Postgres sort the
        // whole alias match before the LIMIT and the statement timed out on the unfiltered city.
        .order("posted_at", { ascending: false, nullsFirst: false })
        .order("id", { ascending: false })
        .range(from, to);

      if (error) {
        log.error("radar city jobs query failed", { error: error.message || String(error), city: cityParam });
        return createErrorResponse(503, "Radar city jobs are temporarily unavailable");
      }

      const rows = (data || []) as any[];
      const hasNextPage = rows.length > pageSize;
      const pageRows = hasNextPage ? rows.slice(0, pageSize) : rows;

      const jobs = pageRows.map((row) => ({
        id: row.id,
        title: row.title ? cleanJobTitle(row.title) : "Engineering Role",
        // The same masking the jobs_public view applies to a non-paying reader. Location falls back
        // to the pin the reader clicked, which tells them nothing they did not just ask for.
        company: isPaid ? row.company || "" : MASKED_COMPANY_PLACEHOLDER,
        // Gated with the company name: a logo would identify the employer the mask is hiding.
        domain: isPaid ? row.canonical_domain || row.companies?.domain || null : null,
        logoUrl: isPaid ? row.logo_url ?? null : null,
        // The drawer drew a coloured letter tile for every card, including employers whose logo we already hold: AECOM
        // has companies.domain = aecom.com and a mirrored PNG in our own bucket, while all 3,084 of its active jobs
        // carry a null jobs.logo_url and a null canonical_domain, so the shared candidate chain had nothing to try.
        // Both slots are filled from the company row: the stored logo goes in the chain's stored-logo slot and the
        // domain falls back to companies.domain, exactly as logoCandidatesFor documents its own precedence. The
        // letter tile still renders underneath, so a missing mark degrades to what the panel shows today.
        companyLogoUrl: isPaid ? row.companies?.logo_url ?? null : null,
        location: isPaid ? row.location || "" : bucket?.name ?? "",
        countryCode: row.country_code ?? null,
        remoteScope: row.remote_scope || "unknown",
        remoteEligibility: row.remote_eligibility || "unrestricted",
        jobType: row.job_type || "full_time",
        salaryText: isPaid ? row.salary_text || null : null,
        verified: Boolean(row.verified),
        sourceType: row.source_type || "ats",
        // Apply links stay server-gated exactly as before: Pro unlocks them through /api/jobs/pro.
        applyUrl: null,
        postedAt: row.posted_at ?? null,
        discoveredAt: row.discovered_at ?? null,
        lastSeenAt: row.last_seen_at ?? null,
        // The chip draws the level the title and job_type state, not the stored column (30 Dec 2026).
        // seniorityExperience().level returns null when the title carries no level word, which is the whole point: the
        // column said "senior" on rows whose posting never did.
        seniority: seniorityExperience({ title: row.title, type: row.job_type ?? null, description: null }).level.value,
        category: row.category ?? null,
      }));

      return NextResponse.json({
        city: bucket?.name ?? "Worldwide Remote",
        cityId: bucket?.id ?? "worldwide-remote",
        page,
        pageSize,
        hasNextPage,
        isPaid,
        jobs,
      });
    } catch (err: any) {
      // main exports reportErrorToSentry(error, { requestId }); the request-id wrapper is gone.
      reportErrorToSentry(err, { requestId: req?.headers.get("x-request-id") ?? undefined });
      log.error("radar city jobs failed", { error: err?.message || String(err) });
      return createErrorResponse(503, "Radar city jobs are temporarily unavailable");
    }
  });
}
