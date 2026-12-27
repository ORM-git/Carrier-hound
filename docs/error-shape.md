# Uniform Error Shape (Backend sheet rank 72)

Sheet evidence: "{error} or {ok:false,error} JSON; shape varies slightly per
route." This document records the canonical rule and every sanctioned
variant, and `src/lib/__tests__/errorShapeGuard.test.ts` fails CI when a route
introduces a new unlisted error-body shape, a non-`false` `ok` value, or a
non-string `error` field. Existing responses are NOT rewritten - changing an
emitted body is an API-contract change and out of scope for a guard PR.

## Canonical rule

Every 4xx/5xx JSON response body from a route handler MUST be an object whose
first key is `error` (a human-safe string). Sanctioned optional extra keys:

| Extra keys | When |
| --- | --- |
| `code` | Machine-readable error code for client branching (billing routes). |
| `retryAfter` | Rate-limit 429s; seconds until retry. |
| `ok` (`false`) | Routes whose success shape is `{ ok: true, ... }` keep `{ ok: false, error }` so clients can branch on one key. |

Runtime builder and offline tests:
- `createErrorResponse(status, error, options)` in `src/lib/api/errorResponse.ts` enforces this contract at runtime.
- Offline behavioral test: `scripts/test-error-response-builder.ts`.

## Sanctioned legacy variants (allowlisted, do not extend)

| Shape keys | Where / why |
| --- | --- |
| `error, Forbidden` | Admin 403s carry a `Forbidden: true` flag consumed by the admin UI. |
| `error, message, access` | `/api/stats`, `/api/me/quota` 403s carrying the access object. |
| `error, message, access, jobs` | `/api/jobs/search` 403 with payload. |
| `error, message, access, jobs, total` | `/api/jobs/search` 403 variant with total. |
| `error, isPro, code` | `/api/jobs/top10` 403 carrying pro status. |
| `error, jobs` | `/api/jobs/top10` 400 with payload. |
| `error, jobs, totalCount` | `/api/jobs/search` 500 with payload. |
| `error, parameter` | `/api/jobs/pro` 400 naming the bad parameter. |
| `ok, error, retryAfter` | `/api/early-access`, `/api/track` 429s combining both conventions. |
| `error, code, category, jobs, totalCount, hasNextPage, hasMore, nextCursor` | `/api/jobs/search` and `/api/jobs/recommended` 400 for an unrecognised category: the code is `UNKNOWN_CATEGORY` so a client can branch on it instead of string-matching, and the empty job payload keeps the shape a client already parses. |

## Sanctioned variants (post-legacy)

The legacy table above is closed to new rows. A reviewed variant added after it
goes here and into `SANCTIONED_VARIANTS` in the guard, so the sanctioned set can
grow without reopening a list the doc tells people not to extend.

A shape belongs here only when all three hold: a client has to branch on one of
its fields, someone has reviewed the body as a contract rather than as a fix, and
it is recorded in this table. It is not a place for a shape that could not be fit
into the canonical rule, and adding a row is not how a red guard is made green.

| Shape keys | Where / why |
| --- | --- |
| `error, code, howToContinue, jobs, maxPage, nextCursor, page, reason, totalCount` | `/api/jobs/search` 400 when a bare `page` is past the addressable bound. `code` is `OFFSET_PAGE_OUT_OF_RANGE` so a client branches on the field instead of string-matching the message, `page` and `maxPage` say what was asked and where the limit is, `howToContinue` names the way forward, and the empty job payload keeps the shape a client already parses. |
| `error, code, conflict, degraded, jobs, totalCount, hasNextPage, hasMore, nextCursor` | `/api/jobs/search` 503 when a job-function pick and an industry filter are asked for together. `code` is `JOB_FUNCTION_FILTER_UNAVAILABLE` so a surface branches on the refusal instead of parsing prose, `conflict` says which half of the pair was picked (`pill`, `section` or `category`) so the card can name the two filters instead of guessing, and the empty job payload keeps the shape a client already parses. **The feed route sends the same body and never reaches this guard:** it is written as an argument to `respond({...})` inside `rateLimitedInstead`, and the scanner classifies helper forms as unverified rather than checking them. This row exists for the search route, and the feed route's body is unchecked rather than different - an allowlist entry with no note is how the next reader concludes only one route needed it. |

## Partial-content payloads (not error bodies)

`/api/jobs/search` degraded 503s and one 500 return job-list payloads
(`degraded/jobs/totalCount/hasNextPage/hasMore/nextCursor` or
`jobs/totalCount`) without an `error` key so clients keep rendering results.
These are allowlisted as partial-content payloads, not errors. The
job-function/industry refusal is the one exception: it carries `error`, `code`
and `conflict`, and is recorded in the post-legacy table above.

## Guard coverage, honestly

The guard in `src/lib/__tests__/errorShapeGuard.test.ts` performs stronger
static validation over `NextResponse.json(..., ...)` calls in
`src/app/api/**/route.ts`:

- **Statically validated on recognized object literals**:
  - Top-level key sets must match `CANONICAL`, `LEGACY`, or `PARTIAL_PAYLOAD`.
  - Wherever the `ok` key is present on a 4xx/5xx error literal, its value must be the exact boolean literal `false` (`ok: false`).
  - Public `error` fields (and `message` fields on legacy 403 shapes) are checked against non-string literals (numbers, booleans, `null`, `undefined`, objects, arrays), empty strings, bare error-object identifiers, and unanalyzable object syntax (spreads, shorthand properties, computed keys, duplicate keys), reporting `file:line` diagnostics.
- **Reported as `unverified` (not claimed covered)**:
  - Call sites whose body argument is a variable/helper call (`NextResponse.json(parsed, { status: 500 })`), whose options argument or `status` property is dynamic (`status: authCheck.status`), whose partial payload spreads a variable (`{ ...parsed, jobs: [], totalCount: 0 }`), or whose `error` property is a runtime member/interpolation expression (`err?.message || "..."`, `err.message`) are explicitly recorded in `unverified` rather than counted as statically verified literals.
- **Scope**: This guard provides stronger static validation only; it is not universal runtime normalization and does not complete the entire audit row on its own.
