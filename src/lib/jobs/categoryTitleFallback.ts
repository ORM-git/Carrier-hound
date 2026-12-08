// Category filter for the v2 categories that still lean on a title fallback until the category backfill has run.
// The fallback matches WHOLE WORDS only (PostgREST imatch with \y word boundaries), so "Preconstruction" no longer
// matches "construction". Once the backfill has run, set CATEGORY_TITLE_FALLBACK_ENABLED to false: the filter then
// becomes category = <slug> only (index friendly, exact totals). One place, used by the search, recommended,
// service and capture filters so list and count always agree. Not an env flag: no new runtime switch.
export const CATEGORY_TITLE_FALLBACK_ENABLED = true;

export const CATEGORY_TITLE_FALLBACK_TERMS: Record<string, string[]> = {
  education: ["education", "teacher", "teaching"],
  logistics: ["logistics", "warehouse", "supply chain"],
  "construction-trades": ["construction", "electrician", "plumber"],
  hospitality: ["hospitality", "hotel", "restaurant"],
  retail: ["retail", "cashier", "store manager"],
};

/** The or() clause string, or null when the slug has no fallback or the fallback is off (caller then uses eq). */
export function categoryFallbackOrClause(slug: string, enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED): string | null {
  const terms = CATEGORY_TITLE_FALLBACK_TERMS[slug];
  if (!terms || !enabled) return null;
  return [`category.eq.${slug}`, ...terms.map((t) => `title.imatch.\\y${t}\\y`)].join(",");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyCategoryFallback(query: any, slug: string, enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED): any {
  const clause = categoryFallbackOrClause(slug, enabled);
  return clause ? query.or(clause) : query.eq("category", slug);
}
