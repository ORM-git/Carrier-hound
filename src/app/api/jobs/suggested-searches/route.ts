import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit } from "@/lib/api/sharedRateLimit";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import { createLogger } from "@/lib/observability/logger";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { JOB_FUNCTION_VALUES, jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import { categoriesForRoles } from "@/lib/onboarding/roleCategories";

export const runtime = "edge";

/**
 * GET /api/jobs/suggested-searches (owner, 9 Dec): replaces the hardcoded engineering
 * Suggested Searches sidebar list. Signed-in users pass their own saved roles (?roles=);
 * everyone else gets the biggest live categories. Every returned suggestion is backed by
 * a live count > 0, so its click always returns results.
 *
 * Public, read-only, anon key only over jobs_public (the masked surface anonymous search
 * uses): no paid field (company, salary, description, apply URL) can ever appear here.
 *
 * Honesty rule for the non-empty guarantee: the count predicate per category is a STRICT
 * SUBSET of the predicate /api/jobs/search applies for the same `category` value
 * (search/route.ts category chain): equality on the DB category values only, never the
 * title-ilike fallbacks. Subset count > 0 implies the search predicate is non-empty, so the
 * guarantee holds even if the two clauses drift apart. Keep COUNT_VALUES in sync with the
 * search route's equality sets.
 *
 * Chosen defaults (labeled per owner rule): 5 suggestions max, 3 roles max, 60 chars per
 * role, 5-minute shared cache so the count fan-out runs at most ~12x/hour globally.
 */
const MAX_SUGGESTIONS = 5;
const MAX_ROLES = 3;
const MAX_ROLE_LEN = 60;
const COUNT_TIMEOUT_MS = 4000;
const RATE_LIMIT = { maxRequests: 60, windowSeconds: 60 };
const rateLimitStore = new Map<string, { count: number; resetAt: number }>();

const baseLog = createLogger({ context: { route: "/api/jobs/suggested-searches" } });

/** DB category values counted per filter value: the equality subset of the search clause. */
const COUNT_VALUES: Record<string, string[]> = {
  ai: ["ai", "ai-ml"],
  data: ["data", "data-analytics"],
  engineering: ["engineering", "software"],
};
const countValues = (c: string) => COUNT_VALUES[c] ?? [c];

/** Public reader: anon key only, never the service-role key (same pattern as /api/jobs/suggest). */
function getSupabasePublicReader() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const missing = checkRequiredEnv(
    { NEXT_PUBLIC_SUPABASE_URL: supabaseUrl, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey },
    "API /jobs/suggested-searches"
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }
  return createClient(supabaseUrl!, anonKey!, { auth: { persistSession: false } });
}

interface Suggestion {
  name: string;
  category: string;
}

// Counts do not depend on ?roles=, so they are computed once per TTL per isolate and roles
// are applied after. Single-flight: concurrent misses share one fan-out, so the per-IP rate
// limit can never multiply the 16-count fan-out 60x. (A single grouped query would need an
// owner-run SQL function; PostgREST cannot GROUP BY through the client.)
const COUNTS_TTL_MS = 5 * 60 * 1000;
let countsCache: { at: number; counts: Map<string, number> } | null = null;
let countsInFlight: Promise<Map<string, number> | null> | null = null;

async function countCategory(client: any, category: string): Promise<number | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), COUNT_TIMEOUT_MS);
    try {
      // Same base predicates as /api/jobs/search (jobs_public is is_active OR status active).
      const { count, error } = await client
        .from("jobs_public")
        .select("id", { count: "exact", head: true })
        .or(VISIBLE_SOURCE_FILTER)
        .eq("is_active", true)
        .eq("status", "active")
        .in("category", countValues(category))
        .abortSignal(ctrl.signal);
      if (error) return null;
      return typeof count === "number" ? count : null;
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

async function getCategoryCounts(client: any): Promise<Map<string, number> | null> {
  const now = Date.now();
  if (countsCache && now - countsCache.at < COUNTS_TTL_MS) return countsCache.counts;
  if (countsInFlight) return countsInFlight;
  countsInFlight = (async () => {
    const categories = JOB_FUNCTION_VALUES;
    const results = await Promise.all(categories.map((c) => countCategory(client, c)));
    const counts = new Map<string, number>();
    let anyOk = false;
    categories.forEach((c, i) => {
      const n = results[i];
      if (n !== null) {
        anyOk = true;
        counts.set(c, n);
      }
    });
    if (!anyOk) return null;
    countsCache = { at: Date.now(), counts };
    return counts;
  })();
  try {
    return await countsInFlight;
  } finally {
    countsInFlight = null;
  }
}

async function getHandler(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });

  const clientIp = getClientIpFromRequest(req);
  const ipLimit = await checkSharedRateLimit(
    `suggested-searches:ip:${clientIp}`,
    RATE_LIMIT.maxRequests,
    RATE_LIMIT.windowSeconds,
    () => checkRateLimit(clientIp, rateLimitStore, RATE_LIMIT.maxRequests, RATE_LIMIT.windowSeconds * 1000)
  );
  if (!ipLimit.allowed) {
    return NextResponse.json(
      { error: "Rate limit exceeded. Please try again shortly.", retryAfter: ipLimit.retryAfter },
      { status: 429, headers: { "Retry-After": String(ipLimit.retryAfter), "Cache-Control": "no-store" } }
    );
  }

  const url = new URL(req.url);
  const roles = (url.searchParams.get("roles") || "")
    .split(",")
    .map((r) => r.trim())
    .filter((r) => r.length > 0 && r.length <= MAX_ROLE_LEN)
    .slice(0, MAX_ROLES);

  // Saved role -> its category id, only when the picker (and therefore search) resolves that id.
  const rolePairs: Array<{ role: string; category: string }> = [];
  for (const role of roles) {
    const id = categoriesForRoles([role])[0];
    if (id && JOB_FUNCTION_VALUES.includes(id) && !rolePairs.some((p) => p.category === id)) {
      rolePairs.push({ role, category: id });
    }
  }

  let client: ReturnType<typeof getSupabasePublicReader>;
  try {
    client = getSupabasePublicReader();
  } catch (e) {
    log.warn("env missing", { error: e instanceof Error ? e.message : String(e) });
    return NextResponse.json(
      { error: "Suggestions unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const counts = await getCategoryCounts(client);
  if (!counts) {
    log.warn("all category counts failed");
    return NextResponse.json(
      { error: "Suggestions unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const suggestions: Suggestion[] = [];
  for (const pair of rolePairs) {
    if ((counts.get(pair.category) ?? 0) > 0) {
      suggestions.push({ name: pair.role, category: pair.category });
    }
  }
  const covered = new Set(suggestions.map((s) => s.category));
  const top = JOB_FUNCTION_VALUES.filter((c) => !covered.has(c) && (counts.get(c) ?? 0) > 0)
    .sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0));
  for (const c of top) {
    if (suggestions.length >= MAX_SUGGESTIONS) break;
    suggestions.push({ name: jobFunctionLabel(c), category: c });
  }

  return NextResponse.json(
    { suggestions },
    { headers: { "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" } }
  );
}

export async function GET(req: Request) {
  return measureRouteBudget("/api/jobs/suggested-searches", () => getHandler(req));
}
