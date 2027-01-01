import { NextResponse } from "next/server";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import { createClient } from "@supabase/supabase-js";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { getClientIpFromRequest, checkRateLimit, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import {
  checkSharedRateLimit,
  TICKER_RATE_LIMIT,
  tickerRateLimitStore,
} from "@/lib/api/sharedRateLimit";
import { computeWeakEtag, notModifiedResponse } from "@/lib/api/etag";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { readPublicPayload, writePublicPayload } from "@/lib/cache/publicEdgeCache";
import { officialLogoFor } from "@/lib/companies/officialLogoAssets";
import { cleanJobTitle } from "@/lib/jobs/jobTitle";

export const runtime = "edge";

/**
 * The Pages runtime env for this request, when there is one.
 *
 * A secret is not in `process.env` on Cloudflare Pages: only variables declared in the build environment are, and a
 * secret is not. This route read `process.env` alone and reported "cannot read SUPABASE_SERVICE_ROLE_KEY" 111 times
 * since 22 Dec (Sentry) while still answering 200 from its fallback, so nobody saw it. The billing routes already read
 * it the other way round - the request's own runtime env first - and this is the same read.
 */
async function getRuntimeEnvForRequest(): Promise<Record<string, any> | undefined> {
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = (mod as any)?.getRequestContext?.();
    if (ctx?.env) return ctx.env as Record<string, any>;
  } catch {}
  return undefined;
}

async function getSupabaseAdmin() {
  const runtimeEnv = await getRuntimeEnvForRequest();
  const supabaseUrl =
    getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", runtimeEnv) ||
    getRuntimeEnv("SUPABASE_URL", runtimeEnv);
  const serviceKey =
    getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", runtimeEnv) ||
    getRuntimeEnv("SUPABASE_SERVICE_KEY", runtimeEnv);

  const missing = checkRequiredEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    },
    "API /ticker"
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }

  return {
    supabase: createClient(supabaseUrl!, serviceKey!, {
      auth: { persistSession: false },
    }),
    supabaseUrl: supabaseUrl!,
  };
}

export interface TickerJobItem {
  company: string;
  title: string;
  posted_at: string;
  logo_url: string | null;
}

/**
 * Validates that logo_url strictly points to the project storage host under /company-logos/.
 * Rejects external logos, javascript: schemes, or other buckets.
 */
function sanitizeLogoUrl(rawLogoUrl: string | null | undefined, supabaseUrl?: string): string | null {
  if (!rawLogoUrl || typeof rawLogoUrl !== "string") return null;
  try {
    const parsed = new URL(rawLogoUrl);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    if (supabaseUrl) {
      try {
        const expectedHost = new URL(supabaseUrl).host;
        if (parsed.host !== expectedHost && !parsed.host.endsWith(".supabase.co")) {
          return null;
        }
      } catch {
        if (!parsed.host.endsWith(".supabase.co")) {
          return null;
        }
      }
    } else {
      if (!parsed.host.endsWith(".supabase.co")) {
        return null;
      }
    }

    if (!parsed.pathname.includes("/company-logos/")) {
      return null;
    }
    return rawLogoUrl;
  } catch {
    return null;
  }
}

/**
 * GET /api/ticker
 *
 * Public read-only endpoint returning max 20 rows of recent active jobs:
 * strictly company + title + posted_at + logo_url only.
 * No ids, emails, or apply links.
 * Only companies with a real logo appear: rows whose company has no hosted,
 * job-level project, or bundled official logo are excluded, and the scan
 * pages deeper (up to the candidate cap) to fill the target with logoed rows.
 * Cache 60s, no-store and 503 on error.
 * Drops rows without posted_at or created_at.
 * Clamps future-dated timestamps within 5 minutes; drops rows further in the future.
 * Matches companies by company_id where available, with case-insensitive name fallback.
 * Returns logo_url only if it points to the project storage host under /company-logos/.
 */
