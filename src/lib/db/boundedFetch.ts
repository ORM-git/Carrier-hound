/**
 * A fetch that cannot outlive its own budget, for the Supabase clients a route creates itself.
 *
 * The bug this closes (feed path, 10-11 Dec): getSupabaseAdminClient and getRateLimitClient create clients with
 * no global fetch override, so the platform fetch had no timeout. A connection that stalls mid-request left the
 * await pending forever - Postgres's statement_timeout cannot help, because it fires server-side and the error
 * (57014) still has to travel back over the same stalled socket. Bounding the client's fetch is what turns that
 * into a settled error the route can degrade on.
 *
 * An existing caller signal is preserved: when AbortSignal.any is available the two are combined, so a route's
 * own abort still aborts immediately and the timeout still applies on top.
 */

export const DEFAULT_SUPABASE_FETCH_TIMEOUT_MS = 20000;
export const MIN_SUPABASE_FETCH_TIMEOUT_MS = 1000;

/** An unset, empty or unparsable override keeps the default: a bad env value must not remove the bound. */
export function supabaseFetchTimeoutMs(raw?: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
  return Math.max(MIN_SUPABASE_FETCH_TIMEOUT_MS, parsed);
}

export interface BoundedFetchOptions {
  timeoutMs?: number;
  /** Injected in tests; defaults to the platform fetch. */
  fetchImpl?: typeof fetch;
}

export function boundedFetch(
  input: any,
  init?: any,
  opts: BoundedFetchOptions = {},
): Promise<Response> {
  const fetchImpl = opts.fetchImpl ?? ((i: any, n?: any) => fetch(i, n));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
  const anySignal = typeof AbortSignal !== "undefined" ? (AbortSignal as any) : undefined;
  const timeoutSignal =
    anySignal && typeof anySignal.timeout === "function" ? anySignal.timeout(timeoutMs) : undefined;
  const callerSignal = init?.signal;
  let signal: any = callerSignal ?? timeoutSignal;
  if (callerSignal && timeoutSignal && typeof anySignal.any === "function") {
    signal = anySignal.any([callerSignal, timeoutSignal]);
  }
  return fetchImpl(input, { ...init, ...(signal ? { signal } : {}) });
}
