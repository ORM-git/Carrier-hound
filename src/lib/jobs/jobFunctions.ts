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
};

/**
 * Extra Category rows offered by the picker (owner, 8 Dec "option a") that the onboarding taxonomy does
 * not carry as pickable subgroups. Picker-only on purpose: JOB_FUNCTION_VALUES stays the ranking and
 * suggestion value set (the Suggested Searches route counts exactly those), so these never enter it.
 * Every one of them is a category the search route resolves in both paths - category.in.(...) with
 * JOB_FUNCTION_FILTER_V2 on, and category.eq + title word-boundaries (applyCategoryFallback) with it off.
 */
export const EXTRA_CATEGORY_VALUES: string[] = [
  "education",
  "logistics",
  "construction-trades",
  "hospitality",
  "retail",
  "other",
];

/** Canonical label for a category value; falls back to the raw value when unknown. */
export function jobFunctionLabel(value: string): string {
  return JOB_FUNCTION_VALUE_LABELS[value] || value;
}

/**
 * Display label -> submitted value. A category can reach the API as a label rather than a value (an old link or
 * bookmark, a saved preset written before a rename, a deep link shared from a chip). The search route only resolves
 * values: JOB_FUNCTION_FILTER_V2 turns an unknown token into `category.eq.engineering-and-software` plus a whole-word
 * title match, which matches nothing, so the page answers zero rows for a category that has 25. Resolving the label
 * here means every surface and every old link gets the same rows as the value it names.
 */
const CATEGORY_LABEL_TO_VALUE: Record<string, string> = Object.fromEntries(
  Object.entries(JOB_FUNCTION_VALUE_LABELS).map(([value, label]) => [label.trim().toLowerCase(), value])
);

/** A category param as submitted (value or display label) -> the value the search API resolves. */
export function normalizeCategoryValue(raw: string | null | undefined): string {
  const v = (raw || "").trim();
  if (!v) return v;
  return CATEGORY_LABEL_TO_VALUE[v.toLowerCase()] ?? v;
}

/** Every value the picker can submit (for selected-state matching in simple lists). */
export const JOB_FUNCTION_VALUES: string[] = Array.from(
  new Set(JOB_FUNCTION_PANES.flatMap((p) => p.groups.map((g) => g.value)))
);
