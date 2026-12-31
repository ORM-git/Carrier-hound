/**
 * The plan the signed-in user currently owns, for the /pricing plan-lock UI
 * (owner decision 4 Dec): own weekly -> Weekly disabled, Monthly/Quarterly "Upgrade";
 * own monthly -> Weekly+Monthly disabled, Quarterly "Upgrade"; own quarterly -> all disabled.
 *
 * Source of truth: GET /api/billing/plan-eligibility (Bearer). The response also carries
 * per-plan {purchasable, reason, upgrade} flags; currentPlan drives the same lock states
 * here (purchasable false -> disabled, upgrade true -> "Upgrade").
 *
 * A lookup that fails is reported as a failed read, never as "no owned plan": a paying reader
 * whose eligibility check 503s must not be shown "Buy" on the plan they already own. The order
 * and subscription routes still enforce the lock server side (409 PLAN_ALREADY_OWNED /
 * PLAN_DOWNGRADE), so the page's job is to say it could not check, not to guess.
 */
export type OwnedPlanCode = "weekly" | "monthly" | "quarterly";
export type OwnedPlan = OwnedPlanCode | null;

export type OwnedPlanState =
  /** `paidBefore`: this account has a paid order, so /pricing asks for no spin and no code. */
  | { status: "none"; plan: null; expiresAt: null; paidBefore?: true }
  | { status: "owned"; plan: OwnedPlanCode; expiresAt: string | null }
  /** `failure` says why the read failed: "network", or "http_<status>". Optional so every existing caller and cell
   * that only reads `status` is unchanged (main, 28 Dec 2026: the failed read was reader-facing and uncounted). */
  | { status: "error"; plan: null; expiresAt: null; failure?: string };

export const OWNED_PLAN_RANK: Record<OwnedPlanCode, number> = {
  weekly: 1,
  monthly: 2,
  quarterly: 3,
};

interface PlanEligibilityResponse {
  currentPlan?: { code?: string; expiresAt?: string } | null;
  paidBefore?: boolean;
  plans?: Record<string, { purchasable: boolean; reason: string | null; upgrade: boolean }>;
}

const NOTHING_OWNED: OwnedPlanState = { status: "none", plan: null, expiresAt: null };
const lookupFailed = (failure: string): OwnedPlanState => ({ status: "error", plan: null, expiresAt: null, failure });

export async function getOwnedPlan(accessToken: string | null): Promise<OwnedPlanState> {
  // Nobody to ask about: no session is "nothing owned", not a failed read.
  if (!accessToken) return NOTHING_OWNED;
  try {
    const res = await fetch("/api/billing/plan-eligibility", {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
    });
    if (!res.ok) return lookupFailed(`http_${res.status}`);
    const body = (await res.json()) as PlanEligibilityResponse;
    const code = body?.currentPlan?.code;
    const expiresAt = body?.currentPlan?.expiresAt ?? null;
    if (code === "weekly" || code === "monthly" || code === "quarterly") {
      return { status: "owned", plan: code, expiresAt };
    }
    return body?.paidBefore === true ? { status: "none", plan: null, expiresAt: null, paidBefore: true } : NOTHING_OWNED;
  } catch {
    return lookupFailed("network");
  }
}
