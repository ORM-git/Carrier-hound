#!/usr/bin/env node
/**
 * scripts/job-function-word-categories.mjs
 *
 * One word -> one category. This is the table the pill-precedence fix needs: the pill
 * "Human Resource Manager/Director" matches the single token "director" in its own text and stops
 * there, so 13,794 active stamped jobs whose title contains "director" sit in
 * Human Resource/Administrative/Legal. Measured 23 Dec 2026, only 1,334 of them are actually HR,
 * admin or legal; sales (2,324), software (1,883), healthcare (1,252), operations (1,233) and
 * finance (696) are the rest, and 3,043 name no function this taxonomy covers at all.
 *
 * The rule this module implements is deliberately dull: a "director" title is decided by the first
 * function word in it, and the word decides the category. Seniority and role words never decide.
 * A word whose category is genuinely ambiguous ("operations" between Logistics and Production,
 * "strategic" between Consulting and nothing) maps to null rather than to a guess, because a null
 * that is counted is worth more than a wrong category that is shown as if it were right.
 *
 * The category names are the taxonomy's own 19 (public.job_function_category), never a new one.
 * Sections are left null throughout: a function word says which category, not which of the 85
 * sections, and inventing a section is a second guess stacked on the first.
 */

export const WORD_CATEGORY_VERSION = "word-category-2026-12-23.v1";

/** Seniority, role and filler words. They never decide a category. */
export const NON_FUNCTION_WORDS = new Set([
  "senior", "sr", "jr", "junior", "staff", "principal", "chief", "lead", "leader", "head",
  "vp", "vice", "president", "executive", "associate", "assistant", "deputy", "acting", "interim",
  "founding", "founder", "co", "graduate", "intern", "internship", "trainee", "apprentice",
  "entry", "level", "managing", "general", "group", "regional", "area", "divisional", "global",
  "national", "country", "remote", "hybrid", "onsite", "contract", "temporary", "temp", "part",
  "time", "full", "freelance", "per", "diem", "director", "directors",
  "of", "the", "and", "for", "in", "at", "a", "an", "to", "with", "our", "new", "team",
  "i", "ii", "iii", "iv", "v", "1", "2", "3", "4", "5", "m", "f", "d", "h", "w",
]);

/**
 * word -> category. `null` is a decision, not a gap: the word names a function the taxonomy splits
 * in a way one word cannot settle, so the row keeps no category and the count records it.
 */
