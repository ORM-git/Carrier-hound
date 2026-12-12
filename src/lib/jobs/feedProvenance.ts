/**
 * Provenance for a widened feed page.
 *
 * The ladder fills a short page by relaxing filters, which the owner asked for (11 Dec: the feed never goes
 * empty). What it must not do is look identical to an exact match: on 12 Dec a reader with the Hospitality
 * chip active got a page of Engineering cards and no notice, because the relaxed rows carried their
 * provenance in the response and nothing on screen said so.
 *
 * The server already stamps every row with `tierProvenance` ({ tier, relaxations }). This module turns that
 * into the two things a reader needs: one notice for the page, and one marker per widened card.
 */

/** The relaxation keys the ladder can apply, in its declared order (see lib/jobs/feedLadder.ts). */
export type FeedRelaxation =
  | "salary"
  | "date"
  | "work_model"
  | "job_type"
  | "seniority"
  | "category"
  | "other_countries";

export interface TierProvenance {
  tier: number;
  relaxations: string[];
}

/** How each rung reads to a person. The key names are ours; these are what the page says. */
export const FEED_RELAXATION_LABELS: Record<string, string> = {
  salary: "salary",
  date: "date posted",
  work_model: "work model",
  job_type: "job type",
  seniority: "experience level",
  category: "category",
  other_countries: "location",
};

export function relaxationLabel(key: string): string {
  return FEED_RELAXATION_LABELS[key] || key.replace(/_/g, " ");
}

/** The relaxations a single job came from, or an empty list when it is an exact match. */
export function relaxationsFor(job: { tierProvenance?: TierProvenance | null } | null | undefined): string[] {
  const relaxations = job?.tierProvenance?.relaxations;
  return Array.isArray(relaxations) ? relaxations.filter((r): r is string => typeof r === "string" && r.length > 0) : [];
}

export function isWidenedJob(job: { tierProvenance?: TierProvenance | null } | null | undefined): boolean {
  return relaxationsFor(job).length > 0;
}

/** "category", "category and work model", "category, work model and location". */
export function joinLabels(labels: string[]): string {
  if (labels.length === 0) return "";
  if (labels.length === 1) return labels[0];
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** Every rung used anywhere on this page, in the ladder's declared order, de-duplicated. */
export function relaxationsOnPage(jobs: Array<{ tierProvenance?: TierProvenance | null }>): string[] {
  const order = Object.keys(FEED_RELAXATION_LABELS);
  const seen = new Set<string>();
  for (const job of jobs) for (const r of relaxationsFor(job)) seen.add(r);
  return [...seen].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
}

export interface FeedRelaxationNotice {
  title: string;
  detail: string;
}

/**
 * The one notice a widened page shows, or null when every row on it is an exact match.
 *
 * `categoryLabel` is the label of the active category chip ("Hospitality & Food Service"), so the notice can
 * say what was asked for instead of talking about "your filters" in the abstract.
 */
export function feedRelaxationNotice(
  jobs: Array<{ tierProvenance?: TierProvenance | null }>,
  options: { categoryLabel?: string | null } = {}
): FeedRelaxationNotice | null {
  const rungs = relaxationsOnPage(jobs);
  if (rungs.length === 0) return null;

  const labels = rungs.map(relaxationLabel);
  const widened = joinLabels(labels);
  const categoryLabel = (options.categoryLabel || "").trim();

  if (categoryLabel) {
    return {
      title: `No exact ${categoryLabel} matches right now`,
      detail: `These are related roles. To fill the page the feed widened ${widened}, so the cards below are not all ${categoryLabel}.`,
    };
  }

  return {
    title: "These are related roles",
    detail: `There were not enough exact matches, so the feed widened ${widened} to fill the page.`,
  };
}

/** The marker text for one widened card: what it is, and why it is here. */
export function widenedCardMarker(job: { tierProvenance?: TierProvenance | null }): { label: string; title: string } | null {
  const rungs = relaxationsFor(job);
  if (rungs.length === 0) return null;
  const widened = joinLabels(rungs.map(relaxationLabel));
  return {
    label: `Related · ${widened}`,
    title: `Shown because the feed widened ${widened} to fill the page. This is not an exact match.`,
  };
}

/**
 * The client's own fallback: when the exact title-match pool comes back empty, service.ts re-queries by the
 * reader's saved categories and those rows stand in for the list. They carry no per-row provenance, so the
 * reason has to come from the result. Same vocabulary as the ladder's, because it is the same event to a reader.
 */
export interface SavedCategoriesFallback {
  kind: "saved_categories";
  categories: string[];
}

function categoriesLabel(categories: string[]): string {
  const cleaned = categories.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim());
  return joinLabels(cleaned);
}

export function savedCategoriesNotice(
  fallback: SavedCategoriesFallback | null | undefined,
  options: { categoryLabel?: string | null } = {}
): FeedRelaxationNotice | null {
  if (!fallback || fallback.kind !== "saved_categories") return null;
  const roles = categoriesLabel(fallback.categories) || "your saved categories";
  const categoryLabel = (options.categoryLabel || "").trim();
  if (categoryLabel) {
    return {
      title: `No exact ${categoryLabel} matches right now`,
      detail: `Showing roles from your saved categories (${roles}) instead, so the page is not empty.`,
    };
  }
  return {
    title: "Showing roles from your saved categories",
    detail: `There were not enough exact matches, so the list falls back to ${roles}.`,
  };
}

export function savedCategoriesCardMarker(
  fallback: SavedCategoriesFallback | null | undefined
): { label: string; title: string } | null {
  if (!fallback || fallback.kind !== "saved_categories") return null;
  const roles = categoriesLabel(fallback.categories) || "your saved categories";
  return {
    label: `Related · saved ${roles}`,
    title: `Shown because the exact matches ran out and the list fell back to your saved categories (${roles}). This is not an exact match.`,
  };
}
