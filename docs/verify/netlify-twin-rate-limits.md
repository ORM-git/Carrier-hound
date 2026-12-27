# Netlify twin rate limits (#1098 P3): ticker, stats, account-delete

Flag: `NETLIFY_TWIN_RATE_LIMIT_ENABLED` (server, strict `"true"`, default OFF). Code: `src/lib/security/netlifyTwinRateLimit.ts` plus one call in each of `ticker.ts`, `stats.ts` and `account-delete.ts`.

| Netlify function | Next version copied | Key | Limit | Over the limit |
|---|---|---|---|---|
| `ticker` | `src/app/api/ticker/route.ts` | `ticker:ip:<ip>` | `TICKER_RATE_LIMIT` (60 / 60 s) | 429 `{error:"Rate limit exceeded. Please try again shortly.", retryAfter}`; `Retry-After`, `Cache-Control: no-store` |
| `stats` | `src/app/api/stats/route.ts` | `stats:ip:<ip>` | `STATS_RATE_LIMIT` (60 / 60 s) | same body; plus `Vary: Authorization`, merged with the function's CORS `Vary: Origin` |
| `account-delete` | `src/lib/account/deleteHandler.ts` | `account_delete:user:<user id>` (after auth, before the ban check) | `ACCOUNT_DELETE_RATE_LIMIT` (5 / 3600 s) | 429 `{success:false, error:"Too many deletion requests. Please try again later.", retryAfter}`; `Retry-After` |

The limits are the same objects the Next versions import. Each function keeps its own CORS headers on the 429.

- **Store:** the shared `check_rate_limit` RPC through the existing `netlify/functions/_sharedRateLimit.ts`.
- **On a store failure:** an in-memory fallback, exactly as the Next versions do. None of the three Next versions fails closed, so neither do these.
- **IP:** read with `getNetlifyClientIp` (x-forwarded-for, then the Netlify client IP).

## Checks

| Claim | Status |
|---|---|
| OFF (unset, `false`, `TRUE`, `1`): each response is deep-equal to the same handler with the limiter mocked out, and the limiter is never called | VERIFIED LOCALLY, `src/lib/__tests__/netlifyTwinRateLimit.test.ts`; VERIFIED IN CI pending |
| ON, under the limit: same response; Next keys and limits are sent to the RPC | same |
| ON, over the limit: the Next 429 body and headers, and no data query runs | same |
| Limiter failure (RPC error, RPC throw, no client): in-memory fallback, 5 deletes then 429, 60 ticker reads then 429 | same |
| Per-IP and per-user keys do not collide (other IP, other route, a user id equal to the IP) | same |
| Next sources still carry the same text, keys and headers (drift guard) | same |
| Live | NOT VERIFIED, and not reachable today: production is served by Cloudflare. `GET https://careermonke.com/.netlify/functions/ticker` returned **404** (`Server: cloudflare`) on 4 Dec, and `/api/ticker` is answered by the Next edge route, which is already rate-limited. These twins run only on a Netlify deploy. |

## Owner steps (only if a Netlify deploy is still used)

1. In the Netlify site's environment, set `NETLIFY_TWIN_RATE_LIMIT_ENABLED=true`, then redeploy the functions.
2. Check: on that Netlify site, `GET /.netlify/functions/ticker` 20 times from one IP (within the 20-request rule).
   - Expected: no 429, because the limit is 60 per 60 s.
   - The 429 itself needs 61 requests, more than the 20-request live rule allows. It is proven in CI (over-limit and fallback tests), not live.
   - In the Supabase rate-limit table, the key `ticker:ip:<your ip>` should show a count of 20.
3. Rollback: unset the flag (or set it to `false`) and redeploy. No SQL is involved.

## Other P3 items in #1098 (listed, not built)

None of these has a Next twin limit to copy. Each would need new limit numbers, which is an owner decision:
- `/api/health/ready` and `/api/radar`: public reads, no limiter on either the Next or the Netlify side.
- `/api/jobs/pro`, `/api/jobs/top10`, `netlify:jobs-pro`, `netlify:jobs-top10`: authenticated Pro POSTs, no limit anywhere.
- `/api/account/signout-all` and `/api/onboarding`: authenticated POSTs, no limit.
- `/api/billing/razorpay/subscription` and `netlify:billing-razorpay-subscription`: billing lane, not touched.
