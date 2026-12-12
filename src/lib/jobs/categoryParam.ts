/**
 * One place that turns the category the UI sends into the value the query uses.
 *
 * The chip labelled "Marketing & Growth" arrives as `marketing-and-growth`; the taxonomy's slug is `marketing`. Before
 * this, an unrecognised value fell through to `category ILIKE '%value%' OR title ILIKE '%value%'`, which is both the
 * silent-empty answer ("no jobs" for a real category) and the expensive plan (98% of the rows walked are discarded, and
 * the wildcard cannot use an index).
 *
 * Special keys are not categories: they are filters the routes implement themselves (trending, tech, internships,
 * remote, fresher). They keep their own branches.
 */
import { expandCategoryFilter, resolveCategorySlug } from "@/lib/taxonomy";

export const SPECIAL_CATEGORY_KEYS = new Set(["trending", "tech", "internships", "remote", "fresher"]);

export type CategoryParamResolution =
  | { kind: "all"; key: "" }
  | { kind: "special"; key: string }
  | { kind: "resolved"; key: string; values: string[] }
  | { kind: "unknown"; key: string; raw: string };

export function resolveCategoryParam(raw: string | null | undefined): CategoryParamResolution {
  const value = (raw || "").trim();
  const key = value.toLowerCase();
  if (!key || key === "all") return { kind: "all", key: "" };
  if (SPECIAL_CATEGORY_KEYS.has(key)) return { kind: "special", key };
  const slug = resolveCategorySlug(value);
  if (!slug) return { kind: "unknown", key, raw: value };
  return { kind: "resolved", key: slug, values: expandCategoryFilter([slug]) };
}

/** The body an unknown category answers with: never an empty 200 that reads as "no jobs match". */
export const UNKNOWN_CATEGORY_ERROR = {
  code: "UNKNOWN_CATEGORY",
  error: "Unknown category",
} as const;
