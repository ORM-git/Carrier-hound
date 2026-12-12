// Search/ranking contracts, synthetic fixtures only. Nothing here proves live search or ranking quality.
import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import {
  behavioralRankingGate, continueSnapshot, cpuBudgetEvidence, CONTRACT_VERSION, evaluateFtsPreflight, FTS_PREFLIGHT, lexicalRetrieval,
  paginationLifecycleEvidence, sharedCacheEvidence, unionRetrievers, validateSnapshotRecord, vectorRetrievalGate,
  type PageVisit, type RankedSnapshotRecord, type RetrieverRun,
} from "@/lib/search/searchRankingContracts";

const snap = (o: Partial<RankedSnapshotRecord> = {}): RankedSnapshotRecord => ({
  snapshotId: "snap-1", profileRevision: "prof-r3", scoreContractVersion: "v9", builtAt: "2026-11-30T00:00:00Z", expiresAt: "2026-11-30T01:00:00Z",
  sourceCandidateIds: ["a", "b", "c", "d"], invalidationReason: null, retry: { attempt: 0, nextRetryAt: null }, ...o,
});
const run = (o: Partial<RetrieverRun>): RetrieverRun => ({ name: "lexical", kind: "lexical", budget: { maxCandidates: 10, maxMs: 200 }, elapsedMs: 50, results: [], ...o });
const cache = { provider: { name: "fixture-kv", shared: true, capabilities: { ttl: true, atomicSetIfAbsent: true } }, keyVersion: "k1",
  keyShape: "feed:{profileRevision}:{scoreContractVersion}:{page}", ttlSeconds: 300, stampede: "lock" as const, invalidation: { events: ["profile_revision_changed", "score_contract_changed"] } };

