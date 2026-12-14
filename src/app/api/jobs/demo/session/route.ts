import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { checkRateLimit, getClientIpFromRequest, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit, searchRateLimitStore } from "@/lib/api/sharedRateLimit";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { DEMO_SESSION_MAX_IDS, mintDemoSession } from "@/lib/demo/demoSession";
import { demoFunnelEnabled, demoSigningSecret } from "@/lib/demo/demoFlag";
import { createLogger } from "@/lib/observability/logger";

// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

const log = createLogger({ context: { route: "/api/jobs/demo/session" } });

/**
 * A flood guard on minting, not the guest's budget.
 *
 * The old shape counted every mint, ten per ten minutes, and it refused the eleventh category pick - which a curious
 * guest reaches in one sitting, because the tour invites them to go back and pick again. Live on 14 Dec that read to
 * the owner as "engineering is still broken": the guest was dropped back on the category list with a line.
 *
 * So the guest budget moved to where a session is actually used (DEMO_USED_SESSION_* in the read route): a category
 * that returns rows counts once per window, and re-touring a category is free. What is left here is the cost guard -
 * every mint is a Supabase id query, an auth check and an HMAC on a public route - set far above anything a guest
 * does and below anything a scraper wants. Owner's call, 14 Dec: 40 used sessions per IP per hour, and no human
 * should ever meet the mint guard.
 */
const DEMO_SESSION_RATE_LIMIT = { maxRequests: 60, windowSeconds: 3600 };

/** Off is a 404, not a 403: while the funnel is dark the route does not exist, which is what the client falls back on. */
const NOT_FOUND = { error: "not_found" };

/**
 * Nothing on this route is cacheable. The session names ten rows a guest may see unmasked for fifteen minutes;
 * a cached copy would outlive the token that authorised it, so every answer says so explicitly.
 */
const NO_STORE_HEADERS = { "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
}

/** The category the tour picked, as the catalog hands it back. Nothing else is accepted, and nothing is guessed. */
function readCategory(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const category = value.trim().toLowerCase();
  if (!category || category.length > 64) return null;
  if (!/^[a-z0-9][a-z0-9 _\-/&+.]*$/.test(category)) return null;
  return category;
}

/**
 * A signed-in reader gets no demo: the demo exists to show a guest what the product does before signing up, and a
 * signed-in reader already has the real feed under their own plan. The funnel treats this as "no demo here".
 */
async function signedInReader(request: Request, supabaseAdmin: any): Promise<boolean> {
  const header = request.headers.get("authorization") || request.headers.get("Authorization");
  if (header && header.startsWith("Bearer ")) {
    const token = header.slice("Bearer ".length).trim();
    if (token) {
      try {
        const { data } = await supabaseAdmin.auth.getUser(token);
        if (data?.user) return true;
      } catch {}
    }
  }
  try {
    const { createClient } = await import("@/lib/supabase/server");
    const client = await createClient();
    const { data } = await client.auth.getUser();
    if (data?.user) return true;
  } catch {}
  return false;
}

/**
 * POST /api/jobs/demo/session
 *
 * Mints the demo session: ten active rows for one category, named by a signed token that lasts fifteen minutes.
 * The ids are chosen here and never again, so the tour and the post-pricing return are guaranteed to be the same
 * ten; the read route serves only what this token names.
 *
 * Answers: 404 {error:"not_found"} while the flag is off, 401 {error:"signed_in"} for a reader with a session,
 * 400 {error:"bad_category"} for input this route will not query with, 404 {error:"no_demo_jobs"} when the category
 * has nothing active behind it, 503 {error:"not_configured"} when the signing secret is missing.
 */
export async function POST(request: Request) {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  if (!demoFunnelEnabled(cfEnv)) {
    return json(NOT_FOUND, 404);
  }

  const secret = demoSigningSecret(cfEnv);
  if (!secret) {
    log.error("demo session: no signing secret in the environment");
    return json({ error: "not_configured" }, 503);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    body = null;
  }
  const category = readCategory(body?.category);
  if (!category) {
    return json({ error: "bad_category" }, 400);
  }

  const clientIp = getClientIpFromRequest(request);
  const limit = await checkSharedRateLimit(
    `demo-session:ip:${clientIp}`,
    DEMO_SESSION_RATE_LIMIT.maxRequests,
    DEMO_SESSION_RATE_LIMIT.windowSeconds,
    () =>
      checkRateLimit(
        clientIp,
        searchRateLimitStore,
        DEMO_SESSION_RATE_LIMIT.maxRequests,
        DEMO_SESSION_RATE_LIMIT.windowSeconds * 1000
      )
  );
  if (!limit.allowed) {
    log.info("demo session: mint rate limited", { retryAfter: limit.retryAfter });
    return NextResponse.json(
      { error: "rate_limited", retryAfter: Math.max(1, limit.retryAfter) },
      { status: 429, headers: { ...NO_STORE_HEADERS, "retry-after": String(Math.max(1, limit.retryAfter)) } }
    );
  }

  const supabaseAdmin = getSupabaseAdminClient(cfEnv);
  if (await signedInReader(request, supabaseAdmin)) {
    return json({ error: "signed_in" }, 401);
  }

  const { data, error } = await supabaseAdmin
    .from("jobs")
    .select("id")
    .or(VISIBLE_SOURCE_FILTER)
    .eq("status", "active")
    .eq("is_active", true)
    .eq("category", category)
    .order("posted_at", { ascending: false, nullsFirst: false })
    .limit(DEMO_SESSION_MAX_IDS);

  if (error) {
    log.error("demo session: id query failed", { category, error: String((error as any)?.message || error) });
    return json({ error: "query_failed" }, 500);
  }

  const ids = ((data || []) as Array<{ id: string }>).map((row) => row.id).filter(Boolean);
  if (ids.length === 0) {
    return json({ error: "no_demo_jobs" }, 404);
  }

  const token = await mintDemoSession({ ids, category, secret });
  return json({ token, ids });
}
