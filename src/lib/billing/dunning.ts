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
  /**
   * The grace deadline the row is ALREADY inside, read by the caller (failedRenewalNotice.ts). When set, the notice
   * is owed and the deadline is not: writing now+7 days again would hand out up to a second week of access for one
   * failed charge. The deadline travels through untouched and only the dunning row is written.
   */
  noticeOnlyGraceEnd?: string;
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
  const noticeOnlyGraceEnd =
    typeof payload.noticeOnlyGraceEnd === "string" && Number.isFinite(Date.parse(payload.noticeOnlyGraceEnd))
      ? payload.noticeOnlyGraceEnd
      : null;
  const gracePeriodEndIso = noticeOnlyGraceEnd ?? gracePeriodEnd.toISOString();

  try {
    // 1. Put subscription into grace period. select("id") so a zero-row update is a fact we can read, not a silence.
    // Notice-only: the row is already inside a live grace period, so nothing is written to it. The deadline the
    // reader is told about is the one that already exists, not a fresh one.
    let updatedRows: Array<{ id?: string }> | null = null;
    let graceError: { message?: string } | null = null;
    if (!noticeOnlyGraceEnd) {
      const res = await supabase
        .from("subscriptions")
        .update({
          status: "in_grace_period",
          grace_period_end: gracePeriodEndIso,
          updated_at: now.toISOString(),
        })
        .eq("user_id", payload.userId)
        .select("id");
      updatedRows = (res.data as Array<{ id?: string }> | null) ?? null;
      graceError = (res.error as { message?: string } | null) ?? null;
    }

    const graceGranted = noticeOnlyGraceEnd
      ? true
      : !graceError && Array.isArray(updatedRows) && updatedRows.length > 0;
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
          ...(noticeOnlyGraceEnd ? { notice_only: true, grace_already_active_until: noticeOnlyGraceEnd } : {}),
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
        grace_days_granted: noticeOnlyGraceEnd ? 0 : 7,
        queued_at: now.toISOString(),
        ...(noticeOnlyGraceEnd ? { notice_only: true, grace_already_active_until: noticeOnlyGraceEnd } : {}),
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

    log.info(
      noticeOnlyGraceEnd
        ? `[Dunning] User ${payload.userId} was already in grace until ${gracePeriodEndIso}; the notice is queued and the deadline did not move.`
        : `[Dunning] User ${payload.userId} placed in 7-day grace period until ${gracePeriodEndIso}. Dunning email queued.`
    );
  } catch (err) {
    log.warn("Failed to process renewal failure dunning:", { error: err });
  }
}
