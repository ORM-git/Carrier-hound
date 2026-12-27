/**
 * The picker's vocabulary translated onto the vocabulary the job-function columns actually hold.
 *
 * The bug this exists for (measured live 27 Dec 2026): a section or category pick answered zero rows while the pill
 * path answered 25 on the same build in the same minutes. The picker submits its own names - `design`,
 * `Design & UX`, `Clinical & Practice Operations`, `AI & Data Science` - and the columns hold `Creative & Design`,
 * `UI/UX Design`, `Clinical & Regulatory`, `Machine Learning & AI`. Nothing in the column ever equals the name the
 * picker sent, so the filter reported itself as applied and matched nothing. A reader sees "no jobs match", not a
 * bug, which is why this went unnoticed: the answer was a well-formed empty page.
 *
 * Two vocabularies, one table each
 * --------------------------------
 * `CATEGORY_COLUMN_VALUES` maps a picker category value to the column categories it means. A pick can mean more than
 * one column category (`operations` is both production and logistics), which the filter already accepts as an array.
 * `SECTION_COLUMN_VALUES` does the same for the picker's subgroup names. `null` is a decision, not a gap: the pick is
 * served at category level because the column carries no section for it, and the note beside it says why.
 *
 * `NO_COLUMN_EQUIVALENT` is the honest other half. `other` and `writing` are values the picker can submit and the
 * column has no equivalent for; mapping them to something close would answer a page the reader did not ask for, so
 * they are named here with the reason and the test requires every picker value to be in exactly one of the tables.
 *
 * What this does not fix: about 72% of active rows carry no section at all (6,728 null against 2,672 populated in a
 * 9,400-row sample, 27 Dec). Mapping stops a section pick answering zero; it does not make most of the corpus
 * reachable by a section pick. That is enrichment, not vocabulary.
 *
 * The target values are checked against data/job-function-column-vocabulary.json, captured from production the same
 * day, so a typo in this table fails in CI instead of answering an empty filter.
 */

/** Picker category value -> the column categories it means. */
export const CATEGORY_COLUMN_VALUES: Record<string, readonly string[]> = {
  engineering: ["Software/Internet/AI"],
  ai: ["Software/Internet/AI"],
  data: ["Software/Internet/AI"],
  "cyber-security": ["Software/Internet/AI"],
  devops: ["Software/Internet/AI"],
  "qa-testing": ["Software/Internet/AI"],
  marketing: ["Marketing"],
  finance: ["Finance"],
  product: ["Product"],
  design: ["Creative & Design"],
  healthcare: ["Healthcare"],
  hr: ["Human Resource/Administrative/Legal"],
  legal: ["Legal Services"],
  sales: ["Sales"],
  // The picker's "Operations & Logistics" covers both column families, and a pick can name both.
  operations: ["Production/Manufacturing", "Logistics/Supply Chain"],
  "customer-support": ["Customer Service"],
  education: ["Education and Training"],
  logistics: ["Logistics/Supply Chain"],
  "construction-trades": ["Real Estate/Architecture"],
  hospitality: ["Hospitality"],
  retail: ["Sales"],
};

/**
 * Picker category value -> the column section that narrows it, when the pick means one. `null` with a note means the
 * pick is served at category level on purpose.
 */
export const CATEGORY_COLUMN_SECTION: Record<string, { section: string | null; note: string }> = {
  ai: { section: "Machine Learning & AI", note: "the picker's AI chip means the ML & AI section, not every software row" },
  data: { section: "Data & Analytics", note: "Data & Analytics is a section under Software/Internet/AI in the column" },
  "cyber-security": { section: "System Reliability & Security", note: "the column files security work under this section" },
  devops: { section: "System Reliability & Security", note: "same section as security; the column does not separate them" },
  "qa-testing": { section: "Testing", note: "the column carries a Testing section" },
  "construction-trades": { section: "Construction", note: "trades land in the Construction section of Real Estate/Architecture" },
  retail: { section: "Retail Sales", note: "retail picks are the Retail Sales section of Sales" },
  engineering: { section: null, note: "served at category level: the picker's software group spans every software section" },
  marketing: { section: null, note: "served at category level: Marketing carries six sections the picker does not separate" },
  finance: { section: null, note: "served at category level" },
  product: { section: null, note: "served at category level" },
  design: { section: null, note: "served at category level: Creative & Design is the whole design family" },
  healthcare: { section: null, note: "served at category level" },
  hr: { section: null, note: "served at category level" },
  legal: { section: null, note: "served at category level" },
  sales: { section: null, note: "served at category level" },
  operations: { section: null, note: "two column categories, so a single section would cut half the pick" },
  "customer-support": { section: null, note: "served at category level" },
  education: { section: null, note: "served at category level" },
  logistics: { section: null, note: "served at category level" },
  hospitality: { section: null, note: "Hospitality carries no sections in the column" },
  "program-management": { section: "Project Management", note: "the column files PM titles under the Project Management section" },
};

