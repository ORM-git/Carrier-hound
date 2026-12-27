/**
 * Row 81: conditional fetches and adaptive cadence. OFFLINE CONTRACT, unwired.
 *
 * Conditional GET is sent ONLY for providers declared to support validators (ETag and/or
 * Last-Modified); the default for any undeclared provider is a plain GET. A 304 counts as
 * a fetch response only when validators were actually sent - a bare 304 we did not ask for
 * is an error, not "unchanged". A true 304 means the board is byte-identical to the last
 * fetch, so for row 80 expiry it counts as a COMPLETE fetch that saw exactly the previous
 * fetch's job keys (the caller passes them; this module never invents content).
 *
 * Adaptive cadence follows trustworthy fetch statistics ONLY: only complete fetches move
 * the interval; failures and incomplete fetches freeze it (never back off on weak evidence,
 * never speed up past the floor).
 */
export const CONDITIONAL_FETCH_VERSION = "conditional-fetch-v1";

export interface ProviderValidators {
  etag: boolean;
  lastModified: boolean;
}
/** What a provider is DECLARED to support. Absent entry = no conditional GET, ever. */
export type ProviderValidatorRegistry = Readonly<Record<string, ProviderValidators>>;

export interface ValidatorState {
  etag: string | null;
  lastModified: string | null;
}

export function conditionalHeaders(
  registry: ProviderValidatorRegistry,
  provider: string,
  last: ValidatorState,
): Record<string, string> {
  const cap = registry[provider];
  if (!cap) return {};
  const h: Record<string, string> = {};
  if (cap.etag && last.etag) h["If-None-Match"] = last.etag;
  if (cap.lastModified && last.lastModified) h["If-Modified-Since"] = last.lastModified;
  return h;
}

export type FetchInterpretation = "full" | "not_modified" | "error";
export function interpretStatus(status: number, sentValidators: boolean): FetchInterpretation {
  if (status === 304) return sentValidators ? "not_modified" : "error";
  if (status >= 200 && status < 300) return "full";
  return "error";
}

export interface CadencePolicy {
  minMinutes: number;
  maxMinutes: number;
  /** Multiply the interval by this after each consecutive unchanged (304) complete fetch. */
  backoffFactor: number;
}

function clampBand(minutes: number, policy: CadencePolicy): number {
  return Math.min(policy.maxMinutes, Math.max(policy.minMinutes, minutes));
}

function validateCadencePolicy(policy: CadencePolicy): void {
  const { minMinutes, maxMinutes, backoffFactor } = policy;
  if (!Number.isFinite(minMinutes) || minMinutes <= 0) {
    throw new RangeError(`invalid cadence policy: minMinutes must be a finite number > 0, got ${minMinutes}`);
  }
  if (!Number.isFinite(maxMinutes) || maxMinutes < minMinutes) {
    throw new RangeError(`invalid cadence policy: maxMinutes must be finite and >= minMinutes (${minMinutes}), got ${maxMinutes}`);
  }
  if (!Number.isFinite(backoffFactor) || backoffFactor < 1) {
    throw new RangeError(`invalid cadence policy: backoffFactor must be finite and >= 1, got ${backoffFactor}`);
  }
}

export function nextIntervalMinutes(
  currentMinutes: number,
  outcome: "changed" | "unchanged" | "fetch_failed_or_incomplete",
  policy: CadencePolicy,
): number {
  validateCadencePolicy(policy);
  if (currentMinutes <= 0 || !Number.isFinite(currentMinutes)) return policy.minMinutes;
  switch (outcome) {
    case "changed":
      return policy.minMinutes; // new content: back to the floor
    case "fetch_failed_or_incomplete":
      return clampBand(currentMinutes, policy); // weak evidence: freeze, still inside the band
    case "unchanged":
      return clampBand(Math.round(currentMinutes * policy.backoffFactor), policy);
  }
}
