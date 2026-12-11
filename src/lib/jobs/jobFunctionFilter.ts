/**
 * Job Function filter v2 (multi-select, resolved slugs, no substring noise). Flag JOB_FUNCTION_FILTER_V2_ENABLED, default OFF.
 *
 * Old behavior for `category=hr` fell to `category.ilike.%hr%,title.ilike.%hr%`, which matches "Three", "Shrink", "Chrome".
 * V2 resolves each comma-separated token to: exact DB category values (canonical slug + its aliases) plus title hints.
 * Short hints (<= 4 letters, or any listed as word-bounded) use a whole-word regex, longer hints use ilike. One `or()`
 * across tokens (multi-select is an OR inside the facet; callers AND it with every other filter).
 * Clauses are built only from the constants below, never from request text, except an unknown token, which is
 * reduced to [a-z0-9-] and matched as a whole word only.
 *
 * The six extra functions (consulting, strategy-management, electrical-engineering, hardware-embedded, executive-admin,
 * client-success) have NO known DB category value: they match by title phrase only. Phrase lists are agent-proposed.
 */
import { CANONICAL_CATEGORIES, expandCategoryFilter, normalizeCategorySlug } from "@/lib/taxonomy";

export const JOB_FUNCTION_FILTER_FLAG = "JOB_FUNCTION_FILTER_V2_ENABLED";
export const jobFunctionFilterEnabled = (v: string | undefined | null): boolean => v === "true";

interface Hints { cats?: string[]; like?: string[]; word?: string[] }

/** Title hints per function slug. `word` = whole-word regex, `like` = substring (>= 5 letters or a multi-word phrase). */
const HINTS: Record<string, Hints> = {
  software: { like: ["software"], word: ["developer", "programmer"] },
  devops: { like: ["devops", "site reliability"], word: ["sre"] },
  "ai-ml": { like: ["machine learning", "deep learning", "llm"], word: ["ai", "ml", "nlp"] },
  "data-analytics": { like: ["analytics", "database", "data scientist", "data engineer", "data analyst"] },
  product: { like: ["product manager", "product owner", "product management"] },
  design: { like: ["designer", "ux"], word: ["ui", "ux"] },
  marketing: { like: ["marketing"], word: ["seo"] },
  sales: { like: ["sales", "account executive", "business development"] },
  finance: { like: ["finance", "accountant", "accounting"] },
  hr: { like: ["human resources", "recruiter", "recruiting", "talent acquisition", "people operations"], word: ["hr"] },
  operations: { like: ["operation"], word: ["ops"] },
  "cyber-security": { like: ["security", "cyber"] },
  "mobile-dev": { like: ["android", "mobile"], word: ["ios"] },
  "qa-testing": { like: ["quality assurance", "test engineer"], word: ["qa", "sdet"] },
  "customer-support": {
    // Phrases only, never the bare words "support" and "customer". Measured live on 11 Dec: with the bare words this
    // value returned 25 rows of which 7 were customer support (8 "other", 5 sales, 2 ai) because "customer" matched
    // "Large Customer Sales" and "Customer Success Manager". With the phrases below the same page is 20 of 25, and
    // every remaining off-category row is a support role filed elsewhere ("Junior IT Support Specialist",
    // "Support Engineer - APAC Risk", "Director, Customer Services").
    like: [
      "customer support",
      "customer service",
      "technical support",
      "support engineer",
      "support specialist",
      "support agent",
      "support representative",
      "help desk",
      "helpdesk",
      "call center",
      "contact center",
      "customer care",
      "service desk",
      // QA, 11 Dec: the tightened list above dropped four genuine titles - "Support Analyst", "Support Manager",
      // "Desktop Support Technician" and "Customer Success Manager" - which the loose predicate did match. Phrase
      // level again, never the bare words, so the false positives the tightening removed stay removed.
      "support analyst",
      "support manager",
      "desktop support",
      "customer success",
    ],
  },
  legal: { like: ["legal", "compliance", "counsel"] },
  healthcare: { like: ["health", "clinical"] },
  writing: { like: ["writer", "copywriter", "technical writing"] },
};

/** Functions with no canonical DB category: title phrases only. */
const EXTRA_FUNCTIONS: Record<string, Hints> = {
  consulting: { like: ["consultant", "consulting", "advisory"] },
  "strategy-management": { like: ["strategy", "strategic", "management consultant"] },
  "electrical-engineering": { like: ["electrical", "electronics", "power systems", "analog", "circuit"], word: ["rf"] },
  "hardware-embedded": { like: ["embedded", "firmware", "hardware", "fpga", "vlsi"], word: ["asic", "pcb", "rtl"] },
  "executive-admin": { like: ["executive assistant", "administrative", "office manager", "chief of staff", "personal assistant", "receptionist"] },
  "client-success": { like: ["customer success", "client success", "client services", "customer onboarding"] },
};
export const EXTRA_FUNCTION_SLUGS = Object.keys(EXTRA_FUNCTIONS);

