/**
 * What "Other" means as a filter.
 *
 * Owner report, 12 Dec: Other held exactly one job. It was written as `category = 'other'`, a single column value,
 * when it is supposed to be the remainder - the place a row lands when no other option represents it. The rows that
 * need it are the ones the list cannot represent: a null category, an empty one, a value the taxonomy gained before
 * the list did.
 *
 * So the clause is a union: `category is null` OR `category not in (<the represented set>)`. PostgREST's `not.in`
 * already matches an empty string and any other value outside the set; `is.null` is needed because SQL's NOT IN is
 * null-propagating and would drop those rows silently.
 *
 * With no represented set (the catalog could not be read) the caller keeps the old exact match rather than returning
 * the whole corpus as "Other".
 */
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";

/**
 * Every value a surface can represent: each canonical slug and its aliases, which is the set the category filter
 * resolves. Used as the default remainder set so a request does not need a second query to know it. A value outside
 * this set - a misspelling, a value the ingest invents, a null - is exactly what Other is for.
 */
export const REPRESENTED_CATEGORY_VALUES: readonly string[] = Array.from(
  new Set(
    CANONICAL_CATEGORIES.flatMap((c) => [c.slug, ...c.aliases]).map((v) => v.trim().toLowerCase()).filter(Boolean),
  ),
);

export function otherCategoryClause(represented: readonly string[] | null | undefined): string | null {
  const ids = Array.from(
    new Set(
      (represented && represented.length ? represented : REPRESENTED_CATEGORY_VALUES)
        .map((v) => (v || "").trim().toLowerCase())
        .filter((v) => v && v !== "other" && /^[a-z0-9][a-z0-9_-]*$/.test(v)),
    ),
  );
  if (!ids.length) return null;
  return `category.is.null,category.not.in.(${ids.join(",")})`;
}
