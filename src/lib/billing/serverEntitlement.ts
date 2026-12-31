import { createClient } from "@supabase/supabase-js";
import { emptyEnv } from "@/lib/api/envCheck";
import { ProAccessStatus } from "./types";

import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "billing/serverEntitlement" } });

function resolvePlanName(planId?: string | null): string {
  if (!planId) return "Pro Member";
  const normalized = planId.toLowerCase();
  if (normalized.includes("week")) return "Weekly";
  if (normalized.includes("quarter")) return "Quarterly";
  if (normalized.includes("month") || normalized === "monthly" || normalized === "domestic_monthly_199") return "Monthly";
  return "Pro Member";
}

/**
 * Reads one runtime variable the way every other edge route in this repo does.
 *
 * process.env is checked first, so this is a no-op wherever it already works. On Cloudflare the
 * deployment's variables live in the request context, not in process.env, which is why the jobs
 * routes use getRuntimeEnv(key, cfEnv). This helper is the same order with the same fallback.
 */
function runtimeVariable(name: string, envOverrides?: Record<string, any>): { value?: string; source: string } {
  const fromEnv = typeof process !== "undefined" && process?.env ? process.env[name] : undefined;
  if (typeof fromEnv === "string" && fromEnv.trim()) return { value: fromEnv.trim(), source: `process.env.${name}` };
  if (envOverrides && typeof envOverrides[name] === "string" && envOverrides[name].trim()) {
    return { value: envOverrides[name].trim(), source: `request context ${name}` };
  }
  try {
    // The same request-context symbol getRuntimeEnv reads. Importing @cloudflare/next-on-pages here instead pulls in
    // "server-only", which no unit test can resolve, and every suite that imports this module fails to load.
    const ctx = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    const bound = ctx?.env?.[name];
    if (typeof bound === "string" && bound.trim()) return { value: bound.trim(), source: `request context ${name}` };
  } catch {
    // No request context (tests, build, node runtime): nothing to fall back to.
  }
  return { source: "" };
}

/**
 * Shared server-side helper: The SINGLE source of truth for Pro entitlement.
 * Reads ONLY from the server-managed Supabase `subscriptions` table.
 * Strictly ignores user_metadata, localStorage, or any client-editable fields.
 *
 * Owner report 9 Dec: a genuine Pro account got isPro:false from /api/jobs/recommended. The key
 * lookup below used process.env only, which on this edge runtime can be empty even when the
 * deployment has the key, so this returned the free default for every signed-in user. The lookup
 * now falls back to the request context; what counts as Pro is untouched.
 */
export async function getServerEntitlement(userId: string, existingClient?: any): Promise<ProAccessStatus> {
  return (await getServerEntitlementOrNull(userId, existingClient)) ?? {
    isPro: false,
    status: "none",
    planName: "Free Tier",
    inGracePeriod: false,
  };
}

/**
 * The same read, but a read that FAILS answers null instead of a Free verdict.
 *
 * A failed read is not evidence about the reader. The feed needs that distinction (decided 16 Dec): a signed-in
 * reader whose plan cannot be read must get a retryable answer, never the masked set - the masked branch invents an
 * employer name and a score for every row, which is fabricated content presented as their feed. Callers that only
 * need a boolean keep getServerEntitlement's fail-closed default; a caller that is deciding what to SHOW uses this one
 * and treats null as "unknown", not as Free.
 */
export async function getServerEntitlementOrNull(userId: string, existingClient?: any): Promise<ProAccessStatus | null> {
  const freeDefault: ProAccessStatus = {
    isPro: false,
    status: "none",
    planName: "Free Tier",
    inGracePeriod: false,
  };

  if (!userId || typeof userId !== "string") {
    return freeDefault;
  }

  try {
    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      runtimeVariable("NEXT_PUBLIC_SUPABASE_URL").value ||
      runtimeVariable("SUPABASE_URL").value ||
      "https://szakevhxhwpeskidvtfs.supabase.co";
    const serviceRoleRoleKey = runtimeVariable("SUPABASE_SERVICE_ROLE_KEY");
    const serviceRoleLegacyKey = runtimeVariable("SUPABASE_SERVICE_KEY");
    const serviceRoleKey = serviceRoleRoleKey.value || serviceRoleLegacyKey.value;

    if (!supabaseUrl || !serviceRoleKey) {
      if (!emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "getServerEntitlement")) log.warn("[getServerEntitlement] Missing Supabase service credentials on server", {
        checked: [
          "process.env.SUPABASE_SERVICE_ROLE_KEY",
          "process.env.SUPABASE_SERVICE_KEY",
          "request context SUPABASE_SERVICE_ROLE_KEY",
          "request context SUPABASE_SERVICE_KEY",
        ],
        foundUrl: Boolean(supabaseUrl),
        urlSource: process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL ? "process.env" : "request context or default",
      });
      return null;
    }

    // A caller that already holds a service-role client passes it in: constructing another one per request pays a
    // second connection setup on the response path for a read that caller could do itself.
    const supabaseAdmin = existingClient ?? createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: sub, error } = await supabaseAdmin
      .from("subscriptions")
      .select("status, plan_id, current_period_end, grace_period_end")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    // No row is a real answer (Free). An error is not: it is a read that failed.
    if (error) return null;
    if (!sub) return freeDefault;

    const now = new Date();
    const periodEnd = sub.current_period_end ? new Date(sub.current_period_end) : null;
    const graceEnd = sub.grace_period_end ? new Date(sub.grace_period_end) : null;

    // 1. In Grace Period check (7 days past expiration)
    if (sub.status === "in_grace_period" && graceEnd) {
      const diffMs = graceEnd.getTime() - now.getTime();
      const daysLeft = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

      if (diffMs > 0) {
        return {
          isPro: true,
          status: "in_grace_period",
          planName: resolvePlanName(sub.plan_id),
          inGracePeriod: true,
          graceDaysLeft: daysLeft,
          expirationDate: graceEnd.toISOString(),
        };
      }
    }

    // 2. Active or Trialing subscription check
    if (sub.status === "active" || sub.status === "trialing") {
      if (!periodEnd || periodEnd > now) {
        return {
          isPro: true,
          status: sub.status,
          planName: resolvePlanName(sub.plan_id),
          inGracePeriod: false,
          expirationDate: periodEnd ? periodEnd.toISOString() : undefined,
        };
      }
    }
  } catch (err) {
    log.error("[getServerEntitlement] Unexpected error checking entitlement:", { error: err });
    return null;
  }

  return freeDefault;
}
