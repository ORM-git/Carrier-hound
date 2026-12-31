/**
 * Abandoned-order sweep: decide, per order, whether an unconfirmed `payment_orders` row may be retired to
 * `expired`, using the payment provider's own answer and nothing else.
 *
 * Why this exists (measured on production, 21 Dec 2026): 11 rows sat at status `created`, the oldest 34 days
 * old, every one with `updated_at` equal to `created_at` or null. No cron, function or worker touched
 * `payment_orders`, so a reader who opened a checkout and closed it was told forever that a payment was being
 * checked. The one row checked against the live Razorpay API had amount_paid 0, attempts 0 and no payment
 * objects: nothing was ever attempted.
 *
 * The decision is pure. The provider facts arrive as a plain object so every cell in
 * `scripts/test-order-sweep.ts` runs offline and deterministic, and the script that calls Razorpay cannot
 * change the rules by accident.
 *
 * Rules that must not drift:
 * - Only the provider's answer can prove an order dead. Our own row never can, because nothing in our row
 *   records an attempt.
 * - An order with any attempt stays alone. A failed card attempt may still be retried by the reader, and
 *   `fulfil_payment_order` refuses anything outside ('created','paid'), so expiring a row that is then paid
 *   would take money and grant nothing.
 * - Anything unproven is a skip. A missing field is a skip, not a zero.
 */

export type SweepDecision = "EXPIRE" | "SKIP";

export type SweepReason =
  | "OK_ZERO_ATTEMPTS"
  | "ATTEMPT_EXISTS"
  | "PROVIDER_PAID"
  | "STATUS_UNKNOWN"
  | "ORDER_NOT_FOUND"
  | "PROVIDER_ERROR"
  | "AMOUNT_MISMATCH"
  | "CURRENCY_MISMATCH"
  | "ID_MISMATCH"
  | "OK_MANDATE_ENDED_UNPAID"
  | "MANDATE_STILL_PAYABLE"
  | "MANDATE_AUTHORISED"
  | "CHANGED_UNDER_US"
  | "DEFERRED_CAP";

/** A row read from `payment_orders`. Only what the decision needs; never carries a user id into output. */
export interface SweepCandidate {
  id: string;
  providerOrderId: string;
  amountPaise: number;
  currency: string;
  createdAt: string;
  mode: string;
}

/**
 * What the provider said. `ok` false means the order fetch failed; `notFound` separates "the provider says
 * this id does not exist" (what a mode mismatch looks like) from a transport or 5xx failure.
 * `paymentsCount` null means the payments call failed, which is not the same as zero payments. For a mandate it is
 * the subscription's own `paid_count`.
 */
export interface ProviderOrderFacts {
  ok: boolean;
  notFound?: boolean;
  id?: string;
  status?: string;
  amount?: number;
  amountPaid?: number;
  attempts?: number;
  currency?: string;
  paymentsCount?: number | null;
  error?: string;
}

export interface SweepVerdict {
  decision: SweepDecision;
  reason: SweepReason;
}

const EXPIRE: SweepVerdict = { decision: "EXPIRE", reason: "OK_ZERO_ATTEMPTS" };
const skip = (reason: SweepReason): SweepVerdict => ({ decision: "SKIP", reason });

/**
 * An auto-renew checkout stores the Razorpay subscription id (`sub_`) as the row's provider order id. The provider
 * knows it as a subscription and not as an order, so it is asked at another address and judged by other facts.
 */
export function isMandateId(providerOrderId: string): boolean {
  return providerOrderId.startsWith("sub_");
}

/** The states in which Razorpay can still take a first payment on a mandate nobody has authorised. */
const MANDATE_PAYABLE = new Set(["created", "pending"]);
const MANDATE_ENDED = new Set(["expired", "cancelled"]);

/**
 * A mandate is dead only when the provider says it has ended AND says that it was never charged. Our mandates carry an
 * `expire_by`, so an abandoned one reaches `expired` by itself; one that is still `created` can still be paid from an
 * open tab, and retiring its row would hide a checkout that can take money.
 */
function decideMandate(candidate: SweepCandidate, facts: ProviderOrderFacts): SweepVerdict {
  if (typeof facts.id !== "string" || facts.id !== candidate.providerOrderId) return skip("ID_MISMATCH");
  if (typeof facts.paymentsCount !== "number") return skip("PROVIDER_ERROR");
  if (facts.paymentsCount > 0) return skip("PROVIDER_PAID");
  const status = facts.status ?? "";
  if (MANDATE_ENDED.has(status)) return { decision: "EXPIRE", reason: "OK_MANDATE_ENDED_UNPAID" };
  if (MANDATE_PAYABLE.has(status)) return skip("MANDATE_STILL_PAYABLE");
  if (status === "authenticated" || status === "active") return skip("MANDATE_AUTHORISED");
  return skip("STATUS_UNKNOWN");
}

