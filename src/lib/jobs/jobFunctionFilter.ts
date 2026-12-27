/**
 * Job Function filter v2 (multi-select, resolved slugs, no substring noise). Flag JOB_FUNCTION_FILTER_V2_ENABLED, default OFF.
 *
 * Old behavior for `category=hr` fell to `category.ilike.%hr%,title.ilike.%hr%`, which matches "Three", "Shrink", "Chrome".
 * V2 resolves each comma-separated token to exact DB category values (canonical slug + its aliases). One `or()`
 * across tokens (multi-select is an OR inside the facet; callers AND it with every other filter).
 *
 * 12 Dec: the title hints are no longer ORed in for a slug that has category values. They were a bridge for a sparse
 * category column and truncated chip counts, both since fixed, and they made a chip return rows from other
 * categories - the defect this filter exists to remove. The six EXTRA_FUNCTIONS keep their phrase lists: those slugs
 * have no DB category value, so a title phrase is the only way to express them.
 * Clauses are built only from the constants below, never from request text, except an unknown token, which is
 * reduced to [a-z0-9-] and matched as a whole word only.
 *
 * The six extra functions (consulting, strategy-management, electrical-engineering, hardware-embedded, executive-admin,
 * client-success) have NO known DB category value: they match by title phrase only. Phrase lists are agent-proposed.
 */
import { CANONICAL_CATEGORIES, expandCategoryFilter, normalizeCategorySlug } from "@/lib/taxonomy";
import { collapseTitleBranches } from "@/lib/jobs/titleClauseCollapse";

export const JOB_FUNCTION_FILTER_FLAG = "JOB_FUNCTION_FILTER_V2_ENABLED";
export const jobFunctionFilterEnabled = (v: string | undefined | null): boolean => v === "true";

interface Hints { cats?: string[]; like?: string[]; word?: string[] }

/** Title hints per function slug. `word` = whole-word regex, `like` = substring (>= 5 letters or a multi-word phrase).
 *  Nothing reads this table on the query path any more: a slug with a stored category value is answered by
 *  `category.in.(...)` alone. It is kept as the record of which words a slug's titles use, and because turning the
 *  bridge back on is a one-line change. Exported so the unused-variable gate stays honest without a disable. */
export const HINTS: Record<string, Hints> = {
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
  "qa-testing": { like: ["quality assurance", "test engineer"], word: ["qa", "sdet"] },
  "customer-support": { like: ["support", "customer"] },
  legal: { like: ["legal", "compliance", "counsel"] },
  healthcare: { like: ["health", "clinical"] },
  writing: { like: ["writer", "copywriter", "technical writing"] },
};

/** Functions with no stored category value: title phrases are the only way to express them.
 *
 *  The first six have no canonical DB category at all. `cyber-security` and `mobile-dev` are canonical slugs
 *  whose values do not appear in the data yet - `/api/jobs/categories` returns 23 stored values and neither slug
 *  is among them - so they live here for the same reason. Without their phrase lists the "Cyber Security" pill in
 *  CategoryPillBar and every `category=mobile-dev` link would answer with zero rows.
 *
 *  RECONCILE IF THE DATA ARRIVES: if a real category value for either slug is ever stored, the phrase list stops
 *  being the only source and the two must be reconciled - the slug moves out of this map and is answered by
 *  `category.in.(...)` alone, the same as every other canonical slug. Leaving both in place is the defect where
 *  one fact lives in two places. */
const EXTRA_FUNCTIONS: Record<string, Hints> = {
  consulting: { like: ["consultant", "consulting", "advisory"] },
  "strategy-management": { like: ["strategy", "strategic", "management consultant"] },
  "electrical-engineering": { like: ["electrical", "electronics", "power systems", "analog", "circuit"], word: ["rf"] },
  "hardware-embedded": { like: ["embedded", "firmware", "hardware", "fpga", "vlsi"], word: ["asic", "pcb", "rtl"] },
  "executive-admin": { like: ["executive assistant", "administrative", "office manager", "chief of staff", "personal assistant", "receptionist"] },
  "client-success": { like: ["customer success", "client success", "client services", "customer onboarding"] },
  "cyber-security": { like: ["security", "cyber"] },
  "mobile-dev": { like: ["android", "mobile"], word: ["ios"] },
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
      // The chip is the stored category. Its title hints used to be ORed in as a bridge while the stored category
      // column was sparse and the chip counts were truncated; both were fixed (#1943), so the bridge became the
      // reason a page mixes categories: "Policy Design Lead, Health" answered category=healthcare because of
      // "health" while being stored as design. A chip that means what it says is worth more than a wider one that
      // does not, and the ingest classifier now puts those rows in their real category instead (#1955).
      //
      // HINTS stays in the file because it records which words a slug's titles use, and because turning the bridge
      // back on is a one-line change here if a chip ever needs it again. Nothing reads it on this path: a slug with
      // no stored category value is answered by its phrase list in EXTRA_FUNCTIONS instead.
      const cats = expandCategoryFilter([slug]).filter((c) => /^[a-z0-9-]+$/.test(c));
      parts.add(`category.in.(${cats.join(",")})`);
    }
  }
  // One title predicate instead of one per hint (22 Dec). The twin reads this string, so it follows the collapse.
  return parts.size ? collapseTitleBranches(Array.from(parts)).join(",") : null;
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
