# Request coalescing (cache stampede guard)

BE sheet rank 78. `src/lib/cache/singleFlight.ts` exports `singleFlight(key, loader)`, and
**it is a per-call pass-through**. The export name is kept for its call sites; it shares
nothing between requests:

```ts
export function singleFlight<T>(_key: string, loader: () => Promise<T>): Promise<T> {
  return Promise.resolve(loader());
}
```

- It is not a cache and it does not coalesce. The loader runs once per call, and each
  caller gets its own promise.
- The old version held a module-level `Map` of in-flight promises. On Cloudflare Workers a
  promise created by one request cannot be awaited by a later request, and one stuck entry
  made every later request in that isolate fail with HTTP 500. It was removed; do not
  reintroduce a module-level promise store.
- A rejection or synchronous throw reaches the caller as a rejected promise.
- Callers keep their own TTL caches of data (never promises), which are safe to share.

So the two paths below still call `singleFlight`, but the guard they get is only "the loader
runs inside this call". Concurrent misses each do their own load; the TTL cache, not
`singleFlight`, is what keeps them cheap.

| Path | Key | Load that runs per call |
| --- | --- | --- |
| `getAllActiveJobs` (`src/lib/jobs/service.ts`) | `jobs:getAllActiveJobs` | the count query plus up to 3 chunk reads |
| `GET /api/radar` (`src/app/api/radar/route.ts`) | `radar:aggregate` | the ingest_runs read, the chunked jobs reads and the aggregation |

Not applied: `/api/jobs/top10` (the cache key is per user, so concurrent identical requests
are rare), and routes that rely only on `Cache-Control` s-maxage (`/api/ticker`,
`/api/stats`). Guard: `src/lib/__tests__/singleFlight.test.ts`.

## Where a real stampede guard exists

`GET /api/jobs/count` (`src/lib/cache/jobCountCache.ts`) needs one, because a cold filter
signature can mean a multi-second count over the masked view and every city click can land
on the same cold signature at once. That path does **not** use `singleFlight`. It claims the
compute with an atomic Redis `INCR` on `jobcount:claim:<signature>` and a short expiry, so
exactly one caller computes and the rest return null immediately. The cache key is the
filter signature alone; the viewer is deliberately not part of it, because the row set the
count is taken from does not depend on the viewer. Staleness: the route never blocks, it
computes in the background, it warms the popular filter sets every 5 minutes, it serves
stale up to 900 s, and it returns null on failure.
