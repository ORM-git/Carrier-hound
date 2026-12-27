# Shared cache contract (row 73) — proposed, unwired

Contract: `shared-cache-contract-v1` in `src/lib/checklist/sharedCacheContract.ts`. Nothing imports it. It connects to
no cache, reads no env or credential and reads no clock. Every output carries `claim: "contract_only"`. A key, a plan or a
passing test is never evidence of a live cache, a latency improvement or activation.

**What exists today (read-only reference, unchanged):**

- `src/lib/cache/redis.ts`: an env-gated Upstash REST adapter that falls back to a fail-open no-op without
  `UPSTASH_REDIS_REST_URL`/`_TOKEN`. The activation checklist is in `docs/managed-redis.md`.
- `src/lib/cache/swr.ts`: a memory-only client stale-while-revalidate cache (200 entries).
- `src/lib/jobs/service.ts`: a 5-minute in-process cache of all active jobs.

There is no live shared personalized ranking cache.

#935 `sharedCacheEvidence` checks that a cache spec is complete. This bundle adds the key model, cross-user safety, TTL
staleness, a dry-run invalidation planner and a miss-caching policy, and doesn't edit #935.

## Key model

```
cc:v1:{namespace}:{scope}:{prefs}:{subjectId}:{inputsHash}:{name=version,...sorted}:{computedAt ISO, ':' removed}
scope = "shared" | "u-{userId}"      prefs = "p-none" | "p-{prefsHash}" (user scope only)
```

```ts
SharedKeyInput = { scope: "shared", namespace, subjectId, inputsHash, versions: Record<string,string>, computedAt, userId?: never, prefsHash?: never }
UserKeyInput   = { scope: "user", userId: string, prefsHash?: string, namespace, subjectId, inputsHash, versions, computedAt }
buildCacheKey(input: SharedKeyInput | UserKeyInput): string   // throws CacheKeyError(PERSONALIZED_SHARED_KEY | INVALID_KEY_PART)
```

- The identity mirrors the row 68 snapshot (#974): inputs hash + versions (retriever, score, mapping) + a computedAt the
  caller supplies. When any of them changes, the key changes. Version order and timestamp spelling don't change it.
- **Personalization safety:** a shared key can't have `userId` or `prefsHash` set (they're typed `never`), and the runtime
  rejects the attempt with `PERSONALIZED_SHARED_KEY`. Owner and prefs are separate key parts, so no userId/prefsHash pair
  can spell another user's key. No part may contain `:`, `*` or whitespace.

## TTL staleness

`entryFreshness({ computedAt, ttlSeconds }, now)` returns `present` within the TTL, `stale` at or past it, `conflicting`
when computedAt is after now, `blocked` without now, and `unknown` when the entry is incomplete. `now` is always supplied
by the caller. Changed inputs don't need a check here, because they produce a new key.

## Invalidation planner (DRY_RUN_ONLY)

| Write event | Pattern | Action | Reason |
|---|---|---|---|
| `job_update` | `cc:v1:job:*:p-*:{jobId}:*` | would_invalidate | per-job entries |
| `job_update` | `cc:v1:ranking:*` | superseded_by_new_key | the ranking inputsHash changes; old entries age out by TTL |
| `job_expiry` | `cc:v1:job:*:p-*:{jobId}:*` | would_invalidate | per-job entries |
| `job_expiry` | `cc:v1:ranking:*` | would_invalidate | ranking entries don't index the jobs they contain; refill is the row 71 drop/backfill |
| `profile_change` | `cc:v1:*:u-{userId}:p-*` | would_invalidate | that user only; shared entries are untouched |
| `mapping_version_bump` | `cc:v1:*` | superseded_by_new_key | versions are part of every key |
| `ingestion_wave` | `cc:v1:ranking:*` | superseded_by_new_key | pool version is a ranked-list key part |
| `score_revision_bump` | `cc:v1:ranking:*` | superseded_by_new_key | score revision is a ranked-list key part |
| anything else or malformed | — | unknown | nothing planned |