/**
 * Picker subgroup name (the section the filter bar submits) -> the column section. `null` with a note means the name
 * is served at category level because the column carries no section for it.
 */
export const SECTION_COLUMN_VALUES: Record<string, { section: string | null; note: string }> = {
  "Software Engineering": { section: null, note: "no single column section: the group spans Backend, Frontend and the rest" },
  "AI & Data Science": { section: "Machine Learning & AI", note: "the picker groups AI and data; the column separates them, and this is the larger half" },
  "Architecture & Security": { section: "System Reliability & Security", note: "the column's security section" },
  "Growth & Digital Marketing": { section: "Growth Marketing", note: "column section of the same name" },
  "Brand & Content": { section: "Brand and Communications Marketing", note: "the column spells it out" },
  "Product Marketing": { section: "Product Marketing", note: "column section of the same name" },
  "Accounting & Audit": { section: "Tax and Audit", note: "the column separates Accounting (the category) from Tax and Audit (the section)" },
  "Corporate Finance & Analysis": { section: "Corporate Finance", note: "column section of the same name" },
  "Product Management": { section: "Product Management", note: "column section of the same name" },
  "Design & UX": { section: "UI/UX Design", note: "the column's name for the same work" },
  "Clinical & Practice Operations": { section: "Clinical & Regulatory", note: "the column's name for clinical work" },
  "Health Informatics": { section: "Healthcare IT", note: "the column's name for the same work" },
  "Human Resource": { section: "Human Resource", note: "column section of the same name" },
  Legal: { section: "Legal", note: "the column has Legal, Legal Practice and Legal Operations; this is the general one" },
  "Inside & Inbound Sales": { section: "Inside Sales", note: "the column's name for the same work" },
  "Enterprise & Direct Sales": { section: "Outside Sales", note: "the column's name for the same work" },
  "Operations & Logistics": { section: "Logistics Operations", note: "the column's logistics section; production operations is a separate category" },
  "Customer Support": { section: "Customer Support", note: "column section of the same name" },
  "Store & Sales Floor": { section: "Retail Sales", note: "the column's name for the same work" },
  "Food, Beverage & Guest Services": { section: null, note: "Hospitality carries no sections in the column" },
  "Transportation & Warehouse": { section: "Logistics Operations", note: "the column files transport and warehouse work here" },
  "Skilled Trades & Maintenance": { section: "Construction", note: "the column's section for trades" },
  "Teaching & Instruction": { section: "Academic Teaching", note: "the column's name for teaching" },
};

/**
 * A picker subgroup whose column has no section for it still needs somewhere to land, or the pick answers an empty
 * page exactly as it did before this table existed. These are the category-level homes for those names.
 */
export const SECTION_FALLBACK_CATEGORY: Record<string, string> = {
  "Software Engineering": "Software/Internet/AI",
  "Food, Beverage & Guest Services": "Hospitality",
};

/**
 * Picker values with no column equivalent, and why. Mapping one of these to something close would answer a page the
 * reader did not ask for, which is the failure this whole table exists to prevent.
 */
export const NO_COLUMN_EQUIVALENT: Record<string, string> = {
  other: "the column has no Other bucket: every stamped row carries a real category",
  writing: "Writing & Content Creation has no column category; those titles are filed under Marketing or Creative & Design",
  "program-management": "the column has no Program & Project Management category; PM titles sit in the Project Management section, so this pick is served as that section",
};

const lower = (value: string) => value.trim().toLowerCase();

/** The column categories a picker value means. Empty for a value with no equivalent. */
export function columnCategoriesFor(value: string): string[] {
  const hit = CATEGORY_COLUMN_VALUES[lower(value)];
  return hit ? [...hit] : [];
}

/** The column section a picker category value implies, if it implies one. */
export function columnSectionForCategoryValue(value: string): string | null {
  const hit = CATEGORY_COLUMN_SECTION[lower(value)];
  return hit ? hit.section : null;
}

/** The column category a picker subgroup falls back to when the column has no section for it. */
export function fallbackCategoryForSection(value: string): string | null {
  const exact = SECTION_FALLBACK_CATEGORY[value];
  if (exact) return exact;
  const key = Object.keys(SECTION_FALLBACK_CATEGORY).find((k) => lower(k) === lower(value));
  return key ? SECTION_FALLBACK_CATEGORY[key] : null;
}

/** The column section a picker subgroup name means, or null when the pick is served at category level. */
export function columnSectionFor(value: string): string | null {
  const exact = SECTION_COLUMN_VALUES[value];
  if (exact) return exact.section;
  const key = Object.keys(SECTION_COLUMN_VALUES).find((k) => lower(k) === lower(value));
  return key ? SECTION_COLUMN_VALUES[key].section : null;
}