/** UI / onboarding names and other bar slugs to canonical function slugs (a slug can map to several). */
const SLUG_ALIASES: Record<string, string[]> = {
  "software-engineering": ["software", "devops", "mobile-dev", "qa-testing"],
  "ai-data-science": ["ai-ml", "data-analytics"],
  "architecture-security": ["software", "cyber-security"],
  "strategy-and-management": ["strategy-management"],
  "technology-consulting": ["consulting"],
  "growth-digital-marketing": ["marketing"],
  "brand-content": ["marketing", "writing"],
  "product-marketing": ["marketing"],
  "accounting-audit": ["finance"],
  "corporate-finance-analysis": ["finance"],
  "product-management": ["product"],
  "design-ux": ["design"],
  "clinical-practice-operations": ["healthcare"],
  "health-informatics": ["healthcare", "data-analytics"],
  "hardware-and-embedded-systems": ["hardware-embedded"],
  "power-systems": ["electrical-engineering"],
  "executive-and-administrative": ["executive-admin"],
  "human-resource": ["hr"],
  "inside-inbound-sales": ["sales"],
  "enterprise-direct-sales": ["sales"],
  "operations-logistics": ["operations"],
  "customer-success": ["customer-support", "client-success"],
  "hardware-and-embedded": ["hardware-embedded"],
  "executive-and-admin": ["executive-admin"],
  "strategy-and-mgmt": ["strategy-management"],
  tech: ["software", "devops", "ai-ml", "mobile-dev"],
};

const LEGACY_CATEGORY_VALUES: Record<string, string[]> = { trending: ["ai", "engineering", "devops"] };

const MAX_TOKENS = 12;
// Whole word via Postgres \y (word boundary), the form /api/jobs/search already uses (title.imatch.\yAI\y). It has no
// parentheses or commas, so it is valid UNQUOTED inside or(...). A group like (^|[^a-z0-9_]) would need double quotes.
const likeClause = (p: string) => `title.ilike.%${p}%`;
const wordClause = (w: string) => `title.imatch.\\y${w}\\y`;

/** Comma-separated request value to clean tokens (lowercase [a-z0-9-], spaces and & become hyphens). */
export function parseFunctionTokens(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const t = part.trim().toLowerCase().replace(/&/g, " and ").replace(/[\s/]+/g, "-").replace(/[^a-z0-9-]/g, "").replace(/-+/g, "-").replace(/^-|-$/g, "");
    if (t && t !== "all" && !out.includes(t)) out.push(t);
    if (out.length >= MAX_TOKENS) break;
  }
  return out;
}

function slugsFor(token: string): { slugs: string[]; known: boolean } {
  if (SLUG_ALIASES[token]) return { slugs: SLUG_ALIASES[token], known: true };
  if (EXTRA_FUNCTIONS[token]) return { slugs: [token], known: true };
  const canonical = normalizeCategorySlug(token);
  const known = CANONICAL_CATEGORIES.some((c) => c.slug === canonical);
  return { slugs: [canonical], known };
}

/** One PostgREST `or` expression for a multi-select Job Function value, or null when it names nothing. */
export function jobFunctionOrExpression(raw: string | null | undefined): string | null {
  const tokens = parseFunctionTokens(raw);
  const parts = new Set<string>();
  for (const token of tokens) {
    if (LEGACY_CATEGORY_VALUES[token]) {
      parts.add(`category.in.(${LEGACY_CATEGORY_VALUES[token].join(",")})`);
      continue;
    }
    const { slugs, known } = slugsFor(token);
    if (!known) {
      // Unknown token: exact category value, or a whole-word title match. Never a bare substring.
      parts.add(`category.eq.${token}`);
      parts.add(wordClause(token.replace(/-/g, " ")));
      continue;
    }
    for (const slug of slugs) {
      if (EXTRA_FUNCTIONS[slug]) {
        const h = EXTRA_FUNCTIONS[slug];
        (h.like ?? []).forEach((p) => parts.add(likeClause(p)));
        (h.word ?? []).forEach((w) => parts.add(wordClause(w)));
        continue;
      }
      const cats = expandCategoryFilter([slug]).filter((c) => /^[a-z0-9-]+$/.test(c));
      parts.add(`category.in.(${cats.join(",")})`);
      const h = HINTS[slug];
      (h?.like ?? []).forEach((p) => parts.add(likeClause(p)));
      (h?.word ?? []).forEach((w) => parts.add(wordClause(w)));
    }
  }
  return parts.size ? Array.from(parts).join(",") : null;
}

/** Pure-JS twin for tests and client use: does a job match? (category value or title.) */
export function jobMatchesFunction(job: { title?: string | null; category?: string | null }, raw: string): boolean {
  const expr = jobFunctionOrExpression(raw);
  if (!expr) return true;
  const title = (job.title || "").toLowerCase();
  const category = (job.category || "").toLowerCase();
  return splitTopLevel(expr).some((p) => {
    if (p.startsWith("category.eq.")) return category === p.slice(12);
    if (p.startsWith("category.in.(")) return p.slice(13, -1).split(",").includes(category);
    if (p.startsWith("title.ilike.%")) return title.includes(p.slice(13, -1));
    if (p.startsWith("title.imatch.")) return new RegExp(p.slice(13).replace(/\\y/g, "\\b"), "i").test(title);
    return false;
  });
}

function splitTopLevel(expr: string): string[] {
  const out: string[] = [];
  let depth = 0, cur = "";
  for (const ch of expr) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
