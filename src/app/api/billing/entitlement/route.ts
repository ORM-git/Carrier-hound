import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { getServerEntitlement } from "@/lib/billing/serverEntitlement";
import { getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { createLogger } from "@/lib/observability/logger";

// The signed-in user's own entitlement, answered by the server reader (service role, no RLS).
// Pages that can only see the browser's RLS read use this to settle the plan: the two readers
// share one decision table (src/lib/billing/entitlementRules.ts) but only this one sees every row,
// so its answer is the one that wins when they disagree.
const baseLog = createLogger({ context: { route: "/api/billing/entitlement" } });

export const runtime = "edge";

const HEADERS = { "Cache-Control": "no-store" };
const fail = (status: number, code: string, error: string) =>
  NextResponse.json({ error, code }, { status, headers: HEADERS });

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
      if (!url || !key) return fail(500, "CONFIG", "Supabase service configuration missing");
      supabaseAdmin = createClient(url, key, { auth: { persistSession: false } });
    }

    const { data: { user } = { user: null }, error: userError } = await supabaseAdmin.auth.getUser(token);
    if (userError || !user) return fail(401, "UNAUTHORIZED", "Invalid user session token");

    const status = await getServerEntitlement(user.id);
    return NextResponse.json(
      {
        isPro: status.isPro,
        status: status.status,
        planName: status.planName,
        inGracePeriod: status.inGracePeriod,
        graceDaysLeft: status.graceDaysLeft,
        expirationDate: status.expirationDate,
        isDefinitive: status.isDefinitive !== false,
      },
      { headers: HEADERS }
    );
  } catch (err) {
    log.error("[billing/entitlement] unexpected error", { error: err });
    return fail(500, "ENTITLEMENT_READ_FAILED", "Could not read entitlement");
  }
}
