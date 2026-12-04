/**
 * Route audit (#1098, P3): rate limits for the Netlify twins of /api/ticker, /api/stats and /api/account/delete,
 * behind NETLIFY_TWIN_RATE_LIMIT_ENABLED (server, strict "true", default OFF; OFF returns null before any I/O).
 *
 * Same as the Next versions: same limits (imported constants), same keys (ticker:ip:<ip>, stats:ip:<ip>,
 * account_delete:user:<id>), shared check_rate_limit RPC with the same in-memory fallback on store failure (the
 * Next versions do not fail closed), and the same 429 body and headers. The function's own CORS headers stay on the
 * 429 so a browser can read it, as on every other response of that function (their Vary: Origin is merged, not lost).
 */
// Lives in src/lib (not netlify/functions) so the route catalogs do not treat it as a routable function.
import { isFlagEnabled } from "../flags/flags";
import { checkRateLimit, getNetlifyClientIp } from "../ai/serviceHandler";
import { ACCOUNT_DELETE_RATE_LIMIT, STATS_RATE_LIMIT, TICKER_RATE_LIMIT } from "../api/sharedRateLimit";
import { checkSharedRateLimit } from "../../../netlify/functions/_sharedRateLimit";

export const NETLIFY_TWIN_RATE_LIMIT_FLAG = "NETLIFY_TWIN_RATE_LIMIT_ENABLED";
export type Twin = "ticker" | "stats" | "account_delete";

type Store = Map<string, { count: number; resetAt: number }>;
const stores: Record<Twin, Store> = { ticker: new Map(), stats: new Map(), account_delete: new Map() };
export function _resetTwinRateLimitStores() {
  for (const s of Object.values(stores)) s.clear();
}

const PUBLIC_429 = (retryAfter: number) => ({ error: "Rate limit exceeded. Please try again shortly.", retryAfter });
export const TWINS: Record<Twin, {
  limit: { maxRequests: number; windowSeconds: number };
  key: (id: string) => string;
  body: (retryAfter: number) => Record<string, unknown>;
  headers: (retryAfter: number) => Record<string, string>;
}> = {
  // src/app/api/ticker/route.ts
  ticker: { limit: TICKER_RATE_LIMIT, key: (ip) => `ticker:ip:${ip}`, body: PUBLIC_429,
    headers: (r) => ({ "Retry-After": String(r), "Cache-Control": "no-store" }) },
  // src/app/api/stats/route.ts
  stats: { limit: STATS_RATE_LIMIT, key: (ip) => `stats:ip:${ip}`, body: PUBLIC_429,
    headers: (r) => ({ "Retry-After": String(r), "Cache-Control": "no-store", Vary: "Authorization" }) },
  // src/lib/account/deleteHandler.ts
  account_delete: { limit: ACCOUNT_DELETE_RATE_LIMIT, key: (id) => `account_delete:user:${id}`,
    body: (r) => ({ success: false, error: "Too many deletion requests. Please try again later.", retryAfter: r }),
    headers: (r) => ({ "Retry-After": String(r) }) },
};

export interface NetlifyResponse { statusCode: number; headers: Record<string, string>; body: string }

/** Null when OFF or allowed; otherwise the 429 response to return. */
export async function twinRateLimit(twin: Twin, id: string, baseHeaders: Record<string, string>): Promise<NetlifyResponse | null> {
  if (!isFlagEnabled(NETLIFY_TWIN_RATE_LIMIT_FLAG)) return null;
  const t = TWINS[twin];
  const key = t.key(id);
  const res = await checkSharedRateLimit(key, t.limit.maxRequests, t.limit.windowSeconds, () =>
    checkRateLimit(key, stores[twin], t.limit.maxRequests, t.limit.windowSeconds * 1000));
  if (res.allowed) return null;
  const extra = t.headers(res.retryAfter);
  const headers = { ...baseHeaders, ...extra };
  // The function's CORS headers carry Vary: Origin; keep it next to the Next version's Vary: Authorization.
  if (baseHeaders.Vary && extra.Vary) headers.Vary = `${baseHeaders.Vary}, ${extra.Vary}`;
  return { statusCode: 429, headers, body: JSON.stringify(t.body(res.retryAfter)) };
}

/** Per-IP twins. Like the Next versions (`if (req)`), no event means no limit. */
export function twinRateLimitByIp(twin: "ticker" | "stats", event: any, baseHeaders: Record<string, string>) {
  return event ? twinRateLimit(twin, getNetlifyClientIp(event), baseHeaders) : Promise.resolve(null);
}
