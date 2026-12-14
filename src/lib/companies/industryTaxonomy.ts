/**
 * The industry axis: one closed list of sectors that a company (and therefore its jobs) can belong to.
 *
 * Why this file exists. `companies.category` classifies an EMPLOYER into four buckets (MNC / Big Tech,
 * Product / YC, Startups, Indian IT & Other). That is a company TYPE, and the UI used to print it under the
 * word "Industry". JobRight scores a third part called "Industry Experience" and offers Industry and Excluded
 * Industry filters over a sector list, and we had neither. This is that list: 24 sectors, closed, small enough
 * to be read on one screen and to be classified reliably from a company's name and domain.
 *
 * Rules this taxonomy keeps:
 *  - Closed and versioned. A sector is added here, never written ad hoc into a row: the CHECK constraint in
 *    the migration carries the same 24 ids, so a value that is not in this file cannot reach the database.
 *  - One industry per company. A company that genuinely spans two sectors gets the one its name and domain
 *    point at; the classifier never emits two, because a filter over a multi-value column is a different
 *    feature and a second answer is a second thing to be wrong.
 *  - Order is meaning. `INDUSTRY_IDS` is the tie-break order the classifier uses when two sectors score the
 *    same: the more specific sector comes first (Cyber Security before Software & SaaS, Pharmaceuticals before
 *    Healthcare). Sorting this array is a behaviour change, not a tidy-up.
 *  - Labels are the reader-facing names. Several follow JobRight's own wording (Cyber Security, AdTech,
 *    Biotechnology, Telecom & Communications, Chemical & Materials, Artificial Intelligence (AI)) because the
 *    owner asked for parity with the reference and a job seeker who has used both should see the same words.
 */

export const INDUSTRY_IDS = [
  // Specific sectors first: this order is the tie-break (see INDUSTRY_PRECEDENCE below).
  "cybersecurity",
  "ai-ml",
  "pharma-biotech",
  "healthcare",
  "banking-fintech",
  "semiconductors",
  "telecom",
  "chemical-materials",
  "automotive-ev",
  "energy-utilities",
  "logistics",
  "manufacturing",
  "retail-ecommerce",
  "food-agri",
  "travel-hospitality",
  "real-estate-construction",
  "media-entertainment",
  "education-edtech",
  "hr-recruiting",
  "legal-professional",
  "government-nonprofit",
  "it-services",
  "software-saas",
  // Consumer internet is deliberately absent: it would swallow e-commerce, media and fintech apps, and a
  // reader filtering "Consumer Internet" would get a company list, not a sector.
] as const;

export type IndustryId = (typeof INDUSTRY_IDS)[number];

export const INDUSTRY_LABELS: Record<IndustryId, string> = {
  cybersecurity: "Cyber Security",
  "ai-ml": "Artificial Intelligence (AI)",
  "pharma-biotech": "Pharmaceuticals & Biotechnology",
  healthcare: "Healthcare & Hospitals",
  "banking-fintech": "Banking & FinTech",
  semiconductors: "Semiconductors & Hardware",
  telecom: "Telecom & Communications",
  "chemical-materials": "Chemical & Materials",
  "automotive-ev": "Automotive & EV",
  "energy-utilities": "Energy & Utilities",
  logistics: "Logistics & Supply Chain",
  manufacturing: "Manufacturing & Industrial",
  "retail-ecommerce": "Retail & E-commerce",
  "food-agri": "Food & Agriculture",
  "travel-hospitality": "Travel & Hospitality",
  "real-estate-construction": "Real Estate & Construction",
  "media-entertainment": "Media & Entertainment",
  "education-edtech": "Education & EdTech",
  "hr-recruiting": "HR & Recruiting",
  "legal-professional": "Legal & Professional Services",
  "government-nonprofit": "Government & Nonprofit",
  "it-services": "Information Technology & Services",
  "software-saas": "Software & SaaS",
};

/** The tie-break order, spelled out so a reader does not have to know that array order is load-bearing. */
export const INDUSTRY_PRECEDENCE: readonly IndustryId[] = INDUSTRY_IDS;

const ID_SET: ReadonlySet<string> = new Set(INDUSTRY_IDS);

export function isIndustryId(value: unknown): value is IndustryId {
  return typeof value === "string" && ID_SET.has(value);
}

export function industryLabel(id: string | null | undefined): string | null {
  return isIndustryId(id) ? INDUSTRY_LABELS[id] : null;
}

/**
 * Keeps only known ids, deduplicated, order preserved. Unknown values are dropped rather than rejected: a saved
 * preference written by an older build must not break a request, and an unknown id can never match a row.
 */
export function normalizeIndustryIds(values: readonly string[] | null | undefined): IndustryId[] {
  const out: IndustryId[] = [];
  for (const v of values ?? []) {
    if (isIndustryId(v) && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Stable sort helper for UI lists: taxonomy order, so the filter reads the same everywhere. */
export function sortIndustryIds(ids: readonly IndustryId[]): IndustryId[] {
  return [...ids].sort((a, b) => INDUSTRY_PRECEDENCE.indexOf(a) - INDUSTRY_PRECEDENCE.indexOf(b));
}
