import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import { getClientIpFromRequest, checkRateLimit } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit } from "@/lib/api/sharedRateLimit";
import { measureRouteBudget } from "@/lib/api/routeBudget";
import { serverTimingHeaders, startTiming } from "@/lib/observability/serverTiming";
import { createLogger } from "@/lib/observability/logger";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { JOB_FUNCTION_VALUES, jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import { categoriesForRoles } from "@/lib/onboarding/roleCategories";

export const runtime = "edge";

/**
 * GET /api/jobs/suggested-searches (owner, 9 Dec): replaces the hardcoded engineering
 * Suggested Searches sidebar list. Signed-in users pass their own saved roles (?roles=);
 * everyone else gets the biggest live categories. Every returned suggestion is backed by a
 * live row, so its click always returns results.
 *
 * Public, read-only, anon key only over jobs_public (the masked surface anonymous search
 * uses): no paid field (company, salary, description, apply URL) can ever appear here.
 *
 * 503 fix (11 Dec). The first version ran one `count: "exact"` per category, 13 of them in
 * parallel, with a 4s abort. Measured against production that can never succeed:
 *   - a single exact count through jobs_public with the base predicates is cancelled by the
 *     database statement timeout (57014) at ~15s, before the 4s abort is even the issue;
 *   - 13 parallel category queries queue behind each other: the first six answer in ~1s and
 *     the rest take 11-16s, two of them hitting 57014.
 * So every category came back null, `anyOk` stayed false, and every request answered 503.
 * Exact counts on this surface are not affordable, and neither is a fan-out.
 *
 * What it does now: ONE early-stopping read of active rows (no ORDER BY - an ordered read
 * through the view's `is_active OR status` predicate cannot use an index and hits the same
 * timeout), histogrammed in memory. Each returned suggestion is proven non-empty by the rows
 * actually returned, which is a stronger guarantee than a count. Ranking is by presence in
 * that sample rather than a full count, so the list is "busiest in a live sample", not an
 * exact census; the sidebar shows the same five suggestions for the same purpose.
 *
 * Honesty rule for the non-empty guarantee: the row predicate per category is a STRICT
 * SUBSET of the predicate /api/jobs/search applies for the same `category` value (search
 * route's category chain): equality on the DB category values only, never the title-ilike
 * fallbacks. A live row in that subset implies the search predicate is non-empty, so the
 * guarantee holds even if the two clauses drift apart. Keep COUNT_VALUES in sync with the
 * search route's equality sets.
 *
 * Chosen defaults (labeled per owner rule): 5 suggestions max, 3 roles max, 60 chars per
 * role, 5-minute shared cache so the sample runs at most ~12x/hour globally.
 */
const MAX_SUGGESTIONS = 5;
const MAX_ROLES = 3;
const MAX_ROLE_LEN = 60;
const SAMPLE_LIMIT = 1000;
const SAMPLE_TIMEOUT_MS = 4000;
const PROBE_TIMEOUT_MS = 2500;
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

// The live set does not depend on ?roles=, so it is computed once per TTL per isolate and
// roles are applied after. Single-flight: concurrent misses share one sample read, so the
// per-IP rate limit can never multiply it 60x.
const SCORES_TTL_MS = 5 * 60 * 1000;
let scoresCache: { at: number; scores: Map<string, number> } | null = null;
let scoresInFlight: Promise<Map<string, number> | null> | null = null;

/**
 * One early-stopping read of active rows, histogrammed by DB category value.
 * No ORDER BY on purpose: ordering by posted_at through jobs_public (is_active OR status)
 * cannot use an index and was cancelled at the statement timeout in production.
 */
async function readLiveCategorySample(client: any): Promise<Map<string, number> | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), SAMPLE_TIMEOUT_MS);
  try {
    // Same base predicates as /api/jobs/search (jobs_public is is_active OR status active).
    const { data, error } = await client
      .from("jobs_public")
      .select("category")
      .or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active")
      .limit(SAMPLE_LIMIT)
      .abortSignal(ctrl.signal);
    if (error || !Array.isArray(data)) return null;
    const counts = new Map<string, number>();
    for (const row of data) {
      const c = row?.category;
      if (typeof c === "string" && c.length > 0) counts.set(c, (counts.get(c) ?? 0) + 1);
    }
    return counts;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Filter-value scores from the sample: sum over that filter value's DB category values. */
function scoresFromSample(sample: Map<string, number>): Map<string, number> {
  const scores = new Map<string, number>();
  for (const c of JOB_FUNCTION_VALUES) {
    let n = 0;
    for (const v of countValues(c)) n += sample.get(v) ?? 0;
    if (n > 0) scores.set(c, n);
  }
  return scores;
}

async function getCategoryScores(client: any): Promise<Map<string, number> | null> {
  const now = Date.now();
  if (scoresCache && now - scoresCache.at < SCORES_TTL_MS) return scoresCache.scores;
  if (scoresInFlight) return scoresInFlight;
  scoresInFlight = (async () => {
    const sample = await readLiveCategorySample(client);
    if (!sample) {
      // Serve the last good list rather than 503 when the database stalls.
      return scoresCache ? scoresCache.scores : null;
    }
    const scores = scoresFromSample(sample);
    scoresCache = { at: Date.now(), scores };
    return scores;
  })();
  try {
    return await scoresInFlight;
  } finally {
    scoresInFlight = null;
  }
}

/**
 * Existence probe for one category the sample did not cover (a saved role's category, or a
 * small category). LIMIT 1 stops at the first matching row, so this stays cheap; it never
 * asks for a count.
 */
async function categoryHasJobs(client: any, category: string): Promise<boolean> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
  try {
    const { data, error } = await client
      .from("jobs_public")
      .select("id")
      .or(VISIBLE_SOURCE_FILTER)
      .eq("is_active", true)
      .eq("status", "active")
      .in("category", countValues(category))
      .limit(1)
      .abortSignal(ctrl.signal);
    if (error) return false;
    return Array.isArray(data) && data.length > 0;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function getHandler(req: Request) {
  // `app` is the whole handler and `db` the Supabase section inside it: the category sample plus any probes (15 Dec).
  const total = startTiming();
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
      {
        status: 429,
        headers: serverTimingHeaders(
          { app: total() },
          { "Retry-After": String(ipLimit.retryAfter), "Cache-Control": "no-store" },
        ),
      }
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

  const dbTimer = startTiming();
  const dbHeaders = (base: Record<string, string>) => serverTimingHeaders({ app: total(), db: dbTimer() }, base);
  let client: ReturnType<typeof getSupabasePublicReader>;
  try {
    client = getSupabasePublicReader();
  } catch (e) {
    log.warn("env missing", { error: e instanceof Error ? e.message : String(e) });
    return NextResponse.json(
      { error: "Suggestions unavailable." },
      { status: 503, headers: dbHeaders({ "Cache-Control": "no-store" }) }
    );
  }

  const scores = await getCategoryScores(client);
  if (!scores) {
    log.warn("live category sample failed");
    return NextResponse.json(
      { error: "Suggestions unavailable." },
      { status: 503, headers: dbHeaders({ "Cache-Control": "no-store" }) }
    );
  }

  const suggestions: Suggestion[] = [];
  const covered = new Set<string>();
  for (const pair of rolePairs) {
    // In the sample: proven live. Otherwise one cheap existence probe, still a live row.
    const live = scores.has(pair.category) || (await categoryHasJobs(client, pair.category));
    if (live && !covered.has(pair.category)) {
      suggestions.push({ name: pair.role, category: pair.category });
      covered.add(pair.category);
    }
  }

  const top = JOB_FUNCTION_VALUES.filter((c) => !covered.has(c) && (scores.get(c) ?? 0) > 0).sort(
    (a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)
  );
  for (const c of top) {
    if (suggestions.length >= MAX_SUGGESTIONS) break;
    suggestions.push({ name: jobFunctionLabel(c), category: c });
  }

  return NextResponse.json(
    { suggestions },
    { headers: dbHeaders({ "Cache-Control": "public, s-maxage=300, stale-while-revalidate=600" }) }
  );
}

export async function GET(req: Request) {
  return measureRouteBudget("/api/jobs/suggested-searches", () => getHandler(req));
}
