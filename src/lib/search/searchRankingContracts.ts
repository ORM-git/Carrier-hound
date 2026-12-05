/**
 * Search/ranking infrastructure contracts (checklist rows 63, 64, 65, 66, 67, 68, 69, 71, 73, 74). Pure and UNWIRED:
 * nothing imports it; no route, query, cache, worker or UI uses it. Each function judges caller-supplied fixtures
 * and returns evidence { contractVersion, row, status, reason, value?, provenance }. Owner-gated choices (vector
 * provider, consent policy, cache provider, row 49 relaxation) return "blocked" until the gate fields are supplied.
 * Limits, budgets and TTLs are caller inputs; there are no defaults. A fixture never proves live search quality.
 */
import { percentile } from "@/lib/observability/slo";

export const CONTRACT_VERSION = "search-ranking-contracts-v1";

export type EvidenceStatus = "present" | "unknown" | "conflicting" | "blocked";
export interface Evidence<T = unknown> { contractVersion: string; row: string; status: EvidenceStatus; reason: string; value?: T; provenance: unknown[] }
const ev = <T>(row: string, status: EvidenceStatus, reason: string, provenance: unknown[], value?: T): Evidence<T> =>
  ({ contractVersion: CONTRACT_VERSION, row, status, reason, ...(value === undefined ? {} : { value }), provenance });
const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const posInt = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
const time = (v: unknown) => (str(v) ? Date.parse(v) : NaN);

// ---------------------------------------------------------------------------------------------------------------
// Row 63: FTS preflight. The SQL lives in docs/proposed/row63-fts-preflight.READONLY.sql and is never run here.

export const FTS_PREFLIGHT = {
  sqlFile: "docs/proposed/row63-fts-preflight.READONLY.sql",
  /** Index names as created by supabase/migrations/20261001_filter_upgrades.sql and 20261106k_autocomplete_pg_trgm.sql. */
  expectedIndexes: ["jobs_search_vector_idx", "idx_jobs_title_trgm", "idx_jobs_company_trgm", "idx_jobs_location_trgm", "jobs_title_trgm_idx"],
  plans: [
    { queryId: "fts_title_company_desc", expectIndex: "jobs_search_vector_idx" },
    { queryId: "trgm_title_ilike", expectIndex: "idx_jobs_title_trgm|jobs_title_trgm_idx" },
  ],
} as const;

export interface FtsPreflightResults {
  ranBy: string;
  ranAt: string;
  indexesFound: string[];
  plans: Array<{ queryId: string; indexNames: string[]; executionMs: number }>;
}

