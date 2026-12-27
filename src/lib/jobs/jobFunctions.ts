/**
 * Canonical Job Function picker data (owner, 5 Dec): ONE taxonomy shared by the filter bar popover,
 * the All Filters drawer, the Active row chips and the drawer chips, so every surface shows and
 * submits the same values. Built from the onboarding taxonomy (src/data/onboardingCategories.ts),
 * which mirrors the reference layout (category -> grouped sub-role pills).
 *
 * Honesty rule: a role pill is offered only when its subgroup maps to a job `category` id the
 * /api/jobs/search category predicate actually resolves (special-cased slug or an id ingestion
 * writes). The filter operates at category granularity, the same mapping saved priorities already
 * use for ranking (src/lib/onboarding/roleCategories.ts); subgroups with no resolvable id are in
 * UNMAPPED_JOB_FUNCTION_GROUPS and deliberately not rendered.
 */
import { ONBOARDING_CATEGORIES } from "@/data/onboardingCategories";
import { categoryDisplayName, resolveCategorySlug } from "@/lib/taxonomy";

/** Subgroup name -> job `category` id the search API resolves. */
const SUBGROUP_FILTER_VALUE: Record<string, string> = {
  // Software/Internet/AI
  "Software Engineering": "engineering",
  "AI & Data Science": "ai",
  "Architecture & Security": "engineering",
  // Marketing
  "Growth & Digital Marketing": "marketing",
  "Brand & Content": "marketing",
  "Product Marketing": "marketing",
  // Finance
  "Accounting & Audit": "finance",
  "Corporate Finance & Analysis": "finance",
  // Product
  "Product Management": "product",
  "Design & UX": "design",
  // Healthcare
  "Clinical & Practice Operations": "healthcare",
  "Health Informatics": "healthcare",
  // Human Resource/Administrative/Legal
  "Human Resource": "hr",
  "Legal": "legal",
  // Sales
  "Inside & Inbound Sales": "sales",
  "Enterprise & Direct Sales": "sales",
  // Production/Manufacturing
  "Operations & Logistics": "operations",
  // Customer Service
  "Customer Support": "customer-support",
  // 13 Dec, owner: the five categories that had no role titles now have them, and each subgroup submits its own
  // category id. Without these five entries the panes would exist but every pill would submit nothing.
  "Store & Sales Floor": "retail",
  "Food, Beverage & Guest Services": "hospitality",
  "Transportation & Warehouse": "logistics",
  "Skilled Trades & Maintenance": "construction-trades",
  "Teaching & Instruction": "education",
};

/** Subgroups intentionally NOT offered: no job `category` id the search API resolves today. */
export const UNMAPPED_JOB_FUNCTION_GROUPS: Array<{ category: string; subgroup: string }> =
  ONBOARDING_CATEGORIES.flatMap((c) =>
    c.subgroups
      .filter((sg) => !SUBGROUP_FILTER_VALUE[sg.name])
      .map((sg) => ({ category: c.name, subgroup: sg.name }))
  );

export interface JobFunctionPaneGroup {
  /** Subgroup title shown above its pills. */
  title: string;
  /** Category id submitted to the API when any pill in this group is picked. */
  value: string;
  /** Role pills. */
  roles: string[];
}

export interface JobFunctionPane {
  /** Left-pane category id (onboarding taxonomy id). */
  id: string;
  /** Left-pane label. */
  label: string;
  groups: JobFunctionPaneGroup[];
}

/** Right-pane content per left-pane category; only resolvable subgroups are included. */
export const JOB_FUNCTION_PANES: JobFunctionPane[] = ONBOARDING_CATEGORIES.map((c) => ({
  id: c.id,
  label: c.name,
  groups: c.subgroups
    .filter((sg) => SUBGROUP_FILTER_VALUE[sg.name])
    .map((sg) => ({ title: sg.name, value: SUBGROUP_FILTER_VALUE[sg.name], roles: sg.roles })),
})).filter((pane) => pane.groups.length > 0);

/** Display label for a submitted category value (chips, selects, Active row). */
export const JOB_FUNCTION_VALUE_LABELS: Record<string, string> = {
  engineering: "Engineering & Software",
  ai: "AI & Machine Learning",
  data: "Data Science & Analytics",
  "cyber-security": "Cyber Security",
  marketing: "Marketing & Growth",
  finance: "Finance & Accounting",
  product: "Product Management",
  design: "Design & UX",
  healthcare: "Healthcare",
  hr: "Human Resource",
  legal: "Legal",
  sales: "Sales & Business Development",
  operations: "Operations & Logistics",
  "customer-support": "Customer Support",
  devops: "DevOps & Cloud",
  "qa-testing": "QA & Testing",
  // Owner, 8 Dec 14:47 "option a": six extra categories in the Category dropdown.
  education: "Education",
  logistics: "Logistics",
  "construction-trades": "Construction & Skilled Trades",
  hospitality: "Hospitality",
  retail: "Retail",
  other: "Other",
  "program-management": "Program & Project Management",
  // 13 Dec: the data carries Writing and the map did not, so the chip fell back to the raw slug. A value the data
  // can return needs a label here until the picker's catalog label (which always wins) covers it.
  writing: "Writing & Content Creation",
};

