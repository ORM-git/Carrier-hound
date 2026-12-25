/**
 * The search-term predicate, in ONE place (25 Dec 2026).
 *
 * WHY. The recommended route answered a reader who typed something from four different reads - the pool, the cheap
 * recent read, the country-bounded last resort and the deadline fallback - and only the pool carried the term. The
 * other three carried source, status, country and category and silently dropped the word the reader typed. Measured in
 * the route harness: a search for "Nurse" that outran its budget was answered with the newest rows in the corpus, so the
 * page said the corpus has no nurses and handed the reader a warehouse job. That is the same class as every other
 * defect this route has had: a filter written and never read back on the degraded path.
 *
 * The shapes below are the ones step 13 of the recommended route has always emitted, moved here verbatim so the pool
 * and the degraded reads cannot drift:
 *
 *   no service key  -> title only, as `.ilike("title", pattern)`
 *   service key     -> `.or(title, company)` for Free, and `title, company, description` for the Pro second query
 *
 * `withDescription` is the Pro pool's BOUNDED SECOND query (DESCRIPTION_SEARCH_BUDGET_MS) and nothing else. A degraded
 * read never asks for it: description is the unindexed arm, and the whole point of the cheap read is that it is cheap.
 * A degraded page may therefore be SHORTER than the full match set. A wrong row is still not acceptable, and a row that
 * does not contain the term is the wrong row.
 */
import { sanitizeSearchQuery } from "@/lib/jobs/searchFilters";

export type SearchTermClauseOptions = {
  hasServiceKey: boolean;
  isPro: boolean;
  /** The Pro pool's bounded description query only. Never a degraded read. */
  withDescription?: boolean;
};

/** The term as every read uses it: sanitized, trimmed, and empty when the reader typed nothing. */
export function searchTermOf(raw: string | null | undefined): string {
  return sanitizeSearchQuery(raw || "").trim();
}

/**
 * The PostgREST predicate for the term, or null when there is no term.
 *
 * Company matching is paid-only (it unmasks a locked employer) and description matching is the identity oracle the
 * privacy matrix forbids for non-Pro, which is why the shape is decided here rather than at each call site.
 */
export function searchTermOrClause(term: string, opts: Omit<SearchTermClauseOptions, "withDescription"> & { withDescription?: boolean }): string | null {
  if (!term) return null;
  const title = `title.ilike.%${term}%`;
  if (!opts.hasServiceKey) return title;
  if (!opts.isPro) return title;
  const company = `company.ilike.%${term}%`;
  return opts.withDescription ? `${title},${company},description.ilike.%${term}%` : `${title},${company}`;
}

/**
 * Apply the term to a query. The no-service-key form is `.ilike("title", ...)` rather than a one-clause `.or(...)`,
 * because that is the exact request this route has always sent on the view; a different spelling of the same predicate
 * is a different query and this module exists to keep the queries identical, not to tidy them.
 */
export function applySearchTermClause(query: any, term: string, opts: SearchTermClauseOptions): any {
  if (!term) return query;
  if (!opts.hasServiceKey) return query.ilike("title", `%${term}%`);
  const clause = searchTermOrClause(term, opts);
  return clause ? query.or(clause) : query;
}