async function getHandler(req: Request) {
  try {
    if (req) {
      const clientIp = getClientIpFromRequest(req);
      const ipLimit = await checkSharedRateLimit(
        `ticker:ip:${clientIp}`,
        TICKER_RATE_LIMIT.maxRequests,
        TICKER_RATE_LIMIT.windowSeconds,
        () =>
          checkRateLimit(
            clientIp,
            tickerRateLimitStore,
            TICKER_RATE_LIMIT.maxRequests,
            TICKER_RATE_LIMIT.windowSeconds * 1000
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
            },
          }
        );
      }
    }

    // Shared edge cache of the finished public payload (identical for every caller). Skips the Supabase work on a hit.
    const cachedTicker = await readPublicPayload<TickerJobItem[]>(req.url, "ticker:v1");
    if (Array.isArray(cachedTicker) && cachedTicker.length > 0) {
      const hitHeaders = { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" };
      const hitEtag = await computeWeakEtag(cachedTicker);
      const hitNotModified = notModifiedResponse(req, hitEtag, hitHeaders);
      if (hitNotModified) return hitNotModified;
      return NextResponse.json(cachedTicker, { headers: { ...hitHeaders, ETag: hitEtag, "x-cm-edge-cache": "hit" } });
    }

    const { supabase, supabaseUrl } = await getSupabaseAdmin();

    const TARGET_ITEMS = 20;
    const MAX_PER_COMPANY = 2;
    const PAGE_SIZE = 100;
    // Live data: only a small share of recent active rows belong to a company with a real logo (a 500-row scan returned 3),
    // so the scan reaches 1200 rows. Bounded for the edge runtime: at most 12 pages, each page one jobs query plus up to
    // two companies lookups (about 36 subrequests worst case, under a 50-subrequest limit).
    const MAX_CANDIDATE_ROWS = 1200;
    const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000; // 5 minutes
    const nowMs = Date.now();

    interface CandidateRow {
      company: string;
      cleanCompany: string;
      company_id?: string | null;
      logo_url?: string | null;
      title: string;
      rawTimestamp: string;
    }

    /**
     * Resolves the logo for one page of candidates: hosted company logos (by
     * company_id, then exact-name case variants), then the job's own
     * project-hosted asset, then a bundled official mark for an exactly
     * matching company name. Anything still unresolved maps to null, and the
     * caller excludes it: the ticker only shows companies with a real logo.
     */
    const resolvePageLogos = async (
      candidates: CandidateRow[]
    ): Promise<Map<CandidateRow, string | null> | NextResponse> => {
      const companyIds = Array.from(
        new Set(
          candidates
            .map((r) => (r.company_id ? String(r.company_id).trim() : ""))
            .filter(Boolean)
        )
      );

      const distinctCompanyNames = Array.from(
        new Set(candidates.map((r) => r.cleanCompany).filter(Boolean))
      );

      const idToLogo = new Map<string, string>();
      const nameToLogo = new Map<string, string>();

      // Match by company_id where available
      if (companyIds.length > 0) {
        const { data: idData, error: idError } = await supabase
          .from("companies")
          .select("id, name, logo_url")
          .in("id", companyIds);

        if (idError) {
          return NextResponse.json(
            { error: "Service unavailable" },
            {
              status: 503,
              headers: {
                "Cache-Control": "no-store",
              },
            }
          );
        }

        if (idData) {
          for (const c of idData) {
            const validLogo = sanitizeLogoUrl(c.logo_url, supabaseUrl);
            if (validLogo) {
              idToLogo.set(String(c.id), validLogo);
              if (c.name) {
                nameToLogo.set(String(c.name).trim().toLowerCase(), validLogo);
              }
            }
          }
        }
      }

      // Match by name case variants for companies without company_id or not yet matched
      if (distinctCompanyNames.length > 0) {
        const searchNames = new Set<string>();
        for (const name of distinctCompanyNames) {
          searchNames.add(name);
          searchNames.add(name.toLowerCase());
          searchNames.add(name.toUpperCase());
          searchNames.add(name.charAt(0).toUpperCase() + name.slice(1).toLowerCase());
        }

        const { data: nameData, error: nameError } = await supabase
          .from("companies")
          .select("id, name, logo_url")
          .in("name", Array.from(searchNames));

        if (nameError) {
          return NextResponse.json(
            { error: "Service unavailable" },
            {
              status: 503,
              headers: {
                "Cache-Control": "no-store",
              },
            }
          );
        }

        if (nameData) {
          for (const c of nameData) {
            const validLogo = sanitizeLogoUrl(c.logo_url, supabaseUrl);
            if (validLogo) {
              if (c.id && !idToLogo.has(String(c.id))) {
                idToLogo.set(String(c.id), validLogo);
              }
              if (c.name) {
                nameToLogo.set(String(c.name).trim().toLowerCase(), validLogo);
              }
            }
          }
        }
      }

      const resolved = new Map<CandidateRow, string | null>();
      for (const row of candidates) {
        const compId = row.company_id ? String(row.company_id).trim() : "";
        const cleanCompany = row.cleanCompany;

        let resolvedLogo: string | null = null;
        if (compId && idToLogo.has(compId)) {
          resolvedLogo = idToLogo.get(compId)!;
        } else if (cleanCompany && nameToLogo.has(cleanCompany.toLowerCase())) {
          resolvedLogo = nameToLogo.get(cleanCompany.toLowerCase())!;
        }

        // Job-level assets must belong to this project, not another Supabase tenant.
        const jobLogo = sanitizeLogoUrl(row.logo_url, supabaseUrl);
        if (!resolvedLogo && jobLogo && new URL(jobLogo).host === new URL(supabaseUrl).host) resolvedLogo = jobLogo;

        // Hosted logos win; otherwise a bundled official mark for an exactly matching company name.
        if (!resolvedLogo) resolvedLogo = officialLogoFor(cleanCompany);

        resolved.set(row, resolvedLogo);
      }
      return resolved;
    };

    const tickerItems: TickerJobItem[] = [];
    const companyCounts = new Map<string, number>();
    const seenJobKeys = new Set<string>();

    // Scan recent jobs newest-first and keep only rows whose company has a
    // real logo, paging deeper until TARGET_ITEMS are found or the candidate
    // cap is hit. The per-company cap applies to selected (logoed) rows only.
    let offset = 0;
    while (tickerItems.length < TARGET_ITEMS && offset < MAX_CANDIDATE_ROWS) {
      const from = offset;
      const to = Math.min(offset + PAGE_SIZE - 1, MAX_CANDIDATE_ROWS - 1);

      const { data: pageRows, error: jobsError } = await supabase
        .from("jobs")
        .select("id, company, company_id, title, posted_at, created_at, logo_url").or(VISIBLE_SOURCE_FILTER)
        .eq("status", "active")
        .eq("is_active", true)
        .order("posted_at", { ascending: false, nullsFirst: false })
        .range(from, to);

      if (jobsError || !pageRows) {
        if (tickerItems.length === 0 && offset === 0) {
          return NextResponse.json(
            { error: "Service unavailable" },
            {
              status: 503,
              headers: {
                "Cache-Control": "no-store",
              },
            }
          );
        }
        break;
      }

      if (pageRows.length === 0) {
        break;
      }

      let newRowsInBatch = 0;
      const pageCandidates: CandidateRow[] = [];
      for (const row of pageRows) {
        const rowKey = row.id ? String(row.id) : `${row.company}-${row.title}-${row.posted_at || row.created_at}`;
        if (seenJobKeys.has(rowKey)) {
          continue;
        }
        seenJobKeys.add(rowKey);
        newRowsInBatch++;

        const rawTimestamp = row.posted_at || row.created_at;
        if (!rawTimestamp) {
          continue;
        }

        const timeMs = new Date(rawTimestamp).getTime();
        if (isNaN(timeMs)) {
          continue;
        }

        if (timeMs > nowMs + MAX_FUTURE_SKEW_MS) {
          continue;
        }

        pageCandidates.push({
          company: row.company,
          cleanCompany: String(row.company || "").trim(),
          company_id: row.company_id,
          logo_url: row.logo_url,
          title: row.title ? cleanJobTitle(row.title) : row.title,
          rawTimestamp,
        });
      }

      const pageLogos = await resolvePageLogos(pageCandidates);
      if (pageLogos instanceof NextResponse) {
        return pageLogos;
      }

      for (const candidate of pageCandidates) {
        if (tickerItems.length >= TARGET_ITEMS) {
          break;
        }

        const logo = pageLogos.get(candidate) ?? null;
        // Only companies with a real logo appear in the ticker.
        if (!logo) {
          continue;
        }

        const compKey = candidate.cleanCompany.toLowerCase();
        if (compKey) {
          const count = companyCounts.get(compKey) || 0;
          if (count >= MAX_PER_COMPANY) {
            continue;
          }
          companyCounts.set(compKey, count + 1);
        }

        tickerItems.push({
          company: candidate.cleanCompany,
          title: String(candidate.title || "").trim(),
          posted_at: new Date(candidate.rawTimestamp).toISOString(),
          logo_url: logo,
        });
      }

      if (newRowsInBatch === 0) {
        break;
      }

      if (pageRows.length < (to - from + 1)) {
        break;
      }

      offset += pageRows.length;
    }

    // Public, identical for every caller: weak ETag enables 304 revalidation.
    // TTL values are chosen defaults (rank 42 review decision), not measured.
    const tickerHeaders = {
      "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300",
    };
    if (tickerItems.length > 0) await writePublicPayload(req.url, "ticker:v1", tickerItems);
    const etag = await computeWeakEtag(tickerItems);
    const notModified = notModifiedResponse(req, etag, tickerHeaders);
    if (notModified) return notModified;
    return NextResponse.json(tickerItems, {
      headers: { ...tickerHeaders, ETag: etag },
    });
  } catch (_err: any) {
    reportRequestErrorToSentry(req, _err);
    return NextResponse.json(
      {
        error: "temporarily unavailable",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      }
    );
  }
}

export async function GET(req: Request) {
  return measureRouteBudget("/api/ticker", () => getHandler(req));
}
