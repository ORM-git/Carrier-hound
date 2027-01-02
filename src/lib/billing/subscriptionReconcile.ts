/**
 * Subscriptions against the provider's own state (row 339, 2 Jan 2027).
 *
 * A webhook that never lands leaves the row at whatever the database last guessed, and nothing compares the two, so the
 * guess stays wrong forever: a cancelled plan keeps its access, a renewal that did land at Razorpay never reaches the
 * period end we hold. `providerCheck.ts` does this for payments and only reports; `reconcile.ts` compares our own rows
 * with each other. This is the missing third comparison, and it splits what it finds in two:
 *
 *   corrections    the provider's record is the truth and writing it down is a record fix - status, period end, grace
 *                  end, the cancel flag. No money moves and no plan changes: these four columns are the allow-list,
 *                  and `applySubscriptionCorrections` refuses to write anything else even if a caller passes it.
 *   disagreements  a human has to decide: a plan id that differs (a plan change is what the reader bought, not a
 *                  record fix), a subscription we bill for that the provider has never heard of, a provider read that
 *                  failed, or a provider row that claims an active mandate whose period already ended.
 *
 * Nothing here charges, refunds, cancels at the provider, or changes plan_id, amount, mode or user_id. A disagreement
 * that needs a money action is recorded and left alone.
 *
 * Pure: no DB, no network, no clock of its own - the caller passes `nowMs` and the rows it read.
 */

/** The columns a correction may write. Anything else a caller builds is refused by the executor. */
export const CORRECTABLE_COLUMNS = ["status", "current_period_end", "grace_period_end", "cancel_at_period_end"] as const;
export type CorrectableColumn = (typeof CORRECTABLE_COLUMNS)[number];

/** Our `subscriptions` row, as much of it as the comparison needs. */
export interface DbSubscriptionRow {
  id: string;
  user_id: string | null;
  plan_id: string;
  status: string;
  current_period_end?: string | null;
  grace_period_end?: string | null;
  cancel_at_period_end?: boolean | null;
  provider?: string | null;
  customer_id?: string | null;
  subscription_id?: string | null;
  updated_at?: string | null;
}

/** What the provider says about one subscription. `current_end` and `grace_end` are epoch seconds, as Razorpay sends them. */
export interface ProviderSubscriptionState {
  id: string;
  status: string;
  plan_id?: string | null;
  current_end?: number | null;
  grace_end?: number | null;
  cancel_at_period_end?: boolean | null;
}

/** One provider read: the state, or why there is none. A failed read is never a missing subscription. */
export type ProviderRead =
  | { kind: "state"; subscription: ProviderSubscriptionState }
  | { kind: "missing" }
  | { kind: "error"; reason: string };

export interface SubscriptionCorrection {
  subscriptionId: string;
  userId: string | null;
  fields: Partial<Record<CorrectableColumn, string | boolean | null>>;
  because: string;
}

export type DisagreementKind =
  | "no_provider_subscription_id"
  | "provider_subscription_missing"
  | "provider_read_failed"
  | "plan_differs"
  | "provider_period_in_past";

export interface SubscriptionDisagreement {
  kind: DisagreementKind;
  subscriptionId: string | null;
  userId: string | null;
  detail: string;
}

export interface ReconcilePlan {
  corrections: SubscriptionCorrection[];
  disagreements: SubscriptionDisagreement[];
}

/** The provider's vocabulary mapped onto the one our rows use. Unknown stays unknown, and nothing is guessed. */
const PROVIDER_STATUS_TO_OURS: Record<string, string> = {
  active: "active",
  authenticated: "pending",
  pending: "pending",
  created: "pending",
  halted: "past_due",
  paused: "past_due",
  cancelled: "cancelled",
  completed: "cancelled",
  expired: "cancelled",
};

const MANUAL_PROVIDER = "manual";

const isManualGrant = (row: DbSubscriptionRow): boolean => {
  const provider = (row.provider || "").trim().toLowerCase();
  if (provider === MANUAL_PROVIDER) return true;
  return !provider && !row.customer_id && !row.subscription_id;
};