The planner returns patterns and reasons only. It never deletes, writes or connects.

## Ranked-list entries (personalized feed ranking)

This is the contract any future storage choice must satisfy for cached personalized rankings.

**Key schema.** `computedAt` is deliberately not a key part, so a reader can build the key before reading:

```
cc:v1:ranking:u-{userId}:p-{filterSignature}:pv-{profileVersion}:pool-{poolVersion}:sr-{scoreRevision}:aud-{salaryAudience}
```

```ts
RankedListKeyInput = { userId, profileVersion, filters: Record<string, FilterValue>, poolVersion, scoreRevision, salaryAudience }
filterSignature(filters)    // canonical and order-independent
buildRankedListKey(input)   // same inputs -> same key; any changed part -> a different key
```

- **Filter signature:** keys are sorted. `null`, `undefined`, `""` and `[]` mean "no filter" and are dropped. Arrays are
  sets: deduped and sorted, with `1` and `"1"` kept distinct. The signature is the exact URI-encoded JSON, not a hash,
  so two different filter sets can never share a key.
- **Salary audience:** caller-supplied and opaque. This contract invents no audience values.
- **Personalization:** ranked lists always carry their user (`u-{userId}`), and the existing `profile_change` pattern
  `cc:v1:*:u-{userId}:p-*` covers them.
- **Key parts:** no part may contain `:`, `*`, `?`, `[`, `]` or whitespace.

**Value schema**

```ts
RankedListValue = { contractVersion, jobIds: string[] /* ranked order, unique */, scoredAt /* caller-supplied */, ttlSeconds,
                    revisions: { profileVersion, filterSignature, poolVersion, scoreRevision, salaryAudience } }
encodeRankedListValue(v) -> string           // throws on invalid
decodeRankedListValue(raw) -> { state }      // present; unknown when missing or invalid; stale for another contractVersion
valueMatchesKey(input, v)                    // conflicting when the value's revisions differ from the key parts
```

**Staleness and invalidation causes** (`applyInvalidationCause`)

| Cause | Effect |
|---|---|
| Profile change | `pv-` part changes: new key; the old entry is unreachable and ages out by TTL |
| Ingestion wave | `pool-` part changes: new key; the old entry is unreachable |
| Score revision bump | `sr-` part changes: new key; the old entry is unreachable |
| TTL expiry | Same key; the entry goes stale at `scoredAt + ttlSeconds`, using a caller-supplied `now` |

**Sample (real)**

```
cc:v1:ranking:u-u1:p-%5B%5B%22countries%22%2C%5B%22IN%22%2C%22US%22%5D%5D%2C%5B%22remote%22%2Ctrue%5D%5D:pv-pv1:pool-wave-42:sr-v9.p:aud-pro
{"contractVersion":"shared-cache-contract-v1","jobIds":["j3","j1","j2"],"scoredAt":"2026-12-01T09:00:00Z","ttlSeconds":600,"revisions":{"profileVersion":"pv1","filterSignature":"%5B%5B%22countries%22...","poolVersion":"wave-42","scoreRevision":"v9.p","salaryAudience":"pro"}}
{"cause":"profile_change","keyChanged":true,"effect":"new_key","entry":"unreachable","newKey":"...:pv-pv2:pool-wave-42:sr-v9.p:aud-pro"}
{"cause":"ingestion_wave","keyChanged":true,"effect":"new_key","entry":"unreachable","newKey":"...:pv-pv1:pool-wave-43:sr-v9.p:aud-pro"}
{"cause":"score_revision_bump","keyChanged":true,"effect":"new_key","entry":"unreachable","newKey":"...:pv-pv1:pool-wave-42:sr-v10.p:aud-pro"}
{"cause":"ttl_expiry","keyChanged":false,"effect":"expiry","entry":"stale"}
```

