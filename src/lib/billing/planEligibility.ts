// Which plans a signed-in user may buy right now. One rule, shared by the pricing page (via
// GET /api/billing/plan-eligibility) and enforced server side on the order and subscription routes:
//   weekly owned    -> monthly and quarterly are upgrades; weekly is not purchasable
//   monthly owned   -> only quarterly
//   quarterly owned -> nothing
// "Owned" = the latest subscription is active or trialing and its period end is in the future.
// Add-on credit packs are not plans and are not affected. Fail closed: if ownership cannot be read, nothing is sold.

import { mapPlanIdToCode, type PlanCode } from "@/lib/billing/quota";

export const PLAN_RANK: Record<PlanCode, number> = { weekly: 1, monthly: 2, quarterly: 3 };
export const PLAN_CODES: PlanCode[] = ["weekly", "monthly", "quarterly"];

export type PlanRefusalCode = "PLAN_ALREADY_OWNED" | "PLAN_DOWNGRADE";

export interface OwnedPlan {
  code: PlanCode;
  expiresAt: string;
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
      .select("plan_id, status, current_period_end")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return { ok: false };
    if (!data) return { ok: true, plan: null };
    const end = data.current_period_end ? new Date(data.current_period_end) : null;
    const live = (data.status === "active" || data.status === "trialing") && end && !Number.isNaN(end.getTime()) && end.getTime() > now.getTime();
    if (!live) return { ok: true, plan: null };
    return { ok: true, plan: { code: mapPlanIdToCode(data.plan_id), expiresAt: end!.toISOString() } };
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
