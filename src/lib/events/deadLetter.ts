/**
 * The dead-letter insert, as a leaf module (2 Jan 2027).
 *
 * Why it is its own file: `recordFailedEvent` is the only thing `@/lib/analytics/posthogServer` needs from
 * `./failedEvents`, and `./failedEvents` is the module that reaches `../early-access/gmail` -> `ai/serviceHandler` ->
 * `ai/security` -> `resume/parser` -> mammoth. posthogServer is reachable from middleware through paidOnboardingGate, so
 * the Edge Runtime build compiled all of that and failed on `mammoth`'s dynamic code evaluation. Cutting the import at
 * posthogServer did not work: it was already a dynamic `await import`, and webpack compiles a dynamic import's target for
 * the same runtime, so the edge bundle was unchanged and so was the import trace. Reachability is the thing that decides
 * it, so the insert lives here, with no dependency on the replay path, and `./failedEvents` imports it from here and
 * re-exports it. Nothing in the moved code changed.
 *
 * Everything in this file must stay Node-and-Edge-safe: no gmail, no ai, no resume parsing.
 */
import { getSupabaseAdmin } from "../admin/auth";

import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "events/deadLetter" } });

export type FailedEventStatus = "pending" | "replayed" | "dead";
export const RECORD_ONLY_SOURCES: readonly string[] = [
  "razorpay_verify",
  "razorpay_payment_incident",
  // A delivery the webhook refused before reading it (#3307). It is evidence, not work to replay: the provider
  // resends on its own schedule, so broad replay must not spend slots on it or dead-letter a refusal.
  "razorpay_webhook_rejected",
  // A claim that could not be released after a failed delivery (#1863). Record-only for the same reason: the
  // provider resends, and the row is the only trace that a retry will be answered as a duplicate.
  "razorpay_webhook_release_failed",
  // A Payment Page payment that was held (30 Dec). A person grants or refunds it.
  "razorpay_payment_page",
];
export interface RecordFailedEventInput {
  source: string;
  eventId: string;
  payload?: any;
  error: unknown;
  attempts?: number;
  status?: FailedEventStatus;
  nextRetryAt?: Date | string;
  supabaseClient?: any;
  cfEnv?: Record<string, any>;
}
export interface RecordFailedEventResult {
  ok: boolean;
  id?: string;
  status: FailedEventStatus;
  attempts?: number;
  idempotent: boolean;
  error?: string;
}
const SENSITIVE_KEY_REGEX =
  /(password|secret|token|api_?key|auth|bearer|signature|cvv|cvc|card_?number|card_?cvv|pan|ssn|aadhaar|bank_?account|private_?key|cookie|session|email|contact|phone|vpa|name)/i;
