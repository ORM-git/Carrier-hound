# Verify: row 45 (route budget spans)

Flag: `ROUTE_BUDGET_SPANS_ENABLED` (server, strict `"true"`, default OFF). Log-only: it never changes a status, body or
header, never adds an error and re-throws the same error object.

## Coverage of the six routes
| Route | Wrapper | Budget | Source (src/config/routeBudgets.ts) |
|---|---|---|---|
| `/api/jobs/search` (also `?id=` detail) | `measureRouteBudget`, already on main (unflagged) | 2000 ms | audit BE #64 |
| `/api/stats` | already on main (unflagged) | 1000 ms | audit BE #64 |
| `/api/ticker` | already on main (unflagged) | 1000 ms | audit BE #64 |
| `/api/jobs/pro` GET (job detail) | new, flagged | 2000 ms | row 45 FINAL (owner, 4 Dec) |
| `/api/onboarding` POST (onboarding save) | new, flagged | 3000 ms | row 45 FINAL (owner, 4 Dec) |
| `/api/account/status` GET | new, flagged | 1000 ms | row 45 FINAL (owner, 4 Dec) |

## What needs a deploy
Everything new: the three wrappers only run in a deployed build with `ROUTE_BUDGET_SPANS_ENABLED=true` on the web host.
The existing three already log today (no flag) when over budget.

## Owner read-only check (logs, not SQL: the logger writes to console only, no table)
After deploy + flag ON, in Cloudflare Workers/Pages logs (dashboard filter, or `wrangler pages deployment tail --format json`):
```
filter: message contains "ROUTE_BUDGET_EXCEEDED"
jq:     select(.logs[]?.message[]? | tostring | test("ROUTE_BUDGET_EXCEEDED")) | .logs[].message[0] | fromjson | {route, budgetMs, durationMs}
```
- PASS: events appear with `route` among the six above, and each has `durationMs > budgetMs`. Response status counts are unchanged
  before vs after the flag: same 2xx/4xx/5xx mix in the dashboard.
- FAIL: any event with `durationMs <= budgetMs`, any route not wrapped, or a new 5xx that correlates with the flag.
- Expected volume: 0 events is also a PASS (no route over budget). It is not proof the wrapper runs; for that,
  temporarily lowering a budget is an owner choice (code change, not done here).

Live GET check: needs deploy (logs are not visible from a public page).

## Update 4 Dec: owner decisions for #1154 (YES to both)
- **Final budgets:** Pro detail is 2000 ms, onboarding save 3000 ms and account status 1000 ms. The PROPOSED wording
  is removed. `src/config/routeBudgets.ts` stays the one config source; a test pins it.
- **Old timers behind the flag:** `/api/jobs/search`, `/api/stats` and `/api/ticker` now use
  `measureRouteBudgetWhenEnabled`, the same flag as the new three.
  **With `ROUTE_BUDGET_SPANS_ENABLED` OFF, those three stop logging `ROUTE_BUDGET_EXCEEDED`** (today they always log).
  Set the flag ON **together with the deploy** that ships this PR, or that timing goes dark. Their Sentry route spans
  (`withRouteSpan`) are unchanged. Response bodies and thrown errors are unchanged ON or OFF (tested per route).
- **Owner step:** set `ROUTE_BUDGET_SPANS_ENABLED=true` on the Cloudflare Pages env in the same release. Check by
  grepping logs for `ROUTE_BUDGET_EXCEEDED` with `route` in {/api/jobs/search, /api/stats, /api/ticker}: the lines
  must still appear at the old rate. Rollback: unset the flag. The six routes then stop timing; responses do not change.
