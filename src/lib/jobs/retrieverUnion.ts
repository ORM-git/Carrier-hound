/**
 * Row 66: multi-retriever union for GET /api/jobs/search, behind SEARCH_RETRIEVER_UNION_ENABLED (server, strict
 * "true", default OFF).
 *
 * When the main (indexed lexical) retriever finds fewer than a page on page 1 of a keyword-only, multi-word search,
 * a bounded fallback retriever (title matches ANY query word, same visibility/active filters, same sort, LIMIT cap+1)
 * runs once and its rows are merged in:
 *   - duplicates dropped by canonical job id (the jobs.id the API returns);
 *   - one stable order, rule "retriever_priority_then_rank": every lexical row first in its own order, then fallback
 *     rows in theirs (rank = position in that retriever's list). Input order of the runs does not matter;
 *   - total capped at pageSize;
 *   - every entry keeps the retrievers that returned it (evidence), logged as SEARCH_RETRIEVER_UNION.
 * A failed retriever contributes nothing and never turns into an error: the other retriever's rows stand.
 * No new dataset, no semantic or vector retrieval (rows 65/67 are owner-gated). PR #983's offline contract is not
 * imported; this is the wired half.
 */
import { isFlagEnabled } from "@/lib/flags/flags";
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

export const RETRIEVER_UNION_FLAG = "SEARCH_RETRIEVER_UNION_ENABLED";
export const RETRIEVER_UNION_VERSION = "retriever-union-v1";
export const MERGE_RULE = "retriever_priority_then_rank";
export const MAX_FALLBACK_WORDS = 5;

export type RetrieverId = "lexical" | "fallback_title_any_word";
/** Declared priority: lower first. The merge never depends on the order runs are passed in. */
export const RETRIEVER_PRIORITY: Record<RetrieverId, number> = { lexical: 0, fallback_title_any_word: 1 };

export interface RetrieverRun<R> { id: RetrieverId; rows: R[] | null; error?: string }
export interface UnionEntry<R> { row: R; canonicalId: string; retrievers: RetrieverId[] }
export interface RetrieverEvidence { retriever: RetrieverId; status: "ok" | "failed"; returned: number; reason?: string }

const canonicalId = (r: { id?: unknown }) => (typeof r?.id === "string" || typeof r?.id === "number" ? String(r.id) : "");

/** Pure union: dedupe by canonical id, stable priority-then-rank order, cap. Failed runs contribute nothing. */
export function unionRetrievers<R extends { id?: unknown }>(runs: RetrieverRun<R>[], cap: number): { entries: UnionEntry<R>[]; evidence: RetrieverEvidence[] } {
  const ordered = [...runs].sort((a, b) => RETRIEVER_PRIORITY[a.id] - RETRIEVER_PRIORITY[b.id]);
  const byId = new Map<string, UnionEntry<R>>();
  const entries: UnionEntry<R>[] = [];
  const evidence: RetrieverEvidence[] = [];
  for (const run of ordered) {
    if (!Array.isArray(run.rows)) {
      evidence.push({ retriever: run.id, status: "failed", returned: 0, reason: run.error ?? "no rows" });
      continue;
    }
    evidence.push({ retriever: run.id, status: "ok", returned: run.rows.length });
    for (const row of run.rows) {
      const id = canonicalId(row);
      if (!id) continue; // a row without an id cannot be deduped: never shown through the union
      const seen = byId.get(id);
      if (seen) { if (!seen.retrievers.includes(run.id)) seen.retrievers.push(run.id); continue; }
      const e = { row, canonicalId: id, retrievers: [run.id] };
      byId.set(id, e);
      entries.push(e);
    }
  }
  return { entries: entries.slice(0, Math.max(0, Math.floor(cap))), evidence };
}

// Keys that may be present for a "keyword-only" search; any other non-empty filter disables the union, because the
// fallback query applies only the base visibility/active filters.
const KEYWORD_ONLY_KEYS = new Set(["q", "search", "page", "pageSize", "sortBy", "currency"]);