/**
 * Extra Category rows offered by the picker (owner, 8 Dec "option a") that the onboarding taxonomy does
 * not carry as pickable subgroups. Picker-only on purpose: JOB_FUNCTION_VALUES stays the ranking and
 * suggestion value set (the Suggested Searches route counts exactly those), so these never enter it.
 * Every one of them is a category the search route resolves in both paths - category.in.(...) with
 * JOB_FUNCTION_FILTER_V2 on, and category.eq + title word-boundaries (applyCategoryFallback) with it off.
 */
export const EXTRA_CATEGORY_VALUES: string[] = [
  // Owner, 12 Dec: program and project management is a category readers search for by name.
  "program-management",
  // 13 Dec: education, logistics, construction-trades, hospitality and retail left this list when they gained role
  // titles - they are picker values through JOB_FUNCTION_PANES now, not picker-only rows. Other stays here because it
  // is still titleless.
  "other",
];

/**
 * Categories the onboarding taxonomy carries no job titles for, so a role picker cannot express them (owner,
 * 13 Dec "kardo"). Other is the one readers notice: the feed holds rows in it while the signed-in phone surface
 * had no way to reach them. Every value here is also in EXTRA_CATEGORY_VALUES, so the search route resolves it in
 * both paths; the set is shared rather than repeated per surface.
 */
export const TITLELESS_CATEGORY_VALUES: readonly string[] = [
  "other",
  "education",
  "logistics",
  "construction-trades",
  "hospitality",
  "retail",
];

/** True when the value is one of the titleless categories above. */
export function isTitlelessCategoryValue(value: string): boolean {
  return TITLELESS_CATEGORY_VALUES.includes(value);
}

/**
 * The rows the sheet renders as a bare category checkbox (owner, 13 Dec; restored to the full six on 14 Dec).
 *
 * History worth keeping: the six were added on 13 Dec, then narrowed to Other later the same day when five of them
 * gained role titles, on the argument that a pill could now reach them. That argument only covered one way in - a
 * reader who wants "all retail jobs" had to pick a role that happens to map to retail - and it left the signed-in
 * phone sheet disagreeing with the guest phone drawer and the desktop drawer, which both list all six as categories.
 * Owner, 14 Dec: "build the six rows". So the sheet offers all six as categories again, and the five keep their role
 * accordions as well. Picking a category writes the category itself; no role named after a category is ever created.
 */
export const SHEET_TITLELESS_CATEGORY_VALUES: readonly string[] = [
  "other",
  "education",
  "logistics",
  "construction-trades",
  "hospitality",
  "retail",
];

/** Canonical label for a category value; falls back to the raw value when unknown. */
export function jobFunctionLabel(value: string): string {
  // A lookup key is data, never a promise that it is a plain string. Two shapes used to come back from this map and
  // reach a React child, which throws and lands the whole page on the route's error page (owner, 13 Dec: no error
  // state on the Pro path): a non-string value (an object from a malformed row), and a prototype key - "__proto__"
  // and "constructor" resolve through the prototype chain to an object, not to undefined. Own keys only, and only
  // a string ever comes back.
  if (typeof value !== "string" || !value) return "";
  return Object.prototype.hasOwnProperty.call(JOB_FUNCTION_VALUE_LABELS, value) ? JOB_FUNCTION_VALUE_LABELS[value] : value;
}

/**
 * The words a category pick wears, in the order that keeps the reader's own statement first.
 *
 * A pick can arrive as the picker's value ("ai"), as an alias ("ml"), as a canonical slug ("ai-ml") or as the chip's
 * slugified display name ("marketing-and-growth"), and the surfaces that label it used to resolve it to the canonical
 * slug and then look that up in the picker's map - which does not carry 24 of the 25 canonical slugs. The strip then
 * read "Category ai-ml" while the same page read "AI & Machine Learning" in Suggested Searches (owner's row 95, 17 Dec;
 * the same class as row 74, which was closed by adding one value to the map by hand).
 *
 * So: the picker's wording for the value it submits, then the picker's wording for the canonical it resolves to, then
 * the taxonomy's own name, then the value as given. Every step only ever replaces a raw slug, so a value that already
 * has a label keeps it.
 */
export function categoryPickLabel(value: string | null | undefined): string {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return "";
  const own = jobFunctionLabel(raw);
  if (own !== raw) return own;
  const canonical = resolveCategorySlug(raw);
  if (canonical) {
    const canonicalLabel = jobFunctionLabel(canonical);
    if (canonicalLabel && canonicalLabel !== canonical) return canonicalLabel;
    const name = categoryDisplayName(canonical);
    if (name) return name;
  }
  return raw;
}

/** Every value the picker can submit (for selected-state matching in simple lists). */
export const JOB_FUNCTION_VALUES: string[] = Array.from(
  new Set(JOB_FUNCTION_PANES.flatMap((p) => p.groups.map((g) => g.value)))
);
