/**
 * Multi-retriever union contract (checklist row 66, offline half). Pure and UNWIRED: nothing imports it; it runs no
 * retriever, query, embedding or event pipeline. It defines the retriever result schema, independent per-retriever
 * budgets and a declared, input-order-independent canonical union, over FIXTURE inputs only.
 * Differs from #935 unionRetrievers (budget truncation, first-appearance order); reconcile before both merge.
 * Every output is contract_only and fixture-derived: no recall, relevance or quality claim.
 * See docs/proposed/multi_retriever_union_schema.md.
 */

export const CONTRACT_VERSION = "multi-retriever-union-v1";
export const CLAIM = "contract_only" as const;
export const EVIDENCE_BASIS = "fixture-derived" as const;

export const KINDS = ["lexical", "semantic", "preference", "behavior"] as const;
export type RetrieverKind = (typeof KINDS)[number];

/** Kinds with no product implementation today. Behavior fixtures are schema proof only and never enter the union. */
export const ABSENT_IN_PRODUCT: Partial<Record<RetrieverKind, string>> = {
  semantic: "no semantic provider, index or cost approval (row 65 owner gate)",
  behavior: "no behavior events or consent policy (row 67 owner gate)",
};
const SCHEMA_ONLY: ReadonlySet<RetrieverKind> = new Set<RetrieverKind>(["behavior"]);

export interface RetrieverResult {
  retrieverId: string;
  kind: RetrieverKind;
  /** Ranked best-first. Scores are per-retriever and never compared or fused across retrievers. */
  results: Array<{ canonicalJobId: string; score: number }>;
  budget: { requested: number; used: number };
  /** Only fixture inputs are accepted by this contract. */
  evidenceBasis: "fixture";
}

export interface ProvenanceHit { retrieverId: string; kind: RetrieverKind; rank: number; score: number }
export interface UnionEntry { canonicalJobId: string; bestRank: number; provenance: ProvenanceHit[] }
export type KindStatus = "present" | "absent" | "absent_in_product";

/**
 * Declared merge rule (this contract's own): order by
 *   1. bestRank ascending (the best rank any accepted retriever gave the job),
 *   2. number of contributing retrievers descending,
 *   3. canonicalJobId ascending (code-point order).
 * Scores are not used. Retriever input order and duplicate-free result order across retrievers do not matter.
 */
export const MERGE_RULE = "best_rank_then_retriever_count_then_job_id" as const;

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function rejectReason(r: RetrieverResult, dupIds: Set<string>): string | null {
  if (!str(r?.retrieverId)) return "retrieverId missing";
  if (dupIds.has(r.retrieverId)) return "retrieverId supplied more than once; every copy rejected";
  if (!KINDS.includes(r.kind)) return `unknown kind ${String(r.kind)}`;
  if (r.evidenceBasis !== "fixture") return "only fixture inputs are accepted by this contract";
  const { requested, used } = r.budget ?? ({} as RetrieverResult["budget"]);
  if (!(Number.isSafeInteger(requested) && requested >= 0)) return "budget.requested must be a non-negative integer";
  if (!Array.isArray(r.results)) return "results missing";
  if (used !== r.results.length) return `budget.used (${String(used)}) does not equal the ${r.results.length} results returned`;
  if (r.results.length > requested) return `over budget: ${r.results.length} results for a budget of ${requested}`;
  if (r.results.some((h) => !str(h?.canonicalJobId) || typeof h.score !== "number" || !Number.isFinite(h.score))) return "a result lacks a canonicalJobId or a finite score";
  if (new Set(r.results.map((h) => h.canonicalJobId)).size !== r.results.length) return "duplicate canonicalJobId within one retriever";
  return null;
}

