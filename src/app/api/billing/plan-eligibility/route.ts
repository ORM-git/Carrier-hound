import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { eligibilityMap, getOwnedPlan } from "@/lib/billing/planEligibility";
import { hasPaidBefore } from "@/lib/billing/offers";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { PLAN_ELIGIBILITY_LIMIT, planEligibilityRateLimitOptions } from "@/lib/billing/planEligibilityRateLimit";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";

// The signed-in user's current active plan and which plans they may buy now (same rule the order route enforces):
// weekly owned -> monthly and quarterly are upgrades; monthly owned -> only quarterly; quarterly owned -> none.
// User id comes only from the verified Bearer session. Read only; the server still re-checks at purchase.
const baseLog = createLogger({ context: { route: "/api/billing/plan-eligibility" } });

export const runtime = "edge";

const HEADERS = { "Cache-Control": "no-store" };
const fail = (status: number, code: string, error: string, extra?: Record<string, string>) =>
  NextResponse.json({ error, code }, { status, headers: { ...HEADERS, ...extra } });

async function getCloudflareEnv(deps?: any): Promise<Record<string, any> | undefined> {
  if (deps?.cfEnv) return deps.cfEnv;
  if (deps?.env) return deps.env;
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = mod?.getRequestContext?.();
    if (ctx?.env) return ctx.env as Record<string, any>;
  } catch {}
  return undefined;
}

export async function GET(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  const deps = (req as any).__testDeps || {};
  const cfEnv = await getCloudflareEnv(deps);
  try {
    if (getRuntimeEnv("NEXT_PUBLIC_BILLING_ENABLED", cfEnv) !== "true") {
      return fail(503, "BILLING_DISABLED", "Billing is currently unavailable");
    }
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return fail(401, "UNAUTHORIZED", "Missing or invalid authorization header");
    }
    const token = authHeader.replace("Bearer ", "").trim();

    let supabaseAdmin: any;
    if (deps.getSupabaseAdmin) {
      supabaseAdmin = deps.getSupabaseAdmin();
    } else {
      const url = getRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL", cfEnv) || getRuntimeEnv("SUPABASE_URL", cfEnv);
      const key = getRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY", cfEnv) || getRuntimeEnv("SUPABASE_SERVICE_KEY", cfEnv);
      if (!url || !key) {
        const empty = emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "billing/plan-eligibility", cfEnv);
        return fail(500, empty?.code ?? "CONFIG", empty?.error ?? "Supabase service configuration missing");
      }
      supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });
    }

    const { data: { user } = { user: null }, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    // A slow store must not refuse a reader on the pricing page (28 Dec 2026). This call was strict with no budget and
    // no fallback, so a store that missed the shared 250 ms budget answered 503 RATE_LIMIT_UNAVAILABLE - on the page
    // that decides what the reader may buy. Same fix as the order route and /api/ai (d19a20f8d): while the store cannot
    // answer, this isolate's own counter decides at the same window and ceiling, so spam protection is unchanged and
    // its refusal is still the 429 below. `fail_closed` stays the default for callers that do not opt in.
    const limiterKey = `billing_plan_eligibility:user:${user.id}`;
    const limiter = deps.checkRateLimit || checkSharedRateLimitStrict;
    const rl = await limiter(
      limiterKey,
      PLAN_ELIGIBILITY_LIMIT.maxRequests,
      PLAN_ELIGIBILITY_LIMIT.windowSeconds,
      planEligibilityRateLimitOptions(cfEnv, limiterKey)
    );
    if (!rl.allowed) {
      if (rl.source === "unavailable") {
        return fail(503, "RATE_LIMIT_UNAVAILABLE", "Temporarily unavailable. Please try again shortly.", { "Retry-After": "30" });
      }
      return fail(429, "RATE_LIMITED", "Too many requests", { "Retry-After": String(Math.max(1, Math.ceil(rl.retryAfter || 0))) });
    }

    const owned = await getOwnedPlan(supabaseAdmin, user.id);
    if (!owned.ok) {
      if (owned.broken) {
        // A subscription row that exists and cannot be read. Reported as an incident so someone sees it without
        // grepping a log - with no user id: the message names the classification and the reason, and the user id stays
        // in the server log line above it.
        reportRequestErrorToSentry(req, new Error(`subscription row cannot be read: ${owned.reason ?? "unknown"}`));
      }
      log.error("plan lookup failed");
      return fail(503, "PLAN_CHECK_UNAVAILABLE", "Could not verify your current plan");
    }
    // The pricing page asks for a spin or a code before a first checkout, and only for a first one.
    const before = await hasPaidBefore(supabaseAdmin, user.id);
    if (!before.ok) {
      log.error("paid order lookup failed");
      return fail(503, "PLAN_CHECK_UNAVAILABLE", "Could not verify your current plan");
    }
    return NextResponse.json(
      { currentPlan: owned.plan, plans: eligibilityMap(owned.plan), paidBefore: before.paid },
      { status: 200, headers: HEADERS }
    );
  } catch (err: any) {
    reportRequestErrorToSentry(req, err);
    return fail(500, "INTERNAL", "Internal server error");
  }
}
