/**
 * The category list, built from the data rather than from a hand-kept array.
 *
 * Owner report, 12 Dec: the desktop drawer offered 18 categories and none of them was Data, while the feed's own top
 * card (Lingaro's BI Full Stack Developer) was tagged Data. Searching the drawer for "data" returned "No matching job
 * functions." The phone panel had a different 18 - the two surfaces had drifted apart - so a job could be tagged with
 * a category no surface could select.
 *
 * The rule from here: a category exists if the data says it exists, and its name is the name the data side gives it.
 * Both surfaces read one list built this way, so they cannot drift again.
 *
 * - The id is the value ingestion writes into `jobs_public.category` ("data", "ai", "engineering"), because that is
 *   what the filter has to match.
 * - The label comes from the taxonomy, resolved from that same value ("data" -> "Data & Analytics"). A value the
 *   taxonomy does not know still gets an option, with a readable label, rather than disappearing from the list.
 * - Only categories that actually have jobs appear. A category with nothing behind it is a dead end, and the owner
 *   has said plainly that a dead end is worse than a widened list.
 * - "Other" is always present, last, and is its own category in the data. Because the list is derived from the data,
 *   a category cannot be unrepresentable in the first place; the Other bucket is for rows the ingest itself tagged
 *   "other", not for a list that forgot them.
 */
import { CANONICAL_CATEGORIES, resolveCategorySlug } from "@/lib/taxonomy";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";

export type CategoryOption = { id: string; label: string; count: number };

const OTHER = "other";

/**
 * The name for a category value, resolved from the value itself.
 *
 * The owner settled the chip wording on 5 Dec ("Engineering & Software", not the taxonomy's "Software
 * Development"), so a value with a settled label keeps it - that decision is his, not this list's. A value the UI has
 * never labelled (Data today) gets the taxonomy's own name, which is the point: the data can introduce a category
 * without anyone hand-editing an array. A value neither knows still gets a readable option instead of vanishing.
 */
export function categoryLabel(id: string): string {
  const settled = jobFunctionLabel(id);
  if (settled && settled !== id) return settled;
  const canonical = resolveCategorySlug(id);
  if (canonical) {
    const name = CANONICAL_CATEGORIES.find((c) => c.slug === canonical)?.name;
    if (name) return name;
  }
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}

/**
 * Built from counts keyed by the value ingestion writes (`{ data: 221, engineering: 2249, ... }`), which is exactly
 * what a `group by category` over the same filtered set returns - so the list and the results agree by construction.
 */
export function buildCategoryCatalog(counts: Readonly<Record<string, number>>): CategoryOption[] {
  const options: CategoryOption[] = [];
  for (const [rawId, rawCount] of Object.entries(counts || {})) {
    const id = (rawId || "").trim().toLowerCase();
    const count = Number(rawCount) || 0;
    if (!id || count <= 0 || id === OTHER) continue;
    options.push({ id, label: categoryLabel(id), count });
  }
  options.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  const otherCount = Number(counts?.[OTHER]) || 0;
  // Other is always offered: it is the one bucket that can never be a dead end, and the filter treats it as the
  // remainder when the drawer cannot represent a value.
  options.push({ id: OTHER, label: "Other", count: otherCount });
  return options;
}

/**
 * The filter value for Other: its own category, or any category the list does not represent. Derived from the same
 * catalog the reader is looking at, so a row can never be unreachable by every option.
 */
export function otherCategoryIds(catalog: readonly CategoryOption[], known: readonly string[]): string[] {
  const represented = new Set(catalog.map((o) => o.id).filter((id) => id !== OTHER));
  return [OTHER, ...known.map((k) => (k || "").trim().toLowerCase()).filter((k) => k && !represented.has(k) && k !== OTHER)];
}