export const WORD_CATEGORY = {
  // Sales
  sales: "Sales", account: "Sales", accounts: "Sales", client: "Sales", clients: "Sales",
  business: "Sales", commercial: "Sales", partnership: "Sales", partnerships: "Sales",
  channel: "Sales", revenue: "Sales", key: "Sales", enterprise: "Sales", retail: "Sales",
  store: "Sales", stores: "Sales", franchise: "Sales", wholesale: "Sales", bd: "Sales",
  // Software / data / IT
  software: "Software/Internet/AI", data: "Software/Internet/AI", engineering: "Software/Internet/AI",
  technical: "Software/Internet/AI", technology: "Software/Internet/AI", it: "Software/Internet/AI",
  ai: "Software/Internet/AI", ml: "Software/Internet/AI", security: "Software/Internet/AI",
  cyber: "Software/Internet/AI", information: "Software/Internet/AI", systems: "Software/Internet/AI",
  system: "Software/Internet/AI", analytics: "Software/Internet/AI", platform: "Software/Internet/AI",
  cloud: "Software/Internet/AI", digital: "Software/Internet/AI", network: "Software/Internet/AI",
  infrastructure: "Software/Internet/AI", automation: "Software/Internet/AI",
  // Healthcare
  medical: "Healthcare", clinical: "Healthcare", health: "Healthcare", healthcare: "Healthcare",
  patient: "Healthcare", pharmacy: "Healthcare", pharmaceutical: "Healthcare",
  scientific: "Healthcare", research: "Healthcare", laboratory: "Healthcare", lab: "Healthcare",
  nursing: "Healthcare", care: "Healthcare", biomedical: "Healthcare",
  // Finance and accounting
  finance: "Finance", financial: "Finance", fp: "Finance", treasury: "Finance",
  investment: "Finance", investments: "Finance", credit: "Finance", banking: "Finance",
  insurance: "Finance", capital: "Finance", mergers: "Finance", acquisitions: "Finance",
  controlling: "Finance", controller: "Finance", actuarial: "Finance", lending: "Finance",
  tax: "Accounting", audit: "Accounting", accounting: "Accounting",
  // Legal and compliance
  legal: "Legal Services", counsel: "Legal Services", compliance: "Legal Services",
  regulatory: "Legal Services", litigation: "Legal Services", patent: "Legal Services",
  contracts: "Legal Services", risk: "Legal Services", governance: "Legal Services",
  // Human resource and administration
  hr: "Human Resource/Administrative/Legal", human: "Human Resource/Administrative/Legal",
  people: "Human Resource/Administrative/Legal", talent: "Human Resource/Administrative/Legal",
  recruiting: "Human Resource/Administrative/Legal", recruitment: "Human Resource/Administrative/Legal",
  hrbp: "Human Resource/Administrative/Legal", compensation: "Human Resource/Administrative/Legal",
  benefits: "Human Resource/Administrative/Legal", payroll: "Human Resource/Administrative/Legal",
  learning: "Human Resource/Administrative/Legal", dei: "Human Resource/Administrative/Legal",
  culture: "Human Resource/Administrative/Legal", engagement: "Human Resource/Administrative/Legal",
  workforce: "Human Resource/Administrative/Legal", administrative: "Human Resource/Administrative/Legal",
  administration: "Human Resource/Administrative/Legal", office: "Human Resource/Administrative/Legal",
  staffing: "Human Resource/Administrative/Legal",
  // Marketing
  marketing: "Marketing", brand: "Marketing", communications: "Marketing", content: "Marketing",
  social: "Marketing", media: "Marketing", seo: "Marketing", pr: "Marketing",
  advertising: "Marketing", growth: "Marketing", campaign: "Marketing",
  // Product, design, consulting
  product: "Product", portfolio: "Product",
  design: "Creative & Design", ux: "Creative & Design", ui: "Creative & Design",
  creative: "Creative & Design",
  strategy: "Consulting", consulting: "Consulting",
  advisory: "Consulting", transformation: "Consulting",
  // Education, public sector, energy, customer service
  education: "Education and Training", academic: "Education and Training",
  school: "Education and Training", curriculum: "Education and Training",
  campus: "Education and Training", student: "Education and Training",
  center: "Education and Training", centre: "Education and Training",
  childcare: "Education and Training", nursery: "Education and Training",
  government: "Public Sector and Government", public: "Public Sector and Government",
  policy: "Public Sector and Government",
  energy: "Energy/Environmental", environmental: "Energy/Environmental",
  sustainability: "Energy/Environmental",
  customer: "Customer Service", success: "Customer Service",
  electrical: "Electrical Engineering",
  construction: "Real Estate/Architecture", property: "Real Estate/Architecture",
  architect: "Real Estate/Architecture",
  // Deliberate nulls: the word names a function the taxonomy splits, so one word cannot settle it.
  operations: null, operational: null, program: null, programme: null, project: null,
  delivery: null, service: null, services: null, field: null, plant: null, maintenance: null,
  quality: null, manufacturing: null, production: null, supply: null, chain: null,
  logistics: null, procurement: null, warehouse: null, transport: null, transportation: null,
  site: null, facilities: null, safety: null,
  // "strategic" is an adjective, not a function: "strategic director" names no field.
  strategic: null,
};

/** Lowercase tokens with gender markers removed. */
export function tokens(titleKey) {
  return String(titleKey ?? "")
    .toLowerCase()
    .replace(/\b[mfdhw]\s*[/|]\s*[mfdhw](\s*[/|]\s*[mfdhw])?\b/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Resolve a "director" title to a category from its first function word.
 * @returns {{category: string|null, section: null, word: string|null, fired: string}}
 */
export function resolveDirectorWord(titleKey) {
  const toks = tokens(titleKey).filter((t) => !NON_FUNCTION_WORDS.has(t));
  for (const t of toks) {
    if (Object.prototype.hasOwnProperty.call(WORD_CATEGORY, t)) {
      return { category: WORD_CATEGORY[t], section: null, word: t, fired: "director-function-word" };
    }
  }
  return { category: null, section: null, word: toks[0] ?? null, fired: "director-no-function-word" };
}