const HEX_SHA256_REGEX = /^[a-fA-F0-9]{64}$/;
const EMAIL_REGEX = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
function safeLogWarn(message: string, error?: any): void {
  // Never log in test mode to avoid polluting test output or tripping leak-detection assertions
  if (typeof process !== "undefined" && process.env.NODE_ENV === "test") {
    return;
  }
  const sanitized = message.replace(
    /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
    "[REDACTED_EMAIL]"
  );
  if (error) {
    log.warn(`[Dead-Letter] ${sanitized}`, { error: error });
  } else {
    log.warn(`[Dead-Letter] ${sanitized}`);
  }
}
export function computeEmailHash(email: string): string {
  const norm = String(email || "").trim().toLowerCase();
  let h1 = 0x811c9dc5;
  let h2 = 0x84222325;
  for (let i = 0; i < norm.length; i++) {
    const code = norm.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= code;
    h2 = Math.imul(h2, 0x01000193);
  }
  const hex1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const hex2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `${hex1}${hex2}`;
}
export function scrubSensitiveData(data: any): any {
  if (data === null || data === undefined) {
    return data;
  }

  if (typeof data === "string") {
    if (data.startsWith("Bearer ") || data.startsWith("bearer ")) {
      return "[REDACTED_TOKEN]";
    }
    if (data.startsWith("whsec_") || data.startsWith("rzp_test_") || data.startsWith("rzp_live_")) {
      return "[REDACTED_SECRET]";
    }
    if (HEX_SHA256_REGEX.test(data.trim())) {
      return "[REDACTED_SIGNATURE]";
    }
    if (EMAIL_REGEX.test(data.trim())) {
      return "[REDACTED_EMAIL]";
    }
    return data;
  }

  if (Array.isArray(data)) {
    return data.map((item) => scrubSensitiveData(item));
  }

  if (typeof data === "object") {
    const scrubbed: Record<string, any> = {};
    for (const [key, value] of Object.entries(data)) {
      if (
        SENSITIVE_KEY_REGEX.test(key) &&
        !key.toLowerCase().endsWith("_hash") &&
        !key.toLowerCase().endsWith("hash")
      ) {
        scrubbed[key] = "[REDACTED]";
      } else {
        scrubbed[key] = scrubSensitiveData(value);
      }
    }
    return scrubbed;
  }

  return data;
}
export function resolveSupabase(inputClient?: any): any {
  if (inputClient) return inputClient;
  if (
    typeof process !== "undefined" &&
    process.env.NODE_ENV === "test" &&
    (globalThis as any).__mockSupabaseClient !== undefined
  ) {
    return (globalThis as any).__mockSupabaseClient;
  }
  try {
    return getSupabaseAdmin();
  } catch (_err) {
    // No client is not an error here: recordFailedEvent answers "unconfigured" and the caller carries on.
    return null;
  }
}
export async function recordFailedEvent(
  input: RecordFailedEventInput
): Promise<RecordFailedEventResult> {
  const { source, eventId, payload, error, attempts, status, nextRetryAt } = input;
  const client = resolveSupabase(input.supabaseClient);

  const errorStr =
    error instanceof Error
      ? error.message
      : typeof error === "string"
      ? error
      : JSON.stringify(error || "Unknown error");

  const normalizedPayload = { ...(payload || {}) };
  if (source === "gmail_notification") {
    const rawEmail =
      normalizedPayload.subscriber_handle ||
      normalizedPayload.recipient ||
      normalizedPayload.email ||
      normalizedPayload.recipient_email;

    if (
      rawEmail &&
      typeof rawEmail === "string" &&
      rawEmail.includes("@") &&
      !rawEmail.startsWith("[")
    ) {
      const emailHash = computeEmailHash(rawEmail);
      normalizedPayload.subscriber_handle = emailHash;
      normalizedPayload.subscriber_id = emailHash;
      normalizedPayload.target_hash = emailHash;
    }
  }

  const scrubbedPayload = scrubSensitiveData(normalizedPayload);
  const now = new Date();
  const nowIso = now.toISOString();

  // Initial retry at now + 2 minutes unless explicitly given
  const nextRetryIso = nextRetryAt
    ? typeof nextRetryAt === "string"
      ? nextRetryAt
      : nextRetryAt.toISOString()
    : new Date(now.getTime() + 2 * 60 * 1000).toISOString();

  if (!client) {
    safeLogWarn(
      `Supabase client unavailable; cannot record failed event (${source}, ${eventId}): ${errorStr}`
    );
    return {
      ok: false,
      status: "pending",
      idempotent: false,
      error: "Supabase client unconfigured or unavailable",
    };
  }

  try {
    // Check if event already exists
    const { data: existing, error: selectErr } = await client
      .from("failed_events")
      .select("id, status, attempts, first_failed_at")
      .eq("source", source)
      .eq("event_id", eventId)
      .maybeSingle();

    if (selectErr && selectErr.code !== "PGRST116") {
      safeLogWarn(`Error querying failed_events for (${source}, ${eventId}):`, selectErr);
    }

    if (existing) {
      // If already replayed, keep as replayed (preserve idempotency)
      if (existing.status === "replayed") {
        return {
          ok: true,
          id: existing.id,
          status: "replayed",
          attempts: existing.attempts,
          idempotent: true,
        };
      }

      // razorpay_verify rows are record-only incidents: a repeated verify failure of the SAME
      // payment refreshes payload/error/last_attempt_at in place. attempts, status and
      // next_retry_at are NEVER touched here, so user retries can never dead-letter the record
      // (paired with the replay-dispatch skip below, a razorpay_verify row can never become dead).
      // Every other source keeps exactly the behavior below.
      if (RECORD_ONLY_SOURCES.includes(source)) {
        const { error: refreshErr } = await client
          .from("failed_events")
          .update({
            payload: scrubbedPayload,
            error: errorStr,
            last_attempt_at: nowIso,
          })
          .eq("id", existing.id);

        if (refreshErr) {
          safeLogWarn(`Failed to refresh existing failed_event (${source}, ${eventId}):`, refreshErr);
          return {
            ok: false,
            id: existing.id,
            status: existing.status,
            attempts: existing.attempts,
            idempotent: true,
            error: refreshErr.message,
          };
        }

        return {
          ok: true,
          id: existing.id,
          status: existing.status,
          attempts: existing.attempts,
          idempotent: true,
        };
      }

      const newAttempts = Math.max((existing.attempts || 0) + 1, attempts ?? 1);
      const newStatus: FailedEventStatus = newAttempts >= 5 ? "dead" : status ?? "pending";

      const { error: updateErr } = await client
        .from("failed_events")
        .update({
          payload: scrubbedPayload,
          error: errorStr,
          attempts: newAttempts,
          status: newStatus,
          last_attempt_at: nowIso,
          next_retry_at: nextRetryIso,
        })
        .eq("id", existing.id);

      if (updateErr) {
        safeLogWarn(`Failed to update existing failed_event (${source}, ${eventId}):`, updateErr);
        return {
          ok: false,
          id: existing.id,
          status: newStatus,
          attempts: newAttempts,
          idempotent: true,
          error: updateErr.message,
        };
      }

      return {
        ok: true,
        id: existing.id,
        status: newStatus,
        attempts: newAttempts,
        idempotent: true,
      };
    }

    // Insert new pending event
    const initialAttempts = attempts ?? 1;
    const initialStatus: FailedEventStatus = initialAttempts >= 5 ? "dead" : status ?? "pending";

    const insertBuilder = client.from("failed_events").insert({
      source,
      event_id: eventId,
      payload: scrubbedPayload,
      error: errorStr,
      attempts: initialAttempts,
      status: initialStatus,
      first_failed_at: nowIso,
      last_attempt_at: nowIso,
      next_retry_at: nextRetryIso,
    });

    let insertedId: string | undefined;
    let insertErr: any = null;
    if (typeof insertBuilder?.select === "function") {
      const { data: inserted, error } = await insertBuilder.select("id").maybeSingle();
      insertedId = inserted?.id;
      insertErr = error;
    } else {
      const res = await insertBuilder;
      insertErr = res?.error;
      insertedId = res?.data?.[0]?.id || res?.data?.id;
    }

    if (insertErr) {
      safeLogWarn(`Failed to insert new failed_event (${source}, ${eventId}):`, insertErr);
      return {
        ok: false,
        status: initialStatus,
        attempts: initialAttempts,
        idempotent: false,
        error: insertErr.message,
      };
    }

    return {
      ok: true,
      id: insertedId,
      status: initialStatus,
      attempts: initialAttempts,
      idempotent: false,
    };
  } catch (err: any) {
    safeLogWarn(`Exception recording failed event (${source}, ${eventId}):`, err);
    return {
      ok: false,
      status: "pending",
      idempotent: false,
      error: err?.message || "Unknown exception recording failed event",
    };
  }
}
