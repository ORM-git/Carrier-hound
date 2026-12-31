import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { resolveOrderPricing } from "@/lib/billing/quota";
import { validatePromoForOrder } from "@/lib/billing/promoCodes";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";

// Promo code check for the pricing page: POST { code, planCode } tells a signed-in user whether a typed code works for
// a plan and what the first payment would cost. Display only: the amount charged is decided by /api/billing/razorpay/order.
// Unknown, disabled and malformed codes all answer the same, and attempts are rate limited per user.
const baseLog = createLogger({ context: { route: "/api/billing/promo/check" } });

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

async function handle(req: Request) {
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
        const empty = emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "billing/promo/check", cfEnv);
        return fail(500, empty?.code ?? "CONFIG", empty?.error ?? "Supabase service configuration missing");
      }
      supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });
    }

    const { data: { user } = { user: null }, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    // Guessing guard: 10 checks per minute and 40 per hour per user, fail closed.
    const limiter = deps.checkRateLimit || checkSharedRateLimitStrict;
    for (const [suffix, max, win] of [["m", 10, 60], ["h", 40, 3600]] as const) {
      const rl = await limiter(`promo_check_${suffix}:user:${user.id}`, max, win, { env: cfEnv });
      if (!rl.allowed) {
        if (rl.source === "unavailable") {
          return fail(503, "RATE_LIMIT_UNAVAILABLE", "Temporarily unavailable. Please try again shortly.", { "Retry-After": "30" });
        }
        return fail(429, "RATE_LIMITED", "Too many attempts. Please wait a bit.", { "Retry-After": String(Math.max(1, Math.ceil(rl.retryAfter || 0))) });
      }
    }

    const body = await req.json().catch(() => ({}));
    const pricing = resolveOrderPricing({ planCode: typeof body?.planCode === "string" ? body.planCode : "monthly" });
    if (!pricing) return fail(400, "INVALID_PLAN", "Invalid plan");

    const check = await validatePromoForOrder(supabaseAdmin, user.id, body?.code, pricing);
    if (!check.ok) {
      return fail(check.status, check.code, "This promo code cannot be applied");
    }
    return NextResponse.json(
      // The validator already priced the code. Recomputing it here would run a 100% full grant through the
      // discount arithmetic, which refuses that percent by design, and the pricing page would never see its 100 branch.
      { ok: true, percent: check.percent, plan: pricing.code, regularPaise: check.regularPaise, discountedPaise: check.amountPaise },
      { status: 200, headers: HEADERS }
    );
  } catch (err: any) {
    log.error("promo check failed");
    reportRequestErrorToSentry(req, err);
    return fail(500, "INTERNAL", "Internal server error");
  }
}

export async function POST(req: Request) {
  return handle(req);
}