const epochToIso = (seconds: number | null | undefined): string | null =>
  typeof seconds === "number" && Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString() : null;

/** Two timestamps name the same instant, allowing for the seconds-versus-milliseconds and rounding noise of a round trip. */
const sameInstant = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return false;
  return Math.abs(ta - tb) < 60_000;
};

/**
 * Whether this row is one the job should ask the provider about: a plan that is open now, or one that changed recently.
 * A cancelled row nobody has touched for a month is history; asking about every row every night is a provider bill and
 * a rate limit for no answer.
 */
export function shouldReconcile(row: DbSubscriptionRow, nowMs: number, opts: { recentMs: number }): boolean {
  if (isManualGrant(row)) return false;
  const status = (row.status || "").trim().toLowerCase();
  const open = ["active", "trialing", "in_grace_period", "past_due", "pending", "authenticated"].includes(status);
  if (open) return true;
  const changed = row.updated_at ? Date.parse(row.updated_at) : NaN;
  return Number.isFinite(changed) && nowMs - changed <= opts.recentMs;
}

/**
 * Compare one row with what the provider says, and decide between a correction and a disagreement.
 *
 * The rule that keeps this out of the money path: only the four allow-listed columns are ever corrected, and a plan id
 * that differs is never one of them. A plan change is a purchase, not a typo.
 */
export function compareSubscription(
  row: DbSubscriptionRow,
  read: ProviderRead,
  nowMs: number
): { correction: SubscriptionCorrection | null; disagreement: SubscriptionDisagreement | null } {
  const base = { subscriptionId: row.id, userId: row.user_id };
  if (read.kind === "error") {
    return {
      correction: null,
      disagreement: { ...base, kind: "provider_read_failed", detail: `the provider read failed: ${read.reason}` },
    };
  }
  if (read.kind === "missing") {
    return {
      correction: null,
      disagreement: {
        ...base,
        kind: "provider_subscription_missing",
        detail: `subscription ${row.subscription_id ?? "(no id)"} is ${row.status} here and unknown at the provider`,
      },
    };
  }

  const provider = read.subscription;
  if (provider.plan_id && row.plan_id && provider.plan_id !== row.plan_id) {
    return {
      correction: null,
      disagreement: {
        ...base,
        kind: "plan_differs",
        detail: `we hold plan ${row.plan_id}, the provider holds ${provider.plan_id}`,
      },
    };
  }

  const ours = (row.status || "").trim().toLowerCase();
  const theirs = PROVIDER_STATUS_TO_OURS[(provider.status || "").trim().toLowerCase()];

  // A provider row that calls the mandate live while its own period ended in the past is not a correction. Writing its
  // period end down would expire a plan the provider still says is running; writing its status down would leave an
  // active plan with a period in the past. Either way it is a guess about which half the provider means, so a person
  // reads it. This is checked before any field is built, so no half-written correction can slip past it.
  const liveTheirs = theirs === "active" || theirs === "past_due";
  if (liveTheirs && provider.current_end != null && provider.current_end * 1000 < nowMs) {
    return {
      correction: null,
      disagreement: {
        ...base,
        kind: "provider_period_in_past",
        detail: `provider says ${provider.status} with a period that ended at ${epochToIso(provider.current_end)}`,
      },
    };
  }
  const fields: SubscriptionCorrection["fields"] = {};
  const reasons: string[] = [];

  if (theirs && theirs !== ours) {
    fields.status = theirs;
    reasons.push(`status ${ours || "(none)"} -> ${theirs} (provider ${provider.status})`);
  }
  const providerEnd = epochToIso(provider.current_end ?? null);
  if (providerEnd && !sameInstant(providerEnd, row.current_period_end ?? null)) {
    fields.current_period_end = providerEnd;
    reasons.push(`period end ${row.current_period_end ?? "(none)"} -> ${providerEnd}`);
  }
  const providerGrace = epochToIso(provider.grace_end ?? null);
  if (providerGrace && !sameInstant(providerGrace, row.grace_period_end ?? null)) {
    fields.grace_period_end = providerGrace;
    reasons.push(`grace end ${row.grace_period_end ?? "(none)"} -> ${providerGrace}`);
  }
  if (typeof provider.cancel_at_period_end === "boolean" && provider.cancel_at_period_end !== Boolean(row.cancel_at_period_end)) {
    fields.cancel_at_period_end = provider.cancel_at_period_end;
    reasons.push(`cancel at period end ${Boolean(row.cancel_at_period_end)} -> ${provider.cancel_at_period_end}`);
  }

  if (reasons.length === 0) return { correction: null, disagreement: null };
  return { correction: { ...base, fields, because: reasons.join("; ") }, disagreement: null };
}

