/**
 * The record a refused Razorpay delivery leaves behind (23 Dec 2026).
 *
 * Razorpay's webhook went silent on 13 Dec and our own tables could not say whether deliveries had stopped arriving
 * or were arriving and being refused: every rejection in the route returned a 4xx and wrote nothing, so a rotated
 * secret would have looked exactly like silence. The provider's dashboard is the only other witness, and it is the
 * founder's account. One row per code per minute is enough to answer it from our side next time, and it cannot be
 * used to flood the table: the event id is the bucket, so a thousand junk POSTs in a minute refresh one row.
 *
 * Lives here rather than in the route because a Next.js route module may only export route fields and config; a
 * helper exported from it fails the build with "not a valid Route export field" (#3307).
 */
import { recordFailedEvent } from "@/lib/events/failedEvents";

export const WEBHOOK_REJECTION_SOURCE = "razorpay_webhook_rejected";

export function webhookRejectionRecord(
  code: string,
  headers: Headers,
  bytes: number,
  now: number = Date.now(),
): { source: string; eventId: string; payload: Record<string, unknown> } {
  const minute = Math.floor(now / 60_000);
  return {
    source: WEBHOOK_REJECTION_SOURCE,
    eventId: `${code}:${minute}`,
    payload: {
      code,
      hasSignature: Boolean(headers.get("x-razorpay-signature") || headers.get("X-Razorpay-Signature")),
      providerEventId: headers.get("x-razorpay-event-id") || headers.get("X-Razorpay-Event-Id") || null,
      bytes,
    },
  };
}

/** Record a rejected delivery, never letting the recording change the answer the provider receives. */
export async function recordWebhookRejection(
  code: string,
  headers: Headers,
  bytes: number,
  supabaseAdmin?: any,
): Promise<void> {
  try {
    const rec = webhookRejectionRecord(code, headers, bytes);
    await recordFailedEvent({
      source: rec.source,
      eventId: rec.eventId,
      payload: rec.payload,
      error: `${code}: the delivery was refused before it was read`,
      supabaseClient: supabaseAdmin ?? undefined,
    });
  } catch (_) {
    // The provider still gets the 4xx; a failed record must not turn into a 5xx.
  }
}