## Negative caching

`missCachePolicy({ source, cacheMisses, missTtlSeconds? })`:

- No stated rule returns **unknown**, and misses are not cached.
- `cacheMisses: false` returns present, never cached.
- `cacheMisses: true` with no `missTtlSeconds` returns unknown.
- `cacheMisses: true` with a TTL returns present: misses are cached for that TTL under the same key scope, so a
  personalized miss is never shared either.

## Sample fixture output (real)

```
cc:v1:job:shared:p-none:j1:h1:mapping=m1,retriever=r2,score=s9:2026-12-01T090000.000Z
cc:v1:ranking:u-u1:p-p1:q1:h1:score=s9:2026-12-01T090000.000Z
PERSONALIZED_SHARED_KEY: user or preference input cannot be stored under a shared key
{"row":"73","claim":"contract_only","state":"stale","reason":"older than ttlSeconds"}
{"mode":"DRY_RUN_ONLY","steps":[
 {"event":0,"type":"job_expiry","pattern":"cc:v1:job:*:p-*:j1:*","action":"would_invalidate","reason":"per-job entries for the expired job"},
 {"event":0,"type":"job_expiry","pattern":"cc:v1:ranking:*","action":"would_invalidate","reason":"ranking entries do not index member jobs, ..."},
 {"event":1,"type":"profile_change","pattern":"cc:v1:*:u-u1:p-*","action":"would_invalidate","reason":"every entry owned by this user; shared entries are untouched"}]}
{"row":"73","claim":"contract_only","state":"unknown","reason":"source policy does not state whether a miss may be cached; misses are not cached","cacheMiss":null}
```

## Owner decision — storage choice for the shared cache

No option is chosen here. All three questions sets need owner answers.

| | Upstash (adapter exists) | Self-hosted Redis | Stay in-memory |
|---|---|---|---|
| Cost | Per-request pricing at expected read/write volume? Is the free-tier ceiling enough? | VM or managed instance cost, plus ops time | None beyond current compute |
| Credential | REST URL and token in the vault (see `docs/managed-redis.md`); who rotates them? | Connection string, TLS, network ACL; who owns them? | None |
| Region/latency | Which region relative to the app host? What is the per-call REST overhead? | Co-located with the app? Needs a TCP client dependency | In-process; not shared across instances |
| Observability | Does `cacheStats` hit/miss/error plus the provider dashboard suffice? | Self-run metrics and alerting | `cacheStats` only |
| Eviction/capacity | Provider memory cap and eviction policy? | Self-configured `maxmemory` policy | Per-instance bounds (`SWR_MAX_ENTRIES`, 5-minute helper) |
| Unblocks | A shared ranking cache across instances with the existing adapter; row 68 snapshots stored by key | The same, with more control and more ops | Nothing shared; row 68 snapshots stay per instance |

For the row 68 snapshot contract and the row 71 drop/backfill notes, see `docs/proposed/retrieval_evidence_schema.md` (#974).

## Verification matrix — row 73

| Closeout | Proven offline | Activation needs | Unproven live |
|---|---|---|---|
| Partial | Deterministic key model; cross-user share rejected by type and at runtime; TTL staleness from supplied timestamps; DRY_RUN invalidation plan; miss caching unknown without a rule; ranked-list key over profile version, canonical filter signature, pool version, score revision and salary audience; value schema round-trip with `scoredAt` and revisions; profile change, ingestion wave, score revision bump and TTL each mapped to a defined effect | Owner storage choice, credential provisioning in the vault, route wiring by the route owners, activation by the owner, observability (hit/miss/error dashboards) | Any live hit or miss, live hit-rate, latency improvement, production capacity and eviction, invalidation delivery on real writes |

**Owner gates, all still open:** storage choice, credentials, activation, observability and live hit-rate. Fixtures prove
semantics only.
