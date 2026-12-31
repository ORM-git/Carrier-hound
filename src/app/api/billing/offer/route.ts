import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { getIssuedOrExistingOffer, readOffer } from "@/lib/billing/offerRoute";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { createLogger } from "@/lib/observability/logger";

// Pricing-page offer state. GET reads the caller's offer; POST issues it once (idempotent, one per user ever).
// The user id comes only from the verified Bearer session; the body and query are never read. The server fixes
// the percent and expiry. Display state only: the amount charged is decided by /api/billing/razorpay/order.
const baseLog = createLogger({ context: { route: "/api/billing/offer" } });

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

async function handle(req: Request, issue: boolean) {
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
        const empty = emptyEnv(["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"], "billing/offer", cfEnv);
        return fail(500, empty?.code ?? "CONFIG", empty?.error ?? "Supabase service configuration missing");
      }
      supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });
    }

    const { data: { user } = { user: null }, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    const limiter = deps.checkRateLimit || checkSharedRateLimitStrict;
    const rl = await limiter(`billing_offer:user:${user.id}`, 30, 60, { env: cfEnv });
    if (!rl.allowed) {
      if (rl.source === "unavailable") {
        return fail(503, "RATE_LIMIT_UNAVAILABLE", "Temporarily unavailable. Please try again shortly.", { "Retry-After": "30" });
      }
      return fail(429, "RATE_LIMITED", "Too many requests", { "Retry-After": String(Math.max(1, Math.ceil(rl.retryAfter || 0))) });
    }

    const result = issue ? await getIssuedOrExistingOffer(supabaseAdmin, user.id) : await readOffer(supabaseAdmin, user.id);
    if (!result.ok) {
      log.error("offer lookup failed");
      return fail(503, "OFFER_UNAVAILABLE", "Offers are temporarily unavailable");
    }
    return NextResponse.json({ offer: result.offer }, { status: 200, headers: HEADERS });
  } catch (err: any) {
    reportRequestErrorToSentry(req, err);
    return fail(500, "INTERNAL", "Internal server error");
  }
}

export async function GET(req: Request) {
  return handle(req, false);
}

export async function POST(req: Request) {
  return handle(req, true);
}
