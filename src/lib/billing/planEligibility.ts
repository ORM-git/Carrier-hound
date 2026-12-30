// Which plans a signed-in user may buy right now. One rule, shared by the pricing page (via
// GET /api/billing/plan-eligibility) and enforced server side on the order and subscription routes:
//   weekly owned    -> monthly and quarterly are upgrades; weekly is not purchasable
//   monthly owned   -> only quarterly
//   quarterly owned -> nothing
// "Owned" = the latest subscription row reads as live through src/lib/billing/subscriptionState.ts, the same reading the
// app gate uses: an active plan whose period end is in the future, or a manual grant with no period at all (a comp does
// not expire). A provider subscription with no readable period is a data fault: nothing is sold and the row is reported.
// Add-on credit packs are not plans and are not affected. Fail closed: if ownership cannot be read, nothing is sold.

import { mapPlanIdToCode, type PlanCode } from "@/lib/billing/quota";
import { ownedPlanFromRow } from "@/lib/billing/subscriptionState";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "billing/planEligibility" } });

export const PLAN_RANK: Record<PlanCode, number> = { weekly: 1, monthly: 2, quarterly: 3 };
export const PLAN_CODES: PlanCode[] = ["weekly", "monthly", "quarterly"];

export type PlanRefusalCode = "PLAN_ALREADY_OWNED" | "PLAN_DOWNGRADE";

export interface OwnedPlan {
  code: PlanCode;
  /** null = a grant with no expiry (a manual comp), which owns its plan until someone takes it away. */
  expiresAt: string | null;
}

/**
 * `ok: false` means the lookup could not answer, and nothing is sold. `broken` says why when the reason is a row that
 * exists but cannot be read: the route reports that to monitoring, without an identifier, so a data fault is visible
 * without anyone grepping a log.
 */
export type OwnedPlanLookup =
  | { ok: true; plan: OwnedPlan | null }
  | { ok: false; broken?: boolean; reason?: string };

export async function getOwnedPlan(supabaseAdmin: any, userId: string, now: Date = new Date()): Promise<OwnedPlanLookup> {
  try {
    const { data, error } = await supabaseAdmin
      .from("subscriptions")
      // provider/customer_id/subscription_id are read because the shared reading classifies the row on them: a grant
      // with no period owns its plan, a provider subscription with no period is a fault.
      .select("plan_id, status, current_period_end, provider, customer_id, subscription_id")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false };
    if (!data) return { ok: true, plan: null };
    const reading = ownedPlanFromRow(data, now);
    if (reading.broken) {
      // Not a live plan, and not "owns nothing" either. Fail closed - nothing is sold - and say why, so the row is found
      // as a data fault instead of being read as a free account that can be sold the plan it already paid for.
      log.warn("Subscription row cannot be read", { userId, reason: reading.reason });
      return { ok: false, broken: true, reason: reading.reason };
    }
    if (!reading.owned) return { ok: true, plan: null };
    return { ok: true, plan: { code: mapPlanIdToCode(data.plan_id), expiresAt: reading.expiresAt } };
  } catch {
    return { ok: false };
  }
}

/** null = allowed. */
export function planRefusal(owned: OwnedPlan | null, requested: PlanCode): PlanRefusalCode | null {
  if (!owned) return null;
  if (PLAN_RANK[requested] === PLAN_RANK[owned.code]) return "PLAN_ALREADY_OWNED";
  if (PLAN_RANK[requested] < PLAN_RANK[owned.code]) return "PLAN_DOWNGRADE";
  return null;
}

export function eligibilityMap(owned: OwnedPlan | null): Record<PlanCode, { purchasable: boolean; reason: PlanRefusalCode | null; upgrade: boolean }> {
  const out = {} as Record<PlanCode, { purchasable: boolean; reason: PlanRefusalCode | null; upgrade: boolean }>;
  for (const c of PLAN_CODES) {
    const reason = planRefusal(owned, c);
    out[c] = { purchasable: reason === null, reason, upgrade: owned !== null && reason === null };
  }
  return out;
}
