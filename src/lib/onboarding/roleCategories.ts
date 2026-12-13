/**
 * Saved roles -> job `category` ids (the values ingestion writes: scripts/scraper/enrichment.py
 * assign_legacy_category). Only roles from the onboarding taxonomy map, and only where a job
 * category really exists. A custom/legacy role keeps its text in `roles` but adds no category;
 * no id is ever invented from free text.
 */
import { ONBOARDING_CATEGORIES } from "@/data/onboardingCategories";

const ROLE_OVERRIDES: Record<string, string> = {
  "QA / Test Engineer": "qa-testing",
  "DevOps / Cloud Engineer": "devops",
  "Site Reliability Engineer (SRE)": "devops",
  "Data Scientist": "data",
  "Data Engineer": "data",
};

// Subgroup name -> job category. Subgroups without a matching job category are left out on purpose.
const SUBGROUP_CATEGORY: Record<string, string> = {
  "Software Engineering": "engineering",
  "AI & Data Science": "ai",
  "Architecture & Security": "engineering",
  "Growth & Digital Marketing": "marketing",
  "Brand & Content": "marketing",
  "Product Marketing": "marketing",
  "Accounting & Audit": "finance",
  "Corporate Finance & Analysis": "finance",
  "Product Management": "product",
  "Design & UX": "design",
  "Human Resource": "hr",
  "Inside & Inbound Sales": "sales",
  "Enterprise & Direct Sales": "sales",
  // 13 Dec: the five categories that gained role titles. A pill has to map to its category here too, or picking
  // "Cashier" would save the role and rank nothing.
  "Store & Sales Floor": "retail",
  "Food, Beverage & Guest Services": "hospitality",
  "Transportation & Warehouse": "logistics",
  "Skilled Trades & Maintenance": "construction-trades",
  "Teaching & Instruction": "education",
};

const ROLE_TO_CATEGORY = new Map<string, string>();
for (const cat of ONBOARDING_CATEGORIES) {
  for (const sg of cat.subgroups) {
    for (const role of sg.roles) {
      const id = ROLE_OVERRIDES[role] ?? SUBGROUP_CATEGORY[sg.name];
      if (id) ROLE_TO_CATEGORY.set(role.toLowerCase(), id);
    }
  }
}

/** Job category ids for the given roles, de-duplicated in first-seen order. */
export function categoriesForRoles(roles: readonly string[]): string[] {
  const out: string[] = [];
  for (const role of roles) {
    const id = ROLE_TO_CATEGORY.get(role.trim().toLowerCase());
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** True when the role is one of the taxonomy roles (case-insensitive). */
export function isTaxonomyRole(role: string): boolean {
  const r = role.trim().toLowerCase();
  return ONBOARDING_CATEGORIES.some((c) => c.subgroups.some((sg) => sg.roles.some((x) => x.toLowerCase() === r)));
}

// Custom (non-taxonomy) role text -> category, by whole words only ("Paid" must not hit "ai").
// Order matters: first match wins. No match means no category; nothing defaults to engineering.
const CUSTOM_ROLE_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  // Design first so "Content Designer" is design; then ai, sales and explicit engineering words so
  // "Performance Test Engineer" stays engineering; marketing words come after those.
  ["design", /\b(design\w*|ux|ui|graphic)\b/i],
  ["ai", /\b(ai|ml|machine learning|data scien\w*|data engineer\w*|data analyst|nlp|llm)\b/i],
  ["sales", /\b(sales|sdr|bdr|account executive|business development)\b/i],
  ["engineering", /\b(software|engineer\w*|developer|devops|sre|backend|frontend|full[- ]?stack)\b/i],
  ["marketing", /\b(marketing|marketer|growth|performance|ads?|seo|sem|content|social media|copywriter|brand)\b/i],
  ["product", /\bproduct (manager|owner|management|lead|analyst)\b/i],
  ["finance", /\b(finance|financial|accountant|accounting|auditor|audit)\b/i],
  ["hr", /\b(hr|recruiter|recruiting|talent acquisition|human resources?)\b/i],
  ["legal", /\b(legal|counsel|compliance|lawyer|paralegal)\b/i],
  ["healthcare", /\b(health\w*|medical|clinical|nurse|physician)\b/i],
  ["customer-support", /\b(customer (support|success|service)|support (engineer|specialist|agent))\b/i],
];

/** Category for one free-text role, or null when no rule matches. */
export function categoryForCustomRole(role: string): string | null {
  for (const [id, re] of CUSTOM_ROLE_RULES) if (re.test(role)) return id;
  return null;
}

/**
 * Categories for a saved role list: taxonomy roles through categoriesForRoles, other roles through
 * the whole-word rules above. Roles that match nothing add nothing.
 */
export function deriveCategoriesFromRoles(roles: readonly string[]): string[] {
  const out: string[] = [];
  for (const role of roles) {
    const id = categoriesForRoles([role])[0] ?? (isTaxonomyRole(role) ? null : categoryForCustomRole(role));
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}
