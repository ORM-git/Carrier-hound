# Search/ranking contracts (rows 63, 64, 65, 66, 67, 68, 69, 71, 73, 74)

Module: `src/lib/search/searchRankingContracts.ts` (`search-ranking-contracts-v1`). It is pure and unwired.

Every function returns `{ contractVersion, row, status: present|unknown|conflicting|blocked, reason, value?, provenance }`. There are no defaults: limits, budgets and TTLs all come from the caller.

| Row | Function | Rule | Owner gate |
|---|---|---|---|
| 63 | `evaluateFtsPreflight` + `row63-fts-preflight.READONLY.sql` | Judges pasted preflight output: indexes present, each plan uses its index, time ≤ `maxExecutionMs` | Owner runs the SQL; `blocked` until then |
| 64 | `lexicalRetrieval` | Order: exact title, then exact skill, then `ts_rank`, then jobId. Capped at the caller's `limit`. | none |
| 65 | `vectorRetrievalGate` | Needs provider, index, costApprovalId and consentPolicyId | `blocked` without all four |
| 66 | `unionRetrievers` | Union by canonical key with per-retriever hits. See notes below. | Semantic needs the row 65 gate |
| 67 | `behavioralRankingGate` | Needs consentPolicyId, dataPolicyId and ownerApprovalId. No training. | `blocked` |
| 68 | `validateSnapshotRecord` | Needs snapshotId, profileRevision, scoreContractVersion, builtAt < expiresAt, sourceCandidateIds, invalidationReason (null = valid) and retry.attempt | none |
| 69 | `paginationLifecycleEvidence` | Every visit (open, forward, back, deep link; phone or desktop) must equal its slice of the snapshot order, and its scroll anchor must be on the page | none |
| 71 | `continueSnapshot` | Valid snapshot: continue in snapshot order. Expired or invalidated: drop it and backfill from tiers in order. | `geography_relaxed` and `occupation_relaxed` are blocked until row 49 |
| 73 | `sharedCacheEvidence` | Needs a shared provider with TTL support, keyVersion, keyShape, ttlSeconds, a stampede policy (`lock` also needs atomic set-if-absent) and invalidation events | Provider is an owner choice; localStorage is `blocked` |
| 74 | `cpuBudgetEvidence` | Nearest-rank p50/p95 of supplied `cpuMs` against the caller's budget | Instrumentation belongs to the backend lane |

Row 66 details:
- Scores from different retrievers are never fused.
- Each retriever is capped at its own `maxCandidates`, and a time overrun is flagged.
- If one retriever gives two different scores for the same canonical key, the result is `conflicting`.

Row 63 preflight notes:
- Migrations 20261001 and 20261106k may both have created a title trigram index (`idx_jobs_title_trgm` and `jobs_title_trgm_idx`). The preflight reports both.
- Nothing has been run.

None of these contracts proves live search quality.
