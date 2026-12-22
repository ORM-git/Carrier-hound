# Supabase call latency: the cost is reaching the database, not the query

**Date**: 2026-12-21
**Scope**: the feed worker's Supabase reads and the guest demo mint's rate-limit call
**Status**: MEASUREMENT RECORD (no code change, no configuration change, no query touched)
**Head at measurement**: `71f07510b` (main, 21 Dec 2026)

---

## 1. The finding in one line

**Every Supabase call from the worker costs about a second, and a request that touches no table costs the same.** The cost is in reaching the database at all, not in any query the product runs. The direction is **fewer calls, not faster ones**.

---

## 2. The measurements

### 2.1 From the worker's own timing marks

Read off the feed worker's per-stage timing for a single request (`rl` = the rate-limit call, `db` = the countries read, then categories, then search):

| Stage | Call | Time |
| --- | --- | --- |
| `rl` | guest demo mint -> `public.check_rate_limit` (RPC, one-row upsert) | **746-1,014 ms** |
| `db` | countries | **1,029 ms** |
| - | categories | **1,565 ms** |
| - | search | **1,553 ms** |

Four different queries, four different costs of work, and the same order of magnitude of wall time. That is the signature of a fixed per-call cost, not four slow queries.

### 2.2 From outside the app: a request that touches no table

Measured from an ordinary client with no application code in the path, against the same project's PostgREST gateway:

| Request | Times |
| --- | --- |
| `GET /rest/v1/rate_limits?select=count&limit=1` (one row, primary-key table) | **0.72, 0.76, 0.76, 0.80, 0.85 s** |
| `GET /rest/v1/` (schema root - **no table touched at all**) | **1.27, 1.31, 1.33 s** |

The root read settles it: a request that names no relation and reads no row still costs more than a second. Whatever the second is, it is spent before the query runs.

**Caveat, stated so nobody over-reads this:** these two clients are on different networks. The worker's marks and these marks agree in magnitude, but they are not the same path, and this record does not claim they are. The number that matters is the root read, because it is the one that cannot be explained by table work.

### 2.3 The database is not doing the work

From `extensions.pg_stat_statements`, the PostgREST statement behind the rate-limit call:

| Statement | Calls | Mean exec | Max exec |
| --- | --- | --- | --- |
| `pgrst_source` -> the `check_rate_limit` upsert | **196,586** | **3.45 ms** | 6,966 ms |
| the companion select on the same table | 670 | 0.15 ms | 32.02 ms |

**A statement that averages 3.45 ms across 196,586 calls cannot be a second of latency.** The max of 6,966 ms says real stalls exist, but they are rare enough not to move a mean of 3.45 ms over 196k calls.

This rules out the table as the cause, and it rules out the housekeeping that was proposed as the fix: `public.rate_limits` held 13,754 rows at measurement, 13,751 of them expired, 1,068 dead tuples, 3,296 kB total, with `rate_limits_pkey` (UNIQUE btree on `key`, the upsert's conflict target) and `idx_rate_limits_expires_at` both present. A cleanup of those rows is worth doing as housekeeping - nothing schedules `cleanup_expired_rate_limits()` today - but it is not a latency fix and must not be merged as one.

---

## 3. What this record does not establish

- **Where inside the hop the second is spent.** Connection setup, TLS, DNS, pooler behaviour and the gateway's own overhead are all candidates; this record separates none of them. The root read narrows it to "before the query", no further.
- **Whether the app reuses connections.** That is the first thing to read next, and it belongs to whoever owns the call site, not to this record.
- **Any region or plan comparison.** Not measured.

---

## 4. The conclusion this record supports

1. **Reduce the number of Supabase calls per request.** Removing a call removes a second; making a query faster removes milliseconds.
2. **A stage that adds a Supabase call adds about a second**, so a new call is a product decision with a known price, not a free convenience.
3. **Do not cite this record as evidence for a query optimisation, an index, or a table cleanup.** It is evidence against all three as explanations of the second.