describe("search/ranking contracts", () => {
  it("1. FTS preflight names exact indexes, plans and criteria without executing SQL", () => {
    const sql = readFileSync(FTS_PREFLIGHT.sqlFile, "utf8");
    for (const i of FTS_PREFLIGHT.expectedIndexes) expect(sql).toContain(i);
    for (const p of FTS_PREFLIGHT.plans) expect(sql).toContain(`queryId = ${p.queryId}`);
    expect(sql).toMatch(/BEGIN TRANSACTION READ ONLY;[\s\S]*ROLLBACK;\s*$/);
    expect(sql.replace(/--.*$/gm, "")).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|TRUNCATE|GRANT)\b/i);
    expect(evaluateFtsPreflight(null, { maxExecutionMs: 100 })).toMatchObject({ contractVersion: CONTRACT_VERSION, row: "63", status: "blocked" });
    const out = { ranBy: "owner", ranAt: "2026-11-30T00:00:00Z", indexesFound: [...FTS_PREFLIGHT.expectedIndexes],
      plans: [{ queryId: "fts_title_company_desc", indexNames: ["jobs_search_vector_idx"], executionMs: 40 }, { queryId: "trgm_title_ilike", indexNames: ["Seq Scan"], executionMs: 900 }] };
    expect(evaluateFtsPreflight(out, { maxExecutionMs: 100 }).value).toMatchObject({ pass: false, planChecks: [{ pass: true }, { usesIndex: false, withinTime: false }] });
    expect(evaluateFtsPreflight(out, null).status).toBe("blocked");
  });

  it("2. lexical ranking prefers exact title/skill matches deterministically and keeps the cap", () => {
    const c = (jobId: string, tsRank: number, titleExact = false, skillExact = false) => ({ jobId, canonicalKey: `c:${jobId}`, tsRank, titleExact, skillExact });
    const input = { query: "backend engineer", limit: 3, candidates: [c("x", 0.9), c("t", 0.1, true), c("s", 0.2, false, true), c("y", 0.9), c("ts", 0.05, true, true)] };
    const r = lexicalRetrieval(input);
    expect((r.value as { ranked: { jobId: string }[] }).ranked.map((x) => x.jobId)).toEqual(["ts", "t", "s"]);
    expect(r.value).toMatchObject({ dropped: 2, limit: 3 });
    expect(lexicalRetrieval({ ...input, candidates: [...input.candidates].reverse() }).value).toEqual(r.value);
    expect(lexicalRetrieval({ ...input, limit: 0 }).status).toBe("unknown");
  });

  it("3. vector retrieval without provider/index/cost/consent approval is blocked", () => {
    expect(vectorRetrievalGate(null)).toMatchObject({ status: "blocked", value: { enabled: false } });
    expect(vectorRetrievalGate({ provider: "x", index: "y", costApprovalId: "c" }).reason).toContain("consentPolicyId");
    expect(vectorRetrievalGate({ provider: "x", index: "y", costApprovalId: "c", consentPolicyId: "p" }).value).toEqual({ enabled: true, claim: "contract_only" });
  });

  it("4. the union dedupes canonical jobs and keeps per-retriever provenance", () => {
    const r = unionRetrievers([
      run({ results: [{ jobId: "gh-1", canonicalKey: "acme:be", score: 0.8 }, { jobId: "gh-2", canonicalKey: "acme:fe", score: 0.5 }] }),
      run({ name: "prefs", kind: "preference", results: [{ jobId: "lv-9", canonicalKey: "acme:be", score: 71 }] }),
      run({ name: "semantic", kind: "semantic", gate: vectorRetrievalGate(null), results: [{ jobId: "z", canonicalKey: "z", score: 0.99 }] }),
    ]);
    expect(r.status).toBe("present");
    const v = r.value as { candidates: Array<{ canonicalKey: string; jobIds: string[]; hits: unknown[] }>; retrievers: unknown[] };
    expect(v.candidates.map((x) => x.canonicalKey)).toEqual(["acme:be", "acme:fe"]);
    expect(v.candidates[0]).toEqual({ canonicalKey: "acme:be", jobIds: ["gh-1", "lv-9"],
      hits: [{ retriever: "lexical", jobId: "gh-1", rank: 1, score: 0.8 }, { retriever: "prefs", jobId: "lv-9", rank: 1, score: 71 }] });
    expect(v.retrievers).toContainEqual({ name: "semantic", kind: "semantic", status: "blocked", used: 0, dropped: 1 });
    const capped = unionRetrievers([run({ budget: { maxCandidates: 1, maxMs: 10 }, elapsedMs: 50, results: [{ jobId: "a", canonicalKey: "a", score: 1 }, { jobId: "b", canonicalKey: "b", score: 1 }] })]);
    expect((capped.value as { retrievers: unknown[] }).retrievers).toEqual([{ name: "lexical", kind: "lexical", status: "over_time_budget", used: 1, dropped: 1 }]);
  });

  it("5. behavioral ranking without consent/data approval is blocked", () => {
    expect(behavioralRankingGate(undefined).status).toBe("blocked");
    expect(behavioralRankingGate({ consentPolicyId: "c", dataPolicyId: "d" })).toMatchObject({ status: "blocked", value: { enabled: false } });
    expect(behavioralRankingGate({ consentPolicyId: "c", dataPolicyId: "d", ownerApprovalId: "o" }).status).toBe("present");
  });

  it("6. snapshot records require revision, contract version, builtAt, expiresAt and invalidation reason", () => {
    expect(validateSnapshotRecord(snap())).toMatchObject({ status: "present", value: { valid: true } });
    for (const k of ["profileRevision", "scoreContractVersion", "builtAt", "expiresAt", "invalidationReason"] as const)
      expect(validateSnapshotRecord({ ...snap(), [k]: undefined }).reason).toContain(k);
    expect(validateSnapshotRecord(snap({ expiresAt: "2026-11-29T00:00:00Z" })).status).toBe("conflicting");
    expect(validateSnapshotRecord(snap({ invalidationReason: "profile_revision_changed" })).value).toEqual({ valid: false });
  });

  it("7. expired snapshots drop/backfill deterministically; relaxation is blocked without row 49", () => {
    const tiers = [{ tier: "exact" as const, ids: ["a", "e"] }, { tier: "nearby" as const, ids: ["f"] }, { tier: "geography_relaxed" as const, ids: ["g"] }];
    const input = { snapshot: snap(), now: "2026-11-30T02:00:00Z", pageSize: 3, shownIds: ["a"], tiers };
    const r = continueSnapshot(input);
    expect(r.value).toEqual({ action: "drop_backfill", next: [{ id: "e", tier: "exact" }, { id: "f", tier: "nearby" }], blockedTiers: ["geography_relaxed"], relaxation: "blocked_until_row49" });
    expect(continueSnapshot(input).value).toEqual(r.value);
    expect((continueSnapshot({ ...input, row49ApprovalId: "row49-ok" }).value as { next: unknown[] }).next).toContainEqual({ id: "g", tier: "geography_relaxed" });
    expect(continueSnapshot({ ...input, now: "2026-11-30T00:30:00Z" }).value).toMatchObject({ action: "continue", next: [{ id: "b" }, { id: "c" }, { id: "d" }] });
  });

  it("8. cache contract requires provider capability, key version, TTL, stampede policy and invalidation", () => {
    expect(sharedCacheEvidence(cache)).toMatchObject({ status: "present", value: { claim: "contract_only" } });
    expect(sharedCacheEvidence({ ...cache, provider: null }).status).toBe("blocked");
    for (const [k, v] of [["keyVersion", null], ["ttlSeconds", 0], ["stampede", null], ["invalidation", { events: [] }]] as const)
      expect(sharedCacheEvidence({ ...cache, [k]: v }).status).toBe("unknown");
    expect(sharedCacheEvidence({ ...cache, provider: { ...cache.provider, capabilities: { ttl: true, atomicSetIfAbsent: false } } }).reason).toContain("atomic");
  });

  it("9. pagination fixtures keep stable order and scroll/card identity across open/back/forward/deep-link", () => {
    const order = ["a", "b", "c", "d", "e"];
    const visits = [
      { step: "open", device: "phone", page: 0, ids: ["a", "b"], scrollAnchorId: "a" },
      { step: "forward", device: "phone", page: 1, ids: ["c", "d"], scrollAnchorId: "d" },
      { step: "back", device: "phone", page: 0, ids: ["a", "b"], scrollAnchorId: "b" },
      { step: "deep_link", device: "desktop", page: 2, ids: ["e"], scrollAnchorId: "e" },
    ] satisfies PageVisit[];
    expect(paginationLifecycleEvidence({ order, pageSize: 2, visits }).status).toBe("present");
    const r = paginationLifecycleEvidence({ order, pageSize: 2, visits: [visits[0], { ...visits[2], ids: ["b", "a"], scrollAnchorId: "c" }] });
    expect(r).toMatchObject({ status: "conflicting", value: { problems: ["visit 1 (back/phone page 0) order differs", "visit 1 scroll anchor c not on page"] } });
  });

  it("10. CPU/timing fixtures evaluate p50/p95/budget without instrumentation", () => {
    const trace = { traceSource: "fixture:row74", route: "/api/jobs/search", cpuMs: [10, 12, 15, 20, 80] };
    expect(cpuBudgetEvidence(trace, { budgetVersion: "b1", p50Ms: 20, p95Ms: 100 }).value).toEqual({ n: 5, p50Ms: 15, p95Ms: 80, status: "within_budget" });
    expect(cpuBudgetEvidence(trace, { budgetVersion: "b1", p50Ms: 20, p95Ms: 50 }).value).toMatchObject({ status: "over_budget" });
    expect(cpuBudgetEvidence(trace, undefined).status).toBe("blocked");
  });

  it("11. conflicting retriever scores keep evidence and return conflicting", () => {
    const r = unionRetrievers([run({ results: [{ jobId: "a1", canonicalKey: "a", score: 0.9 }, { jobId: "a2", canonicalKey: "a", score: 0.4 }] })]);
    expect(r.status).toBe("conflicting");
    expect((r.value as { candidates: Array<{ hits: unknown[] }> }).candidates[0].hits).toHaveLength(2);
  });
});

describe("12. negative controls", () => {
  it("substring counts, localStorage cache, schema files or synthetic vector scores never prove live retrieval", () => {
    expect(sharedCacheEvidence({ ...cache, provider: { name: "localStorage", shared: false, capabilities: { ttl: false, atomicSetIfAbsent: false } } }).status).toBe("blocked");
    // The schema file existing on disk is not a passing preflight.
    expect(evaluateFtsPreflight(undefined, { maxExecutionMs: 100 }).status).toBe("blocked");
    // A high synthetic vector score does not pass the gate.
    expect(unionRetrievers([run({ name: "semantic", kind: "semantic", results: [{ jobId: "v", canonicalKey: "v", score: 0.999 }] })]).value)
      .toMatchObject({ candidates: [], retrievers: [{ status: "blocked" }] });
    // Lexical evidence needs ts_rank inputs; a substring match count is not one.
    expect(lexicalRetrieval({ query: "eng", limit: 5, candidates: [{ jobId: "a", canonicalKey: "a", substringMatches: 40 } as never] }).status).toBe("unknown");
  });
});
