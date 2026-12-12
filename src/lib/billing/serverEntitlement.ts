import { createClient } from "@supabase/supabase-js";
import { ProAccessStatus } from "./types";
import { decideEntitlement } from "./entitlementRules";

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
 * Shared server-side helper: The SINGLE source of truth for Pro entitlement.
 * Reads ONLY from the server-managed Supabase `subscriptions` table.
 * Strictly ignores user_metadata, localStorage, or any client-editable fields.
 */
export async function getServerEntitlement(userId: string, existingClient?: any): Promise<ProAccessStatus> {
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
      "https://szakevhxhwpeskidvtfs.supabase.co";
    const serviceRoleKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

    if (!supabaseUrl || !serviceRoleKey) {
      log.warn("[getServerEntitlement] Missing Supabase service credentials on server");
      return freeDefault;
    }

    // A caller that already holds a service-role client passes it in: constructing another one per request pays a
    // second connection setup on the response path for a read that caller could do itself.
    const supabaseAdmin = existingClient ?? createClient(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false },
    });

    const { data: sub, error } = await supabaseAdmin
      .from("subscriptions")
      .select("status, plan_id, provider, current_period_end, grace_period_end")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    if (error) {
      // A failed read is not an answer: leave the caller in the unknown state rather than Free.
      log.warn("[getServerEntitlement] Subscription read failed", { userId });
      return { isPro: false, status: "unknown", inGracePeriod: false, isLoading: false, isDefinitive: false };
    }

    // The service role sees every row, so an absent row is the final answer here.
    const decision = decideEntitlement(sub, new Date(), "free");

    if (decision.reason === "malformed") {
      log.warn("[getServerEntitlement] Malformed subscription row: active with no period end on a provider that always sets one", {
        userId,
        planId: sub?.plan_id ?? null,
        provider: sub?.provider ?? null,
      });
    }

    return {
      isPro: decision.isPro,
      status: decision.status,
      planName: decision.isPro ? resolvePlanName(sub?.plan_id) : "Free Tier",
      inGracePeriod: decision.reason === "grace",
      graceDaysLeft: decision.graceDaysLeft,
      expirationDate: decision.expirationDate,
      isLoading: false,
      isDefinitive: decision.isDefinitive,
    };
  } catch (err) {
    log.error("[getServerEntitlement] Unexpected error checking entitlement:", { error: err });
  }

  return freeDefault;
}