export function unionRetrieverResults(inputs: RetrieverResult[]) {
  const all = Array.isArray(inputs) ? inputs : [];
  const seen = new Set<string>(), dupIds = new Set<string>();
  for (const r of all) if (str(r?.retrieverId)) (seen.has(r.retrieverId) ? dupIds : seen).add(r.retrieverId);

  // Each retriever is validated against its own budget only; nothing it returns counts against another.
  const rejected: Array<{ retrieverId: string | null; reason: string }> = [];
  const accepted: RetrieverResult[] = [];
  for (const r of all) {
    const reason = rejectReason(r, dupIds);
    if (reason) rejected.push({ retrieverId: str(r?.retrieverId) ? r.retrieverId : null, reason });
    else accepted.push(r);
  }
  rejected.sort((a, b) => cmp(a.retrieverId ?? "", b.retrieverId ?? "") || cmp(a.reason, b.reason));

  const byJob = new Map<string, ProvenanceHit[]>();
  for (const r of accepted) {
    if (SCHEMA_ONLY.has(r.kind)) continue;
    r.results.forEach((h, i) => byJob.set(h.canonicalJobId, [...(byJob.get(h.canonicalJobId) ?? []), { retrieverId: r.retrieverId, kind: r.kind, rank: i + 1, score: h.score }]));
  }
  const union: UnionEntry[] = Array.from(byJob, ([canonicalJobId, hits]) => ({
    canonicalJobId,
    bestRank: Math.min(...hits.map((h) => h.rank)),
    provenance: hits.sort((a, b) => cmp(a.retrieverId, b.retrieverId)),
  })).sort((a, b) => a.bestRank - b.bestRank || b.provenance.length - a.provenance.length || cmp(a.canonicalJobId, b.canonicalJobId));

  const kinds = Object.fromEntries(KINDS.map((kind) => {
    const ofKind = accepted.filter((r) => r.kind === kind).map((r) => r.retrieverId).sort(cmp);
    const withResults = accepted.filter((r) => r.kind === kind && r.results.length > 0);
    let status: KindStatus, reason: string;
    if (SCHEMA_ONLY.has(kind)) { status = "absent_in_product"; reason = `${ABSENT_IN_PRODUCT[kind]}; ${ofKind.length ? "fixture accepted as schema proof only, excluded from the union" : "no fixture supplied"}`; }
    else if (!ofKind.length) { status = "absent"; reason = rejected.length && all.some((r) => r?.kind === kind) ? "every retriever of this kind was rejected" : "no retriever of this kind supplied"; }
    else if (!withResults.length) { status = "absent"; reason = "accepted retriever(s) returned no results"; }
    else { status = "present"; reason = `${withResults.length} retriever(s) with results`; }
    return [kind, { status, reason, retrievers: ofKind, ...(ABSENT_IN_PRODUCT[kind] && !SCHEMA_ONLY.has(kind) ? { productStatus: "absent_in_product", productReason: ABSENT_IN_PRODUCT[kind] } : {}) }];
  })) as Record<RetrieverKind, { status: KindStatus; reason: string; retrievers: string[]; productStatus?: string; productReason?: string }>;

  return { contractVersion: CONTRACT_VERSION, row: "66", claim: CLAIM, evidenceBasis: EVIDENCE_BASIS, mergeRule: MERGE_RULE, union, kinds, rejected };
}

/** Structural check any consumer can run: every entry must carry provenance consistent with its rank. */
export function validateUnion(out: ReturnType<typeof unionRetrieverResults>): string[] {
  const errors: string[] = [];
  for (const e of out?.union ?? []) {
    if (!Array.isArray(e.provenance) || e.provenance.length === 0) { errors.push(`${e.canonicalJobId}: no provenance`); continue; }
    if (e.bestRank !== Math.min(...e.provenance.map((p) => p.rank))) errors.push(`${e.canonicalJobId}: bestRank does not match provenance`);
  }
  return errors;
}

/** Row 66 verification matrix entry. Never closed here. */
export const ROW66_MATRIX = {
  row: "66",
  closeout: "Partial",
  provenOffline: ["retriever result schema incl. declared-but-absent behavior kind", "independent per-retriever budgets; over-budget results rejected",
    "dedupe by canonical job id with per-retriever provenance", "declared, input-order-independent merge rule", "absent kinds flagged, never fabricated"],
  ownerGates: ["real lexical and preference retriever implementations", "route wiring (backend lane; recommendations.ts untouched)",
    "semantic provider choice and cost (row 65)", "behavior events and consent (row 67)", "live recall measurement on judged data (rows 61/62)"],
  claim: CLAIM,
  evidenceBasis: EVIDENCE_BASIS,
} as const;