export interface UnionGateInput {
  searchParams: URLSearchParams; cleanQuery: string; page: number; cursorParam: string; pageSize: number;
  hasServiceKey: boolean; isEligibilityFilterActive: boolean; primaryCount: number;
}
/** Null when the union may run, else the reason it is skipped. */
export function unionSkipReason(g: UnionGateInput): string | null {
  if (!g.hasServiceKey) return "no service key";
  if (g.page !== 1 || g.cursorParam) return "not page 1";
  if (g.isEligibilityFilterActive) return "eligibility filter active";
  if (g.primaryCount >= g.pageSize) return "primary filled the page";
  if (fallbackWords(g.cleanQuery).length < 2) return "fewer than two query words";
  for (const [k, v] of Array.from(g.searchParams.entries())) {
    if (!KEYWORD_ONLY_KEYS.has(k) && v.trim() !== "" && v.trim().toLowerCase() !== "all") return `filter ${k} active`;
  }
  return null;
}

/**
 * Query words for the fallback (already sanitised by the route), deduped, at most MAX_FALLBACK_WORDS.
 * Words under 3 characters are dropped: '%go%' yields no trigram, so the title trigram index could not serve it.
 */
export function fallbackWords(cleanQuery: string): string[] {
  return Array.from(new Set(cleanQuery.toLowerCase().split(/\s+/).filter((w) => w.length >= 3))).slice(0, MAX_FALLBACK_WORDS);
}

/** PostgREST or() clause for the fallback: title ILIKE any word (served by the title trigram GIN index). */
export function fallbackTitleClause(words: string[]): string {
  return words.map((w) => `title.ilike.%${w}%`).join(",");
}

export interface MaybeUnionArgs<R> extends Omit<UnionGateInput, "primaryCount"> {
  env: (name: string) => string | undefined;
  rows: R[];
  client: any;
  table: string;
  selectColumns: string;
  sortByMatch: boolean;
  log?: { info: (m: string, c?: Record<string, unknown>) => void; warn: (m: string, c?: Record<string, unknown>) => void };
}

/**
 * Route hook. Returns null (route keeps its rows untouched) when OFF, gated out, or nothing was added.
 * Otherwise the merged rows. Never throws.
 */
export async function maybeUnionFallback<R extends { id?: unknown }>(a: MaybeUnionArgs<R>): Promise<{ rows: R[]; added: number } | null> {
  if (a.env(RETRIEVER_UNION_FLAG) !== "true") return null;
  try {
    const skip = unionSkipReason({ ...a, primaryCount: a.rows.length });
    if (skip) return null;
    let fallback: RetrieverRun<R>;
    try {
      let q = a.client.from(a.table).select(a.selectColumns).or(VISIBLE_SOURCE_FILTER).eq("is_active", true).eq("status", "active")
        .or(fallbackTitleClause(fallbackWords(a.cleanQuery)));
      if (a.sortByMatch) q = q.order("verified", { ascending: false });
      const res = await q.order("posted_at", { ascending: false, nullsFirst: false }).order("id", { ascending: false }).limit(a.pageSize + 1);
      fallback = res?.error ? { id: "fallback_title_any_word", rows: null, error: String(res.error.code ?? "query error") } : { id: "fallback_title_any_word", rows: res?.data ?? [] };
    } catch (e: any) {
      fallback = { id: "fallback_title_any_word", rows: null, error: String(e?.name ?? "error") };
    }
    const { entries, evidence } = unionRetrievers<R>([{ id: "lexical", rows: a.rows }, fallback], a.pageSize);
    const added = entries.length - a.rows.length;
    a.log?.info("SEARCH_RETRIEVER_UNION", {
      event: "SEARCH_RETRIEVER_UNION", version: RETRIEVER_UNION_VERSION, mergeRule: MERGE_RULE, evidence, added,
      provenance: entries.map((e) => ({ id: e.canonicalId, retrievers: e.retrievers })),
    });
    if (added <= 0) return null;
    return { rows: entries.map((e) => e.row), added };
  } catch (e: any) {
    a.log?.warn("SEARCH_RETRIEVER_UNION skipped", { error: String(e?.message ?? e) });
    return null;
  }
}
