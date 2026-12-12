import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";

import { getServerEntitlement } from "@/lib/billing/serverEntitlement";
import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";
import { createLogger } from "@/lib/observability/logger";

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
export const runtime = "edge";

const baseLog = createLogger({ context: { route: "/api/radar/jobs" } });

const PAGE_SIZE_DEFAULT = 10;
const PAGE_SIZE_MAX = 25;

const ROW_COLUMNS =
  "id, title, company, location, country_code, remote_scope, remote_eligibility, job_type, salary_text, verified, source_type, apply_url, posted_at, discovered_at, last_seen_at, seniority, category";

// Same clause the drawer has always applied for the Internships toggle: stored job_type first, then
// the titles the ingest leaves as full_time.
const INTERNSHIP_OR = [
  "job_type.eq.internship",
  "title.ilike.%internship%",
  "title.ilike.%internships%",
  "title.ilike.% intern %",
  "title.ilike.intern %",
  "title.ilike.% intern",
  "title.ilike.%-intern%",
  "title.ilike.%(intern)%",
  "title.ilike.%co-op%",
  "title.ilike.%coop%",
].join(",");

const REMOTE_OR = "remote_scope.eq.worldwide,remote_scope.eq.remote,location.ilike.%remote%";

function getSupabaseAdmin() {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.SUPABASE_SERVICE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const missing = checkRequiredEnv(
    { NEXT_PUBLIC_SUPABASE_URL: supabaseUrl, SUPABASE_SERVICE_ROLE_KEY: serviceKey },
    "API /radar/jobs"
  );
  if (missing) throw new Error(JSON.stringify(missing));

  return createClient(supabaseUrl, serviceKey!, { auth: { persistSession: false } });
}

export interface RadarCityBucket {
  id: string;
  name: string;
  orFilter: string;
}

/**
 * The PostgREST `.or()` argument for one trusted city, mirroring what /api/radar counts:
 * the display name as a substring, plus every alias on a word boundary (so "sf" cannot match
 * Mansfield). Returns null for an id/name that is not in the registry.
 */
export function radarCityBucket(rawCity: string): RadarCityBucket | null {
  const wanted = (rawCity || "").trim().toLowerCase();
  if (!wanted) return null;

  const city = TRUSTED_CITIES.find(
    (c) => c.id.toLowerCase() === wanted || c.name.toLowerCase() === wanted
  );
  if (!city) return null;

  const parts = [`location.ilike.%${city.name}%`];
  for (const alias of city.aliases || []) {
    if (alias.toLowerCase() === city.name.toLowerCase()) continue;
    parts.push(`location.imatch.\\y${alias}\\y`);
  }

  return { id: city.id, name: city.name, orFilter: parts.join(",") };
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
      const bucket = worldwideRemote ? null : radarCityBucket(cityParam);

      if (!worldwideRemote && !bucket) {
        return NextResponse.json(
          { error: "Unknown city", code: "UNKNOWN_CITY", city: cityParam, jobs: [], hasNextPage: false },
          { status: 400 }
        );
      }

      const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
      const rawPageSize = parseInt(searchParams.get("pageSize") || String(PAGE_SIZE_DEFAULT), 10);
      const pageSize = Math.min(PAGE_SIZE_MAX, Math.max(1, Number.isFinite(rawPageSize) ? rawPageSize : PAGE_SIZE_DEFAULT));

      const supabaseAdmin = getSupabaseAdmin();

      // Optional viewer: a paying subscriber gets the real company, location and salary the
      // jobs_public view would have shown them; everyone else gets the masked row.
      let isPaid = false;
      const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
      if (authHeader && authHeader.startsWith("Bearer ")) {
        const token = authHeader.replace("Bearer ", "").trim();
        try {
          const { data: { user } } = await supabaseAdmin.auth.getUser(token);
          if (user) {
            const entitlement = await getServerEntitlement(user.id);
            isPaid = Boolean(entitlement.isPro);
          }
        } catch {
          isPaid = false;
        }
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
      }

      const country = twoLetterCountry(searchParams.get("country"));
      if (country) query = query.eq("country_code", country);

      const category = (searchParams.get("category") || "").trim();
      if (category && category.toLowerCase() !== "all") {
        const cleanCat = category.replace(/[%_(),"'`;\\$*]/g, " ").trim();
        if (cleanCat) {
          query = query.or(`category.ilike.%${cleanCat}%,title.ilike.%${cleanCat}%`);
        }
      }

      if (searchParams.get("remote") === "true") query = query.or(REMOTE_OR);
      if (searchParams.get("internship") === "true") query = query.or(INTERNSHIP_OR);
      if (searchParams.get("verified") === "true") query = query.eq("verified", true);

      const { data, error } = await query
        .order("discovered_at", { ascending: false, nullsFirst: false })
        .range(from, to);

      if (error) {
        log.error("radar city jobs query failed", { error: error.message || String(error), city: cityParam });
        return NextResponse.json(
          { degraded: true, jobs: [], hasNextPage: false, page, pageSize, city: bucket?.name ?? "Worldwide Remote" },
          { status: 503 }
        );
      }

      const rows = (data || []) as any[];
      const hasNextPage = rows.length > pageSize;
      const pageRows = hasNextPage ? rows.slice(0, pageSize) : rows;

      const jobs = pageRows.map((row) => ({
        id: row.id,
        title: row.title || "Engineering Role",
        // The same masking the jobs_public view applies to a non-paying reader. Location falls back
        // to the pin the reader clicked, which tells them nothing they did not just ask for.
        company: isPaid ? row.company || "Verified Employer" : "Verified Employer",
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
        seniority: row.seniority ?? null,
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
      reportRequestErrorToSentry(req, err);
      log.error("radar city jobs failed", { error: err?.message || String(err) });
      return NextResponse.json(
        { degraded: true, jobs: [], hasNextPage: false },
        { status: 503 }
      );
    }
  });
}
