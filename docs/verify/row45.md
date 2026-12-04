# Verify: row 45 (route budget spans)

Flag: `ROUTE_BUDGET_SPANS_ENABLED` (server, strict `"true"`, default OFF). Log-only: it never changes a status, body or
header, never adds an error and re-throws the same error object.

## Coverage of the six routes
| Route | Wrapper | Budget | Source (src/config/routeBudgets.ts) |
|---|---|---|---|
| `/api/jobs/search` (also `?id=` detail) | `measureRouteBudget`, already on main (unflagged) | 2000 ms | audit BE #64 |
| `/api/stats` | already on main (unflagged) | 1000 ms | audit BE #64 |
| `/api/ticker` | already on main (unflagged) | 1000 ms | audit BE #64 |
| `/api/jobs/pro` GET (job detail) | new, flagged | 2000 ms | row 45 PROPOSED, unmeasured |
| `/api/onboarding` POST (onboarding save) | new, flagged | 3000 ms | row 45 PROPOSED, unmeasured |
| `/api/account/status` GET | new, flagged | 1000 ms | row 45 PROPOSED, unmeasured |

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