/**
 * Is this row a candidate at all? The script's query already filters, so this is the second line: a wrong or
 * widened query cannot reach the provider or the write without passing here too.
 */
export function isSweepCandidate(
  row: Pick<SweepCandidate, "createdAt" | "amountPaise" | "providerOrderId" | "mode">,
  opts: { nowMs: number; windowHours: number; mode: string }
): boolean {
  if (!row.providerOrderId) return false;
  if (!(row.amountPaise > 0)) return false;
  if (row.mode !== opts.mode) return false;
  const created = Date.parse(row.createdAt);
  if (!isFinite(created)) return false;
  return opts.nowMs - created >= opts.windowHours * 3600000;
}

/**
 * The guard. Every line must hold; the first failure is the reason and the row stays where it is.
 * Order matters: a paid order is reported as paid even when other fields look wrong.
 */
export function decideSweep(candidate: SweepCandidate, facts: ProviderOrderFacts): SweepVerdict {
  if (!facts || typeof facts !== "object") return skip("PROVIDER_ERROR");
  if (!facts.ok) return facts.notFound ? skip("ORDER_NOT_FOUND") : skip("PROVIDER_ERROR");
  if (isMandateId(candidate.providerOrderId)) return decideMandate(candidate, facts);

  if (typeof facts.id !== "string" || facts.id !== candidate.providerOrderId) return skip("ID_MISMATCH");

  const amountPaid = facts.amountPaid;
  if (facts.status === "paid" || (typeof amountPaid === "number" && amountPaid > 0)) return skip("PROVIDER_PAID");

  // 'created' is the only status that can mean "nothing attempted". 'attempted' is the provider's own word for an
  // attempt (it can sit at attempts 0 with a failed payment, which is why the payments list is checked too);
  // anything else is a status we do not know, so it cannot be proven dead.
  if (facts.status === "attempted") return skip("ATTEMPT_EXISTS");
  if (facts.status !== "created") return skip("STATUS_UNKNOWN");

  if (typeof facts.attempts !== "number") return skip("PROVIDER_ERROR");
  if (facts.attempts !== 0) return skip("ATTEMPT_EXISTS");

  if (typeof facts.amount !== "number" || facts.amount !== candidate.amountPaise) return skip("AMOUNT_MISMATCH");
  if (typeof facts.currency !== "string" || facts.currency !== candidate.currency) return skip("CURRENCY_MISMATCH");

  // The payments list is the second, independent witness: an authorised or failed payment shows here even if
  // the counters above were somehow stale. A failed call is not an empty list.
  if (facts.paymentsCount === null || typeof facts.paymentsCount !== "number") return skip("PROVIDER_ERROR");
  if (facts.paymentsCount !== 0) return skip("ATTEMPT_EXISTS");

  return EXPIRE;
}

/** Split the verdicts into what this run may write and what it defers, never writing more than `cap`. */
export function planWrites(
  verdicts: Array<{ candidate: SweepCandidate; verdict: SweepVerdict }>,
  cap: number
): { write: SweepCandidate[]; deferred: SweepCandidate[]; skipped: Array<{ candidate: SweepCandidate; verdict: SweepVerdict }> } {
  const write: SweepCandidate[] = [];
  const deferred: SweepCandidate[] = [];
  const skipped: Array<{ candidate: SweepCandidate; verdict: SweepVerdict }> = [];
  for (const item of verdicts) {
    if (item.verdict.decision !== "EXPIRE") {
      skipped.push(item);
      continue;
    }
    if (write.length >= cap) {
      deferred.push(item.candidate);
      continue;
    }
    write.push(item.candidate);
  }
  return { write, deferred, skipped };
}

/** One dry-run line. Order id and provider order id only: no user id, no email, no notes (the log is public). */
export function formatSweepLine(
  candidate: SweepCandidate,
  facts: ProviderOrderFacts,
  verdict: SweepVerdict,
  nowMs: number
): string {
  const ageHours = (nowMs - Date.parse(candidate.createdAt)) / 3600000;
  const cell = (v: unknown) => (v === undefined || v === null ? "-" : String(v));
  return [
    candidate.id,
    candidate.providerOrderId,
    ageHours.toFixed(1),
    String(candidate.amountPaise),
    cell(facts.status),
    cell(facts.amountPaid),
    cell(facts.attempts),
    cell(facts.paymentsCount),
    verdict.decision,
    verdict.reason,
  ].join("\t");
}

export const SWEEP_LINE_HEADER =
  ["order_id", "provider_order_id", "age_h", "amount", "prov_status", "paid", "att", "pays", "decision", "reason"].join("\t");