/** Judges owner-pasted preflight output against the criteria. maxExecutionMs is the owner's acceptance bar. */
export function evaluateFtsPreflight(results: FtsPreflightResults | null | undefined, criteria: { maxExecutionMs: number } | null | undefined) {
  const prov = [results, criteria];
  if (!results) return ev("63", "blocked", `not run: owner must run ${FTS_PREFLIGHT.sqlFile} read-only and supply its output`, prov);
  if (!criteria || !num(criteria.maxExecutionMs) || criteria.maxExecutionMs <= 0) return ev("63", "blocked", "no owner execution-time criterion (maxExecutionMs)", prov);
  if (!str(results.ranBy) || !Number.isFinite(time(results.ranAt)) || !Array.isArray(results.indexesFound) || !Array.isArray(results.plans))
    return ev("63", "unknown", "preflight output lacks ranBy, ranAt, indexesFound or plans", prov);
  const missingIndexes = FTS_PREFLIGHT.expectedIndexes.filter((i) => !results.indexesFound.includes(i));
  const planChecks = FTS_PREFLIGHT.plans.map((p) => {
    const got = results.plans.find((x) => x.queryId === p.queryId);
    const usesIndex = !!got && got.indexNames.some((n) => p.expectIndex.split("|").includes(n));
    const withinTime = !!got && num(got.executionMs) && got.executionMs <= criteria.maxExecutionMs;
    return { queryId: p.queryId, found: !!got, usesIndex, withinTime, pass: usesIndex && withinTime };
  });
  const value = { missingIndexes, planChecks, pass: planChecks.every((p) => p.pass) && !missingIndexes.includes("jobs_search_vector_idx") };
  if (planChecks.some((p) => !p.found)) return ev("63", "unknown", "a required plan is missing from the output", prov, value);
  return ev("63", "present", value.pass ? "preflight passes owner criteria" : "preflight fails owner criteria", prov, value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 64: indexed lexical retrieval from explicit ts_rank inputs, bounded by a caller limit

export interface LexicalCandidate { jobId: string; canonicalKey: string | null; tsRank: number; titleExact: boolean; skillExact: boolean }

export function lexicalRetrieval(input: { query: string; candidates: LexicalCandidate[]; limit: number }) {
  const prov = [input];
  if (!str(input?.query) || !Array.isArray(input.candidates) || !posInt(input.limit))
    return ev("64", "unknown", "query, candidates and a positive integer limit are required (no default cap)", prov);
  const bad = input.candidates.filter((c) => !str(c?.jobId) || !num(c.tsRank) || typeof c.titleExact !== "boolean" || typeof c.skillExact !== "boolean");
  if (bad.length) return ev("64", "unknown", `${bad.length} candidates lack jobId, tsRank or exact-match flags`, [...prov, ...bad]);
  // Exact title, then exact skill, then ts_rank, then jobId: deterministic, no hidden weights.
  const ranked = [...input.candidates].sort((a, b) =>
    Number(b.titleExact) - Number(a.titleExact) || Number(b.skillExact) - Number(a.skillExact) || b.tsRank - a.tsRank || a.jobId.localeCompare(b.jobId));
  return ev("64", "present", "ranked from supplied ts_rank inputs (fixture, not a live query)", prov,
    { ranked: ranked.slice(0, input.limit), dropped: Math.max(0, ranked.length - input.limit), limit: input.limit });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 65 / 67: owner-gated retrieval and ranking

export interface VectorGate { provider?: string | null; index?: string | null; costApprovalId?: string | null; consentPolicyId?: string | null }
const missingGate = (gate: Record<string, unknown> | null | undefined, keys: string[]) => keys.filter((k) => !str(gate?.[k]));

export function vectorRetrievalGate(gate: VectorGate | null | undefined) {
  const missing = missingGate(gate as Record<string, unknown>, ["provider", "index", "costApprovalId", "consentPolicyId"]);
  if (missing.length) return ev("65", "blocked", `owner gate missing: ${missing.join(", ")}`, [gate], { enabled: false });
  return ev("65", "present", "gate fields supplied; contract only, no provider is called", [gate], { enabled: true, claim: "contract_only" });
}

export function behavioralRankingGate(gate: { consentPolicyId?: string | null; dataPolicyId?: string | null; ownerApprovalId?: string | null } | null | undefined) {
  const missing = missingGate(gate as Record<string, unknown>, ["consentPolicyId", "dataPolicyId", "ownerApprovalId"]);
  if (missing.length) return ev("67", "blocked", `consent/data approval missing: ${missing.join(", ")}`, [gate], { enabled: false });
  return ev("67", "present", "approvals supplied; no event collection, training or model exists here", [gate], { enabled: true, claim: "contract_only" });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 66: multi-retriever union with per-retriever budgets and provenance

export interface RetrieverRun {
  name: string;
  kind: "lexical" | "preference" | "semantic";
  budget: { maxCandidates: number; maxMs: number };
  elapsedMs: number;
  /** Required for semantic: the row 65 gate result. */
  gate?: Evidence | null;
  results: Array<{ jobId: string; canonicalKey: string | null; score: number }>;
}

export function unionRetrievers(runs: RetrieverRun[]) {
  const prov = [runs];
  if (!Array.isArray(runs) || runs.length === 0) return ev("66", "unknown", "no retriever runs supplied", prov);
  const retrievers: Array<{ name: string; kind: string; status: string; used: number; dropped: number }> = [];
  const union = new Map<string, { canonicalKey: string; jobIds: string[]; hits: Array<{ retriever: string; jobId: string; rank: number; score: number }> }>();
  const unknown: unknown[] = [];
  const conflicts: string[] = [];
  for (const r of runs) {
    if (!str(r?.name) || !posInt(r.budget?.maxCandidates) || !num(r.budget?.maxMs) || !num(r.elapsedMs) || !Array.isArray(r.results)) {
      retrievers.push({ name: r?.name ?? "?", kind: r?.kind, status: "unknown", used: 0, dropped: 0 }); continue;
    }
    if (r.kind === "semantic" && r.gate?.status !== "present") { retrievers.push({ name: r.name, kind: r.kind, status: "blocked", used: 0, dropped: r.results.length }); continue; }
    const used = r.results.slice(0, r.budget.maxCandidates);
    retrievers.push({ name: r.name, kind: r.kind, status: r.elapsedMs > r.budget.maxMs ? "over_time_budget" : "ok", used: used.length, dropped: r.results.length - used.length });
    used.forEach((hit, i) => {
      if (!str(hit?.canonicalKey) || !str(hit.jobId)) { unknown.push({ retriever: r.name, hit }); return; }
      const u = union.get(hit.canonicalKey) ?? { canonicalKey: hit.canonicalKey, jobIds: [], hits: [] };
      const prior = u.hits.find((h) => h.retriever === r.name);
      if (prior && prior.score !== hit.score) conflicts.push(`${r.name} scored ${hit.canonicalKey} as ${prior.score} and ${hit.score}`);
      if (!u.jobIds.includes(hit.jobId)) u.jobIds.push(hit.jobId);
      u.hits.push({ retriever: r.name, jobId: hit.jobId, rank: i + 1, score: hit.score });
      union.set(hit.canonicalKey, u);
    });
  }
  // Order = first appearance across retrievers in supplied order; scores from different retrievers are never fused.
  const value = { retrievers, candidates: Array.from(union.values()), unknown };
  if (conflicts.length) return ev("66", "conflicting", conflicts.join("; "), prov, value);
  return ev("66", "present", "union by canonical key with per-retriever provenance; no fused score", prov, value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 68: ranked snapshot record

export interface RankedSnapshotRecord {
  snapshotId: string;
  profileRevision: string;
  scoreContractVersion: string;
  builtAt: string;
  expiresAt: string;
  sourceCandidateIds: string[];
  /** null = still valid; a string = why it was invalidated. undefined is missing evidence. */
  invalidationReason: string | null;
  retry: { attempt: number; nextRetryAt: string | null };
}

export function validateSnapshotRecord(s: RankedSnapshotRecord | null | undefined) {
  const gaps = [
    !str(s?.snapshotId) && "snapshotId", !str(s?.profileRevision) && "profileRevision", !str(s?.scoreContractVersion) && "scoreContractVersion",
    !Number.isFinite(time(s?.builtAt)) && "builtAt", !Number.isFinite(time(s?.expiresAt)) && "expiresAt",
    !Array.isArray(s?.sourceCandidateIds) && "sourceCandidateIds", !(s?.invalidationReason === null || str(s?.invalidationReason)) && "invalidationReason",
    !(Number.isSafeInteger(s?.retry?.attempt) && s!.retry.attempt >= 0) && "retry.attempt",
  ].filter(Boolean);
  if (gaps.length) return ev("68", "unknown", `snapshot record missing: ${gaps.join(", ")}`, [s]);
  if (time(s!.expiresAt) <= time(s!.builtAt)) return ev("68", "conflicting", "expiresAt is not after builtAt", [s]);
  return ev("68", "present", s!.invalidationReason ? `invalidated: ${s!.invalidationReason}` : "valid snapshot record", [s], { valid: s!.invalidationReason === null });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 71: expired snapshot drop/backfill and tier continuation

export type Tier = "exact" | "nearby" | "geography_relaxed" | "occupation_relaxed";
const RELAXED: Tier[] = ["geography_relaxed", "occupation_relaxed"];

export function continueSnapshot(input: {
  snapshot: RankedSnapshotRecord;
  now: string;
  pageSize: number;
  shownIds: string[];
  tiers: Array<{ tier: Tier; ids: string[] }>;
  /** Row 49 product decision; without it relaxed tiers are blocked. */
  row49ApprovalId?: string | null;
}) {
  const prov = [input];
  const snap = validateSnapshotRecord(input?.snapshot);
  if (snap.status !== "present" || !Number.isFinite(time(input.now)) || !posInt(input.pageSize) || !Array.isArray(input.shownIds) || !Array.isArray(input.tiers))
    return ev("71", "unknown", "valid snapshot, now, pageSize, shownIds and tiers are required", prov);
  const expired = time(input.now) >= time(input.snapshot.expiresAt) || input.snapshot.invalidationReason !== null;
  const relaxOk = str(input.row49ApprovalId);
  const blockedTiers = input.tiers.filter((t) => RELAXED.includes(t.tier) && !relaxOk).map((t) => t.tier);
  const shown = new Set(input.shownIds);
  const pool = expired ? input.tiers.filter((t) => !blockedTiers.includes(t.tier)).flatMap((t) => t.ids.map((id) => ({ id, tier: t.tier })))
    : input.snapshot.sourceCandidateIds.map((id) => ({ id, tier: "snapshot" as const }));
  const next: Array<{ id: string; tier: string }> = [];
  for (const c of pool) if (!shown.has(c.id) && !next.some((n) => n.id === c.id) && next.length < input.pageSize) next.push(c);
  return ev("71", "present", expired ? "snapshot expired or invalidated: dropped and backfilled from allowed tiers" : "snapshot valid: continue in snapshot order", prov,
    { action: expired ? "drop_backfill" : "continue", next, blockedTiers: Array.from(new Set(blockedTiers)),
      relaxation: relaxOk ? "approved" : "blocked_until_row49" });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 69: pagination lifecycle evidence against one snapshot order

export interface PageVisit { step: "open" | "forward" | "back" | "deep_link"; device: "phone" | "desktop"; page: number; ids: string[]; scrollAnchorId: string | null }

export function paginationLifecycleEvidence(input: { order: string[]; pageSize: number; visits: PageVisit[] }) {
  const prov = [input];
  if (!Array.isArray(input?.order) || !posInt(input.pageSize) || !Array.isArray(input.visits)) return ev("69", "unknown", "order, pageSize and visits are required", prov);
  const problems: string[] = [];
  input.visits.forEach((v, i) => {
    const expected = input.order.slice(v.page * input.pageSize, (v.page + 1) * input.pageSize);
    if (JSON.stringify(v.ids) !== JSON.stringify(expected)) problems.push(`visit ${i} (${v.step}/${v.device} page ${v.page}) order differs`);
    if (v.scrollAnchorId !== null && !v.ids.includes(v.scrollAnchorId)) problems.push(`visit ${i} scroll anchor ${v.scrollAnchorId} not on page`);
  });
  const value = { visits: input.visits.length, problems };
  return problems.length ? ev("69", "conflicting", problems.join("; "), prov, value) : ev("69", "present", "every visit matches the snapshot order and keeps its anchor", prov, value);
}

// ---------------------------------------------------------------------------------------------------------------
// Row 73: shared cache contract (no provider, credential or activation)

export interface SharedCacheSpec {
  provider?: { name: string; shared: boolean; capabilities: { ttl: boolean; atomicSetIfAbsent: boolean } } | null;
  keyVersion?: string | null;
  keyShape?: string | null;
  ttlSeconds?: number | null;
  stampede?: "lock" | "single_flight" | "stale_while_revalidate" | null;
  invalidation?: { events: string[] } | null;
}

export function sharedCacheEvidence(spec: SharedCacheSpec | null | undefined) {
  const p = spec?.provider;
  if (!p || !str(p.name)) return ev("73", "blocked", "cache provider is an owner choice: none supplied", [spec]);
  if (!p.shared) return ev("73", "blocked", `${p.name} is not a shared cache (per-browser storage does not count)`, [spec]);
  const gaps = [
    !p.capabilities?.ttl && "provider TTL capability", !str(spec!.keyVersion) && "keyVersion", !str(spec!.keyShape) && "keyShape",
    !posInt(spec!.ttlSeconds) && "ttlSeconds", !spec!.stampede && "stampede policy",
    spec!.stampede === "lock" && !p.capabilities?.atomicSetIfAbsent && "atomic set-if-absent for lock",
    !(Array.isArray(spec!.invalidation?.events) && spec!.invalidation!.events.length) && "invalidation events",
  ].filter(Boolean);
  if (gaps.length) return ev("73", "unknown", `cache contract missing: ${gaps.join(", ")}`, [spec]);
  return ev("73", "present", "cache contract complete; nothing is provisioned or activated", [spec], { claim: "contract_only" });
}

// ---------------------------------------------------------------------------------------------------------------
// Row 74: CPU/timing budget evaluation of supplied traces (instrumentation is the backend lane)

export function cpuBudgetEvidence(trace: { traceSource: string; route: string; cpuMs: number[] } | null | undefined, budget: { budgetVersion: string; p50Ms: number; p95Ms: number } | null | undefined) {
  const prov = [trace, budget];
  if (!budget || !str(budget.budgetVersion) || !num(budget.p50Ms) || !num(budget.p95Ms) || budget.p50Ms <= 0 || budget.p95Ms <= 0)
    return ev("74", "blocked", "no caller CPU budget: no default", prov);
  if (!trace || !str(trace.traceSource) || !str(trace.route) || !Array.isArray(trace.cpuMs) || trace.cpuMs.length === 0 || trace.cpuMs.some((x) => !num(x) || x < 0))
    return ev("74", "unknown", "trace lacks traceSource, route or valid cpuMs samples", prov);
  const p50 = percentile(trace.cpuMs, 50)!, p95 = percentile(trace.cpuMs, 95)!;
  const within = p50 <= budget.p50Ms && p95 <= budget.p95Ms;
  return ev("74", "present", within ? "within CPU budget" : "over CPU budget", prov, { n: trace.cpuMs.length, p50Ms: p50, p95Ms: p95, status: within ? "within_budget" : "over_budget" });
}
