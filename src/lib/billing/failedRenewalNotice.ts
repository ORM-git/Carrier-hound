/**
 * The notice a declined renewal owes the reader (card #4444).
 *
 * Grace already starts elsewhere: `subscription.pending` is forwarded to handle_subscription_lifecycle_event, which
 * sets status = 'in_grace_period' and grace_period_end = now() + 7 days. What nothing did was TELL the reader.
 * Razorpay's payment.failed was record-only, so a candidate whose renewal charge was declined kept seven days of
 * access and was never told to update their card. The dunning email implementation (dunning.ts) and its outbox
 * dispatcher (dunningDispatcher.ts) were both complete and both unreachable: no runtime source called either.
 *
 * This module is the one call site. It is scoped by the caller: the webhook runs it only for payment.failed, never
 * for refund.* or payment.dispute.*, and only when the failed attempt names a subscription. It cannot extend access
 * twice in one cycle - when the row is already inside a live grace period the deadline travels through untouched
 * and only the notice is queued - and it queues at most one notice per subscription per cycle, because Razorpay
 * redelivers and retries a declined charge.
 *
 * It never changes an order, a grant, a credit or provider state. The one write it can cause is the grace period
 * dunning.ts already owns, and only when the subscription was not already in one.
 */
import { processFailedRenewalDunning } from "./dunning";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "billing/failedRenewalNotice" } });

/** Razorpay retries a declined charge; every retry is another payment.failed for the same cycle. */
const NOTICE_WINDOW_MS = 24 * 60 * 60 * 1000;

export type FailedRenewalNoticeReason =
  | "queued"
  | "queued_without_grace_extension"
  | "no_subscription_row"
  | "already_notified"
  | "no_service_role_key"
  | "missing_subscription_id";

export interface FailedRenewalNoticeResult {
  /** True when the notice was handed to dunning.ts. The write outcome is logged there, not claimed here. */
  requested: boolean;
  reason: FailedRenewalNoticeReason;
  userId?: string;
  /** The deadline the reader was told about, when the row was already inside a grace period. */
  gracePeriodEnd?: string;
}

const SUBSCRIPTION_COLUMNS = "id, user_id, status, grace_period_end";

/**
 * A mandate is stored as subscriptions.subscription_id, and older rows carry it in metadata only. Read the column
 * first (indexed) and fall back to the metadata key the renewal RPC itself matches on.
 */
async function findSubscription(supabase: any, subscriptionId: string): Promise<any | null> {
  const byColumn = await supabase
    .from("subscriptions")
    .select(SUBSCRIPTION_COLUMNS)
    .eq("subscription_id", subscriptionId)
    .maybeSingle();
  if (!byColumn?.error && byColumn?.data) return byColumn.data;

  const byMetadata = await supabase
    .from("subscriptions")
    .select(SUBSCRIPTION_COLUMNS)
    .eq("metadata->>razorpay_subscription_id", subscriptionId)
    .maybeSingle();
  if (!byMetadata?.error && byMetadata?.data) return byMetadata.data;
  return null;
}

/** The dispatcher sends only to metadata.recipient_email, so the address is resolved here, once. */
async function resolveUserEmail(supabase: any, userId: string): Promise<string | null> {
  try {
    const res = await supabase?.auth?.admin?.getUserById?.(userId);
    const email = res?.data?.user?.email;
    return typeof email === "string" && email.includes("@") ? email : null;
  } catch {
    return null;
  }
}

export async function queueFailedRenewalNotice(input: {
  supabase: any;
  subscriptionId: string;
  providerPaymentId?: string | null;
  failureReason?: string | null;
  now?: Date;
}): Promise<FailedRenewalNoticeResult> {
  const subscriptionId = (input.subscriptionId || "").trim();
  if (!subscriptionId) return { requested: false, reason: "missing_subscription_id" };

  if (!readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY")) {
    log.error("[FailedRenewalNotice] No service-role key, so no notice was queued for a declined renewal.", {
      subscriptionId,
    });
    return { requested: false, reason: "no_service_role_key" };
  }

  const now = input.now ?? new Date();
  const row = await findSubscription(input.supabase, subscriptionId);
  if (!row?.user_id) {
    // Not a defect: an order checkout failure and a mandate we never bound both land here, and neither owes a
    // renewal notice.
    log.info("[FailedRenewalNotice] No subscription row matched the declined attempt; nothing to notify.", {
      subscriptionId,
    });
    return { requested: false, reason: "no_subscription_row" };
  }

  const since = new Date(now.getTime() - NOTICE_WINDOW_MS).toISOString();
  const { data: recent, error: recentErr } = await input.supabase
    .from("dunning_logs")
    .select("id")
    .eq("subscription_id", subscriptionId)
    .eq("event_type", "payment_failed")
    .gte("created_at", since)
    .limit(1)
    .maybeSingle();
  if (recentErr) {
    // Reading the outbox failed. Queue the notice anyway: a duplicate notice is a smaller wrong than a reader who
    // is never told, and dunning.ts records every attempt it makes.
    log.warn("[FailedRenewalNotice] Could not read recent notices; queueing anyway.", {
      subscriptionId,
      reason: recentErr.message || String(recentErr),
    });
  } else if (recent) {
    return { requested: false, reason: "already_notified", userId: row.user_id };
  }

  const graceEnd = typeof row.grace_period_end === "string" ? row.grace_period_end : null;
  const graceEndMs = graceEnd ? Date.parse(graceEnd) : NaN;
  const alreadyInGrace = row.status === "in_grace_period" && Number.isFinite(graceEndMs) && graceEndMs > now.getTime();

  const userEmail = await resolveUserEmail(input.supabase, row.user_id);
  if (!userEmail) {
    // The notice row is still written (dunning.ts records the attempt); the dispatcher will report it as
    // skippedNoRecipient rather than send into a hole.
    log.warn("[FailedRenewalNotice] No recipient address for this subscription; the notice will not be sendable.", {
      subscriptionId,
      userId: row.user_id,
    });
  }

  await processFailedRenewalDunning({
    userId: row.user_id,
    provider: "razorpay",
    subscriptionId,
    failureReason:
      input.failureReason ||
      (input.providerPaymentId ? `payment ${input.providerPaymentId} failed` : "Payment transaction declined by issuing bank"),
    userEmail: userEmail ?? undefined,
    noticeOnlyGraceEnd: alreadyInGrace ? graceEnd! : undefined,
  });

  return {
    requested: true,
    reason: alreadyInGrace ? "queued_without_grace_extension" : "queued",
    userId: row.user_id,
    gracePeriodEnd: alreadyInGrace ? graceEnd! : undefined,
  };
}