/** Compare every row the caller decided to ask about. Rows without a provider id are a disagreement, not a read. */
export function planSubscriptionReconciliation(input: {
  rows: DbSubscriptionRow[];
  reads: Record<string, ProviderRead>;
  nowMs: number;
}): ReconcilePlan {
  const corrections: SubscriptionCorrection[] = [];
  const disagreements: SubscriptionDisagreement[] = [];
  for (const row of input.rows) {
    if (isManualGrant(row)) continue;
    const subscriptionId = row.subscription_id;
    if (!subscriptionId) {
      disagreements.push({
        kind: "no_provider_subscription_id",
        subscriptionId: row.id,
        userId: row.user_id,
        detail: `row is ${row.status} for plan ${row.plan_id} and names no provider subscription to ask about`,
      });
      continue;
    }
    const read = input.reads[subscriptionId] ?? { kind: "missing" as const };
    const { correction, disagreement } = compareSubscription(row, read, input.nowMs);
    if (correction) corrections.push(correction);
    if (disagreement) disagreements.push(disagreement);
  }
  return { corrections, disagreements };
}

/**
 * The batch shape the daily job uses: the provider's whole subscription list against our rows, one comparison each.
 *
 * A row whose provider id is absent from the list is `missing` - the list was read whole, so absent means absent - and a
 * row with no provider id at all is a disagreement before any read is needed. Hand grants are skipped by the planner.
 */
export function planFromProviderList(input: {
  rows: DbSubscriptionRow[];
  providerSubscriptions: ProviderSubscriptionState[];
  nowMs: number;
}): ReconcilePlan {
  const reads: Record<string, ProviderRead> = {};
  for (const subscription of input.providerSubscriptions) {
    reads[subscription.id] = { kind: "state", subscription };
  }
  return planSubscriptionReconciliation({ rows: input.rows, reads, nowMs: input.nowMs });
}

/**
 * Write the corrections down. Only the allow-listed columns reach the update, whatever a caller put in `fields`: this is
 * the one place a reconciliation result touches the database, and it must not be able to change a plan or an amount.
 */
export async function applySubscriptionCorrections(
  supabase: any,
  corrections: SubscriptionCorrection[]
): Promise<{ applied: string[]; refused: Array<{ subscriptionId: string; columns: string[] }> }> {
  const applied: string[] = [];
  const refused: Array<{ subscriptionId: string; columns: string[] }> = [];
  for (const correction of corrections) {
    const allowed: Record<string, any> = {};
    const rejected: string[] = [];
    for (const [column, value] of Object.entries(correction.fields)) {
      if ((CORRECTABLE_COLUMNS as readonly string[]).includes(column)) allowed[column] = value;
      else rejected.push(column);
    }
    if (rejected.length > 0) refused.push({ subscriptionId: correction.subscriptionId, columns: rejected });
    if (Object.keys(allowed).length === 0) continue;
    const { error } = await supabase.from("subscriptions").update(allowed).eq("id", correction.subscriptionId);
    if (error) throw new Error(`subscription ${correction.subscriptionId}: ${error.message ?? error}`);
    applied.push(correction.subscriptionId);
  }
  return { applied, refused };
}
