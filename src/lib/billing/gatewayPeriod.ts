/**
 * The paid period exactly as the gateway reports it.
 *
 * Why this exists (24 Dec): Razorpay bills monthly and 3-calendar-month subscriptions on calendar dates, while
 * `plans.duration_days` is a fixed 7/30/90. A 31-day month therefore expires access a day before the next charge -
 * the reader pays for a month and loses the last day of it. The fulfilment RPC still grants the plan's day count
 * (that is the entitlement rule); the webhook additionally stores the gateway's own period end so access can never
 * end before the period the gateway says was paid for.
 *
 * Razorpay puts `current_start` / `current_end` on the subscription entity as unix **seconds**. A milliseconds
 * value, a string, or anything implausible is treated as absent rather than trusted, because a wrong unit here
 * would move an access window by decades.
 */

export interface GatewayPeriod {
  /** ISO timestamp, or null when the gateway did not report a usable value. */
  start: string | null;
  /** ISO timestamp, or null when the gateway did not report a usable value. */
  end: string | null;
}

const EARLIEST_PLAUSIBLE_MS = Date.UTC(2020, 0, 1);
const TEN_YEARS_MS = 10 * 365 * 24 * 60 * 60 * 1000;

function toIsoSeconds(value: unknown): string | null {
  const numeric = typeof value === "string" ? Number(value) : value;
  if (typeof numeric !== "number" || !Number.isFinite(numeric) || numeric <= 0) return null;
  const ms = numeric * 1000;
  if (ms < EARLIEST_PLAUSIBLE_MS || ms > Date.now() + TEN_YEARS_MS) return null;
  return new Date(ms).toISOString();
}

export function readGatewayPeriod(entity: unknown): GatewayPeriod {
  const subscriptionEntity = (entity ?? {}) as { current_start?: unknown; current_end?: unknown };
  return {
    start: toIsoSeconds(subscriptionEntity.current_start),
    end: toIsoSeconds(subscriptionEntity.current_end),
  };
}
