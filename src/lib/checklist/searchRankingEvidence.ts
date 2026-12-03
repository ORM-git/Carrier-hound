/**
 * Search ranking evidence (checklist rows 63 and 64). Pure and UNWIRED: nothing imports it; it opens no database
 * connection. It holds the SQL the LOCAL throwaway test database (PGlite) runs, the declared search_vector shape,
 * and an ordering comparison that reports differences only. An ordering difference is never a quality verdict:
 * that needs judged data (rows 61/62, docs/proposed/retrieval_evidence_schema.md, #974). Local plans and fixture
 * orderings never show production index usage or production ranking. See docs/proposed/search_ranking_schema.md.
 */
import { SEARCH_FTS_CONFIG } from "@/lib/jobs/searchFts";

export const CONTRACT_VERSION = "search-ranking-evidence-v1";
export const LABEL = "ordering_difference_only" as const;
export const NO_QUALITY_REASON = "ordering differences are not relevance judgments; better or worse needs judged data (rows 61/62, #974)";

/**
 * Shape declared by supabase/migrations/20261001_filter_upgrades.sql (the only search_vector DDL in the repo): a
 * GENERATED column. This is NOT the prod shape. Prod (owner-reported) has a plain tsvector column filled by trigger
 * trg_jobs_search_vector_update (20261201a) with GIN jobs_search_vector_idx (20261201c); that DDL is not in the repo,
 * so the prod shape and the trigger's tsvector expression are unverified here.
 */
export const DECLARED_SHAPE = {
  migration: "supabase/migrations/20261001_filter_upgrades.sql",
  column: "search_vector",
  type: "tsvector",
  generated: true,
  config: SEARCH_FTS_CONFIG,
  weights: { title: "A", company: "B", description: "C" },
  index: { name: "jobs_search_vector_idx", method: "gin" },
} as const;

// ---------------------------------------------------------------------------------------------------------------
// Orderings, mirroring the route's predicate (searchFts.ftsOrClause) and ORDER BY. Local test DB only.

const LEGACY_FIELDS = ["title", "company", "location", "category", "description"];
const ACTIVE = "is_active = true AND status = 'active'";
const RECENCY = "posted_at DESC NULLS LAST, id DESC";
export type OrderingKind = "legacy_ilike_recency" | "route_fts_or_ilike_recency" | "ts_rank";

/** Same word split as ftsOrClause: whitespace-collapsed, words under 2 chars dropped, single word = whole string. */
function legacyPredicate(q: string, params: string[]): string {
  const parts = q.split(" ").filter((p) => p.length >= 2);
  const words = parts.length > 1 ? parts : [q];
  return words.map((w) => {
    params.push(`%${w}%`);
    return `(${LEGACY_FIELDS.map((f) => `${f} ILIKE $${params.length}`).join(" OR ")})`;
  }).join(" AND ");
}

export function orderingSql(kind: OrderingKind, query: string): { text: string; params: string[] } {
  const q = query.trim().replace(/\s+/g, " ");
  if (kind === "legacy_ilike_recency") {
    const params: string[] = [];
    return { text: `SELECT id FROM public.jobs WHERE (${legacyPredicate(q, params)}) AND ${ACTIVE} ORDER BY ${RECENCY}`, params };
  }
  const params = [q];
  const fts = `search_vector @@ websearch_to_tsquery('${SEARCH_FTS_CONFIG}', $1)`;
  const legacy = legacyPredicate(q, params);
  const where = `WHERE (${fts} OR (${legacy})) AND ${ACTIVE}`;
  if (kind === "route_fts_or_ilike_recency") return { text: `SELECT id FROM public.jobs ${where} ORDER BY ${RECENCY}`, params };
  return { text: `SELECT id FROM public.jobs ${where} ORDER BY ts_rank(search_vector, websearch_to_tsquery('${SEARCH_FTS_CONFIG}', $1)) DESC, ${RECENCY}`, params };
}

// ---------------------------------------------------------------------------------------------------------------
// Comparison: names every row that moved, entered or left. No quality word in any output.

export interface Ordering { name: string; ids: string[] }

export function compareOrderings(a: Ordering, b: Ordering, titles: Record<string, string>) {
  const pos = (o: Ordering) => new Map(o.ids.map((id, i) => [id, i + 1]));
  const pa = pos(a), pb = pos(b);
  const row = (id: string) => ({ id, title: titles[id] ?? null, [a.name]: pa.get(id) ?? null, [b.name]: pb.get(id) ?? null });
  const moved = a.ids.filter((id) => pb.has(id) && pb.get(id) !== pa.get(id)).map(row);
  const onlyInA = a.ids.filter((id) => !pb.has(id)).map(row);
  const onlyInB = b.ids.filter((id) => !pa.has(id)).map(row);
  const same = !moved.length && !onlyInA.length && !onlyInB.length;
  return {
    contractVersion: CONTRACT_VERSION,
    label: LABEL,
    reason: NO_QUALITY_REASON,
    state: same ? "identical" as const : "differs" as const,
    orderings: { [a.name]: a.ids, [b.name]: b.ids },
    moved,
    [`only_in_${a.name}`]: onlyInA,
    [`only_in_${b.name}`]: onlyInB,
  };
}

/** Rows 63/64 verification matrix. Neither row is closed here. */
export const SEARCH_RANKING_MATRIX = [
  {
    row: "63",
    closeout: "Partial",
    provenLocally: ["local schema built from the old 20261001 GENERATED-column DDL matches that declaration and its GIN index", "the staged EXPLAIN text parses and can use the index on the local test database"],
    ownerGates: ["owner-run read-only EXPLAIN on prod (docs/proposed/search_ranking_schema.md)",
      "prod shape differs and is unverified: plain tsvector + trigger trg_jobs_search_vector_update (20261201a) + GIN (20261201c); that DDL is not in the repo"],
    claim: "local_only",
  },
  {
    row: "64",
    closeout: "Blocked",
    provenLocally: ["ts_rank vs current route ordering over fixtures, every moved row named", "legacy ilike vs route membership over fixtures"],
    ownerGates: ["route switch to ts_rank by the search-route owners and the owner", "judged relevance data to say whether an ordering is better (rows 61/62, #974)"],
    claim: "local_only",
  },
] as const;
