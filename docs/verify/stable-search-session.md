# Verify: stable search pagination (Task 5, owner decision for #1147: YES to all three parts)

Base main `6c592ea5`. Flag `SEARCH_STABLE_PAGINATION_ENABLED` (server, strict `"true"`, default OFF).
The session part also needs `FEED_SESSION_SECRET` (server-only, at least 32 random chars; name proposed by #892).
#892 and #898 are merged; this wires `feedSession.ts` as is. Nothing in it is copied.

## What changes when ON
1. **Session** (`/api/jobs/search`, non-multi-word searches):
   - Page 1 also reads up to 1000 ids of the same query, using only the id and the eligibility columns. Membership is
     page 1's rows exactly as served, then the rest in query order.
   - The body gains `session: { continuation[], pageCount, capped }`, and the response is `Cache-Control: no-store`.
   - The client (`service.ts`) holds the tokens in memory and sends the one for page k in the `x-search-session`
     request header, never in the URL.
   - Page k serves only those ids, under every current filter and eligibility rule, in frozen order. Inactive or
     no-longer-matching members drop out, and nothing new enters. A job whose `verified` or `posted_at` changes
     between pages is neither skipped nor repeated.
   - Page k returns `session: { page: k }` and `totalCount: 0`. The jobs page already ignores a 0 total on later pages
     (`page.tsx`: `if (res.totalCount) setTotalCount(...)`), so the shown total stays page 1's.
   - After a capped session's last page, paging continues on today's keyset cursor, so search stays unbounded.
   - A tampered, expired, other-query or other-user token, a missing or short secret, or any membership read error
     all fall back to today's keyset path.
2. **Cursor hardening** (needs only the flag): a boundary `posted_at` such as `2026-12-01 10:00:00+00`, a zoneless
   value or a date-only value becomes strict ISO with a `+hh:mm` zone. The fractional digits are kept. Today such a
   key becomes `null`, so the next page returned only undated rows.
3. **Per-company cap order inside a page:** unchanged, and pinned in a test.

OFF: no extra query, no new key, no header read, and every cursor key is unchanged. The test proves page 1 and page 2
are byte-identical with the flag unset, `""`, `TRUE` or `1`, even with a secret set and a session header sent.

## Not covered
- `netlify/functions/jobs-search.ts` (Netlify twin): not wired. It keeps its own `(posted_at, id)` cursor.
- Multi-word searches: no session. They are re-ranked from a 200-row window each request, as today.

## Owner steps
1. Merge with the flag unset. After deploy, run `node docs/verify/stable-search-session.check.mjs off`
   (3 GETs). Expect PASS x4.
2. Set `FEED_SESSION_SECRET` (at least 32 random chars) and `SEARCH_STABLE_PAGINATION_ENABLED=true` on the
   Cloudflare Pages env, then redeploy.
3. Run `node docs/verify/stable-search-session.check.mjs on` (at most 6 GETs). Expect:
   - every line PASS;
   - `page N served from the session`;
   - `0 repeats`.
4. In the browser, `/jobs` looks the same, and Load more keeps working past page 2.
5. **Rollback:** unset `SEARCH_STABLE_PAGINATION_ENABLED` and redeploy. Tokens already issued are ignored from then on.

## Database
None. No SQL and no table: sessions are stateless signed tokens.

## Live run status
needs deploy (server-side, flag OFF).
