/**
 * The plan the signed-in user currently owns, for the /pricing plan-lock UI
 * (owner decision 4 Dec): own weekly -> Weekly disabled, Monthly/Quarterly "Upgrade";
 * own monthly -> Weekly+Monthly disabled, Quarterly "Upgrade"; own quarterly -> all disabled.
 *
 * Source of truth: GET /api/billing/plan-eligibility (Bearer). The response also carries
 * per-plan {purchasable, reason, upgrade} flags; currentPlan drives the same lock states
 * here (purchasable false -> disabled, upgrade true -> "Upgrade"). A lookup failure
 * (503 PLAN_CHECK_UNAVAILABLE, network) degrades to "no owned plan": the order and
 * subscription routes enforce the lock server side (409 PLAN_ALREADY_OWNED / PLAN_DOWNGRADE).
 */
export type OwnedPlan = "weekly" | "monthly" | "quarterly" | null;

export const OWNED_PLAN_RANK: Record<Exclude<OwnedPlan, null>, number> = {
  weekly: 1,
  monthly: 2,
  quarterly: 3,
};

interface PlanEligibilityResponse {
  currentPlan?: { code?: string; expiresAt?: string } | null;
  plans?: Record<string, { purchasable: boolean; reason: string | null; upgrade: boolean }>;
}

export async function getOwnedPlan(accessToken: string | null): Promise<OwnedPlan> {
  if (!accessToken) return null;
  try {
    const res = await fetch("/api/billing/plan-eligibility", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as PlanEligibilityResponse;
    const code = body?.currentPlan?.code;
    return code === "weekly" || code === "monthly" || code === "quarterly" ? code : null;
  } catch {
    return null;
  }
}
