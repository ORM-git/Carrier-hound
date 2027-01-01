import { invalidateFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { createClient } from "@supabase/supabase-js";

import { createLogger } from "@/lib/observability/logger";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

const log = createLogger({ context: { module: "billing/dunning" } });

export interface DunningEventPayload {
  userId: string;
  provider: "razorpay" | "stripe";
  subscriptionId?: string;
  failureReason?: string;
  userEmail?: string;
}

/**
 * Handles subscription renewal failure:
 * 1. Grants a 7-day grace period so the candidate doesn't lose immediate access
 * 2. Updates subscription status to 'in_grace_period'
 * 3. Logs dunning event and queues renewal alert notification email
 *
 * Row 243: this function used to fall back to the anon key, and it still awaited both writes without reading the
 * error they return - so a write that updated no rows, or was refused, still ended in "placed in 7-day grace period,
 * dunning email queued". A dunning failure is the worst shape a failure can take: it reports success. Now the key
 * comes from SUPABASE_SERVICE_ROLE_KEY only (the only credential the RLS write policy admits), the update selects
 * the rows it changed so a zero-row update is visible, and every error is read. Success is logged only when both
 * writes actually landed; anything else is logged as the failure it is, with the reason.
 */
export async function processFailedRenewalDunning(payload: DunningEventPayload) {
  const url = readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") || "https://szakevhxhwpeskidvtfs.supabase.co";
  const key = readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY");
  if (!key) return;

  const supabase = createClient(url, key);
  const now = new Date();
  const gracePeriodEnd = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000); // +7 days
  const gracePeriodEndIso = gracePeriodEnd.toISOString();

  try {
    // 1. Put subscription into grace period. select("id") so a zero-row update is a fact we can read, not a silence.
    const { data: updatedRows, error: graceError } = await supabase
      .from("subscriptions")
      .update({
        status: "in_grace_period",
        grace_period_end: gracePeriodEndIso,
        updated_at: now.toISOString(),
      })
      .eq("user_id", payload.userId)
      .select("id");

    const graceGranted = !graceError && Array.isArray(updatedRows) && updatedRows.length > 0;
    // Entering grace changes entitlement (isPro stays true with a deadline), so the cached copy must go (23 Dec).
    if (graceGranted) void invalidateFeedPrepool(payload.userId).catch(() => false);

    if (!graceGranted) {
      const reason = graceError?.message || "no subscription row matched this user, so no grace period was granted";
      // Still record the attempt, but never as a granted grace period and never as a queued email.
      const { error: auditError } = await supabase.from("dunning_logs").insert({
        user_id: payload.userId,
        provider: payload.provider,
        subscription_id: payload.subscriptionId || null,
        event_type: "payment_failed",
        failure_reason: payload.failureReason || "Payment transaction declined by issuing bank",
        grace_period_expires_at: gracePeriodEndIso,
        dunning_email_queued: false,
        metadata: {
          recipient_email: payload.userEmail,
          grace_days_granted: 0,
          queued_at: now.toISOString(),
          grace_grant_failed: true,
          grace_grant_failure_reason: reason,
        },
      });
      log.error("[Dunning] Grace period was NOT granted; nothing was queued for the reader.", {
        userId: payload.userId,
        reason,
        auditWriteFailed: auditError?.message || null,
      });
      return;
    }

    // 2. Queue dunning email & audit log
    const { error: queueError } = await supabase.from("dunning_logs").insert({
      user_id: payload.userId,
      provider: payload.provider,
      subscription_id: payload.subscriptionId || null,
      event_type: "payment_failed",
      failure_reason: payload.failureReason || "Payment transaction declined by issuing bank",
      grace_period_expires_at: gracePeriodEndIso,
      dunning_email_queued: true,
      metadata: {
        recipient_email: payload.userEmail,
        grace_days_granted: 7,
        queued_at: now.toISOString(),
      },
    });

    if (queueError) {
      // The grace period landed; the email did not. Say exactly that - the reader has access for 7 days and nobody
      // has been told, which is a different problem from a failed dunning run.
      log.error("[Dunning] Grace period granted, but the dunning email was NOT queued.", {
        userId: payload.userId,
        reason: queueError.message,
        gracePeriodEnd: gracePeriodEndIso,
      });
      return;
    }

    log.info(`[Dunning] User ${payload.userId} placed in 7-day grace period until ${gracePeriodEndIso}. Dunning email queued.`);
  } catch (err) {
    log.warn("Failed to process renewal failure dunning:", { error: err });
  }
}
