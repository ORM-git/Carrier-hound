import { expandCategoryFilter, resolveCategorySlug } from "@/lib/taxonomy";
// OFF, 12 Dec. The title fallback padded pages with rows from other categories, and the chip counts never included
// them, so the two disagreed by design.
//
// Measured on live, page 1, limit 25, each row checked against its own category field: category=healthcare returned
// 20 healthcare rows and 5 others, legal 18 of 25, operations 17 of 25, customer-support 22 of 25 wrong. The cause is
// this fallback: `category = <slug> OR title matches a term`, so a row stored as design whose title says "Health
// Policy Design Lead" answered the healthcare chip. The counts come from job_category_counts, a group-by on the
// stored value, so the chip said one thing and the page showed another - the owner's own report was a chip reading 1
// beside a page of 25.
//
// The filter is now the category itself. Every chip has thousands of stored rows behind it (healthcare 50,195, legal
// 5,484, the smallest live one writing at 1,282), so no chip goes empty; a thin one answers a short last page, which
// is honest, instead of a padded page, which is not. The cost is stated in the PR that turned this off: a row whose
// title says Nurse but whose stored category is other leaves the healthcare chip until the category backfill runs.
//
// The term lists stay, and stay tested, because turning this back on is a one-line change if a chip ever needs the
// bridge again. The fallback matches WHOLE WORDS only (PostgREST imatch with \y word boundaries), so
// "Preconstruction" never matched "construction". One place, used by the search, recommended, service and capture
// filters, so the list and its count cannot take different definitions. Not an env flag: no new runtime switch.
export const CATEGORY_TITLE_FALLBACK_ENABLED = false;

export const CATEGORY_TITLE_FALLBACK_TERMS: Record<string, string[]> = {
  education: ["education", "teacher", "teaching"],
  logistics: ["logistics", "warehouse", "supply chain"],
  "construction-trades": ["construction", "electrician", "plumber"],
  hospitality: ["hospitality", "hotel", "restaurant"],
  retail: ["retail", "cashier", "store manager"],
  // Owner, 11 Dec: six live chips had no branch in any of the four filter chains, so they fell to the accidental
  // else - a raw `category.ilike.%slug%,title.ilike.%slug%` substring with no term list and no word boundary. That
  // made "Christian" an hr job and "production" a product job. These lists are whole-word matched and the slug's own
  // category value is kept exactly, the same shape as the five bridged slugs above.
  // Measured before this (11 Dec): product 52.4% of its matches wrong, hr 25.5%, design 5.3%, sales 5.1%,
  // finance 5.0%, marketing 2.7%.
  marketing: ["marketing", "seo", "demand generation", "social media", "brand manager", "content marketing", "growth marketing", "email marketing"],
  sales: ["sales", "account executive", "business development", "sales representative", "sales manager", "inside sales", "account manager", "bdr", "sdr"],
  finance: ["finance", "financial", "accountant", "accounting", "controller", "treasury", "fp&a", "financial analyst", "bookkeeper"],
  // Phrases only: a bare "product" is what turned "production" into a product job.
  product: ["product manager", "product owner", "product management", "product lead", "product analyst", "product designer", "head of product", "product operations", "product marketing", "director of product", "vp product"],
  // 13 Dec: the delivery family the classifier now sends here. Product manager is NOT in this list - it stays a
  // product title, and a chip term that disagrees with the classifier is how a row becomes unexplainable.
  "program-management": ["program manager", "programme manager", "program management", "programme management",
    "technical program manager", "technical programme manager", "technical program", "tpm", "scrum master", "scrum",
    "delivery manager", "delivery lead", "delivery management", "pmo", "project coordinator", "project planner",
    "program coordinator", "programme coordinator", "project lead", "program lead", "project administrator",
    "program administrator", "project specialist", "release train engineer",
    "projektleiter", "projektmanager", "projektmanagement"],
  design: ["designer", "design", "ux", "ui", "graphic design", "product design", "visual design", "interaction design", "design lead", "design system"],
  hr: ["human resources", "human resource", "recruiter", "recruiting", "recruitment", "talent acquisition", "people operations", "people ops", "people partner", "head of people", "talent partner", "hr", "hrbp", "hr manager", "hr generalist", "payroll", "compensation", "employee relations", "learning and development", "hris"],
  // Owner, 11 Dec: mobile-dev was the last live chip with no branch anywhere, so it fell to the same raw
  // `category.ilike.%mobile-dev%,title.ilike.%mobile-dev%` substring. That unindexed OR is what made
  // /api/jobs/recommended?category=mobile-dev burn its pool budget and answer 503 while the search path found 50
  // rows for the same slug in 1.2s. Terms are platform phrases, never a bare "mobile": "Mobile, AL" is a place.
  "mobile-dev": ["mobile developer", "mobile engineer", "mobile app", "mobile application", "ios", "android", "react native", "flutter"],
  // 12 Dec: the slugs a canonical chip expands INTO were the remaining raw-substring fallthroughs, so
  // category=mobile-dev reached "mobile" and served an AI engineer whose team was called Web&Mobile,
  // data-analytics reached "data" and served a Data Center Technician, and cyber-security reached
  // "security" and served a product marketing manager. Phrases only, never a bare "data" or "mobile".
  // "database administrator" and the analytics-manager phrases are here because the old substring match covered them
  // and a DBA is a data role: the re-record named row ...-108 "Database Administrator" (stored as engineering) as the
  // one the first version of this list dropped. Whole phrases, so "database" alone cannot pull in "Database Marketing".
  data: ["data engineer", "data scientist", "data analyst", "data analytics", "data science", "data architect", "data warehouse", "data platform", "big data", "database administrator", "database engineer", "database developer", "dba", "analytics manager", "analytics engineer", "business intelligence"],
  "data-science": ["data scientist", "data science", "applied scientist", "machine learning scientist"],
  analytics: ["analytics", "analytics engineer", "product analyst", "business intelligence", "reporting analyst"],
  "business-intelligence": ["business intelligence", "bi developer", "bi analyst", "power bi", "tableau"],
  bi: ["business intelligence", "bi developer", "bi analyst", "power bi", "tableau"],
  security: ["security engineer", "security analyst", "security architect", "security specialist", "security operations", "security consultant", "cybersecurity", "cyber security", "cyber defense", "cyber defence", "cyber", "infosec", "appsec", "soc analyst", "threat intelligence", "vulnerability", "penetration test"],
  infosec: ["infosec", "information security", "security engineer", "security analyst"],
  appsec: ["appsec", "application security"],
  mobile: ["mobile developer", "mobile engineer", "mobile app", "mobile application", "ios developer", "android developer", "android", "ios", "react native", "flutter"],
  ios: ["ios developer", "ios engineer", "ios"],
  android: ["android developer", "android engineer", "android"],
  flutter: ["flutter"],
  "react-native": ["react native"],
  // 12 Dec: hr, logistics and marketing expand into member slugs too (hr-talent, recruiting, talent, people;
  // supply-chain, warehouse, transportation, driving; product-marketing, growth, growth-marketing, seo,
  // content-marketing). Those had no term list, so each fell to the raw category.ilike.%slug%,title.ilike.%slug%
  // else - the predicate shape that makes hr and logistics cost about fifty times an engineering query, because the
  // planner walks the newest-first index discarding most of the rows it reads. Whole phrases, same shape as above.
  // 12 Dec: the last slugs still matching on a raw substring. operations matched "DevOps" on %ops%, which is why a
  // Healthcare reader saw 7 healthcare rows and 18 others while the catalog said 1. Whole words and whole phrases
  // only, and the catalog counts with this same list (countCategories below), so the chip and the page agree.
  operations: ["operations", "operation", "operational", "ops", "business operations", "revenue operations", "process improvement"],
  "customer-support": ["customer support", "customer service", "customer success", "customer experience", "technical support", "support engineer", "support specialist", "support analyst", "support agent", "support representative", "support", "help desk", "call center", "contact center", "client support"],
  legal: ["legal", "compliance", "regulatory", "paralegal", "counsel", "attorney", "lawyer", "contracts manager", "contract manager"],
  healthcare: ["healthcare", "health", "clinical", "medical", "nurse", "nursing", "pharma", "pharmaceutical", "biotech", "patient", "physician", "hospital", "therapist"],
  // "ai" is whole-word only, so "Airtel" and "Air India" stay out; the phrases carry the rest of the field.
  // "genai" and "gen ai" are here because a whole word cannot match "GenAI" as one token the way the old %ai%
  // substring could, and "ml engineer" for the same reason: the titles say ML, not machine learning.
  ai: ["ai", "artificial intelligence", "machine learning", "deep learning", "llm", "nlp", "generative ai", "genai", "gen ai", "computer vision", "mlops", "ai engineer", "ai researcher", "ai scientist", "ai developer", "ml engineer"],
  // The canonical keys the data values resolve to: a chip's value is "ai"/"data", the taxonomy slug is "ai-ml"/
  // "data-analytics", and both reach this ladder.
  "ai-ml": ["ai", "artificial intelligence", "machine learning", "deep learning", "llm", "nlp", "generative ai", "genai", "gen ai", "computer vision", "mlops", "ai engineer", "ai researcher", "ai scientist", "ai developer", "ml engineer"],
  "data-analytics": ["data engineer", "data scientist", "data analyst", "data analytics", "data science", "data architect", "data warehouse", "data platform", "big data", "database administrator", "database engineer", "database developer", "dba", "analytics manager", "analytics engineer", "business intelligence"],
  "hr-talent": ["recruiter", "recruiting", "talent acquisition", "talent partner", "people operations", "hr business partner"],
  recruiting: ["recruiter", "recruiting", "recruitment", "talent acquisition"],
  talent: ["talent acquisition", "talent partner", "talent management"],
  people: ["people operations", "people ops", "people partner", "head of people"],
  "supply-chain": ["supply chain", "logistics", "procurement", "sourcing", "inventory"],
  warehouse: ["warehouse", "fulfilment", "fulfillment", "distribution center"],
  transportation: ["transportation", "freight", "fleet", "dispatch"],
  driving: ["driver", "driving", "cdl"],
  "product-marketing": ["product marketing", "go to market", "gtm"],
  growth: ["growth marketing", "growth manager", "growth engineer", "demand generation"],
  "growth-marketing": ["growth marketing", "demand generation", "performance marketing"],
  seo: ["seo", "search engine optimization", "content marketing"],
  "content-marketing": ["content marketing", "content strategist", "copywriter"],
};

/**
 * The slugs that get a term-list branch because they are live chips. Every filter chain checks this before its
 * accidental else, so a chip can never fall through to a raw substring again.
 */
export const TERM_LIST_CATEGORY_SLUGS: ReadonlySet<string> = new Set(Object.keys(CATEGORY_TITLE_FALLBACK_TERMS));

/** The or() clause string, or null when the slug has no fallback or the fallback is off (caller then uses eq). */
export function categoryFallbackOrClause(slug: string, enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED): string | null {
  const terms = CATEGORY_TITLE_FALLBACK_TERMS[slug];
  if (!terms || !enabled) return null;
  return [`category.eq.${slug}`, ...terms.map((t) => `title.imatch.\\y${t}\\y`)].join(",");
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyCategoryFallback(query: any, slug: string, enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED): any {
  const clause = categoryFallbackOrClause(slug, enabled);
  return clause ? query.or(clause) : query.eq("category", slug);
}

/**
 * One definition of what a category filter selects, shared by the feed and by the catalog that counts it.
 *
 * Owner report, 12 Dec: /api/jobs/categories counted rows by their stored category value while the feed selected
 * `category = slug OR title matches a term list`, so the chip said Healthcare 1 and the page returned 25 rows. The
 * catalog's own comment claimed the list and the results agreed "by construction" - true before the title fallbacks
 * existed, false after. Two implementations that agree today are the defect; this is the single spec both sides are
 * meant to read - the catalog now counts through it on both of its paths (see countCategories and
 * countCategoriesFromValueCounts below).
 */
export type CategoryFilterSpec = { categories: string[]; terms: string[] };

/** Values the data uses for a chip whose taxonomy entry does not list them (there is no "engineering" canonical). */
const EXTRA_CATEGORY_VALUES: Record<string, string[]> = {
  engineering: ["engineering", "software"],
  software: ["engineering", "software"],
};

/** Pills that select a set of categories rather than one. */
const PILL_CATEGORY_VALUES: Record<string, string[]> = {
  trending: ["ai", "engineering", "devops"],
  tech: ["engineering", "devops", "ai", "software"],
};

/**
 * Slugs the taxonomy declares but ingestion never writes, so no stored row can ever carry them.
 *
 * `cyber-security` and `mobile-dev` are canonical slugs (src/lib/taxonomy.ts) that detectCategory never emits:
 * security titles land in `devops`, mobile titles in `engineering`. The strict value match therefore returns nothing,
 * and the never-empty widening that keeps the feed from dead-ending then fills the page with other categories' jobs -
 * measured live on 13 Dec: category=cyber-security answered 25 rows from ai, devops, engineering, other, product and
 * program-management, and category=mobile-dev answered construction-trades, healthcare and marketing. Wrong jobs
 * under a category URL are worse than none, because they look like an answer.
 *
 * These two are answered instead from the rows that really exist, by whole-word title terms and nothing else. The
 * terms are deliberately specific: no bare "security" (that is every guard and every building) and no bare "mobile"
 * (that is "Mobile, AL" and "Mobile Home Sales"). Measured over all 681,276 active rows with these exact terms and
 * this exact matcher: cyber-security 4,680 rows (4,151 stored devops, 529 other), mobile-dev 799 (775 engineering,
 * 24 other), and zero physical-security rows - no Security Guard, Security Officer, Armed Security Floater or
 * Security Technician.
 *
 * This is a bridge, not a taxonomy: whether security and mobile become real selectable categories is the owner's
 * decision, and when he makes it these lists are what the ingest rules get.
 */
const BRIDGED_SLUG_TERMS: Record<string, string[]> = {
  "cyber-security": [
    "security engineer", "security analyst", "information security", "infosec", "appsec", "cyber", "cybersecurity",
    "soc analyst", "penetration test", "security architect", "security consultant", "security specialist",
    "security operations", "threat", "vulnerability", "red team", "blue team",
  ],
  "mobile-dev": [
    "mobile developer", "mobile engineer", "mobile app", "ios developer", "ios engineer",
    "android developer", "android engineer", "react native", "flutter",
  ],
};

/** Slugs whose filter is not a category at all: they have their own branch in every chain. */
const NON_CATEGORY_SLUGS = new Set(["internships", "remote", "fresher", "other"]);

/**
 * The predicate behind `category=<slug>`: which stored category values it selects, and which title terms also count.
 * Null means "not this module's business" - the caller keeps its own branch for it.
 */
export function categoryFilterSpec(rawSlug: string, enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED): CategoryFilterSpec | null {
  const slug = (rawSlug || "").trim().toLowerCase();
  if (!slug || slug === "all" || NON_CATEGORY_SLUGS.has(slug)) return null;
  if (PILL_CATEGORY_VALUES[slug]) return { categories: [...PILL_CATEGORY_VALUES[slug]], terms: [] };
  const canonical = resolveCategorySlug(slug) ?? slug;
  const values = new Set<string>([slug, canonical]);
  for (const v of expandCategoryFilter([canonical])) values.add(v);
  for (const v of EXTRA_CATEGORY_VALUES[canonical] ?? []) values.add(v);
  for (const v of EXTRA_CATEGORY_VALUES[slug] ?? []) values.add(v);
  const categories = Array.from(values).filter((v) => /^[a-z0-9-]+$/.test(v));
  // The terms are the union over the chip and every value it covers, not one key. A chip id and the list's key are
  // not always the same string: the reader clicks "cyber-security" while the list is keyed security/infosec/appsec,
  // so a single-key lookup made the 17-term security list unreachable from the chip and the page came back empty.
  const terms: string[] = [];
  if (enabled) {
    const seen = new Set<string>();
    for (const key of [slug, canonical, ...categories]) {
      for (const term of CATEGORY_TITLE_FALLBACK_TERMS[key] ?? []) {
        if (seen.has(term)) continue;
        seen.add(term);
        terms.push(term);
      }
    }
  }
  // A bridged slug is answered by its terms whatever the flag says: it has no stored rows to select, so the terms
  // are the only honest predicate it has. Every other slug keeps the flag's answer, because for them the terms
  // padded pages with rows that belong to another category (see CATEGORY_TITLE_FALLBACK_ENABLED).
  const bridged = BRIDGED_SLUG_TERMS[slug] ?? BRIDGED_SLUG_TERMS[canonical] ?? [];
  if (bridged.length) {
    for (const term of bridged) if (!terms.includes(term)) terms.push(term);
  }
  return { categories, terms };
}

/** The PostgREST `or()` clause for a spec: category values, then whole-word title terms. Never an `ilike`. */
export function categoryFilterOrClause(spec: CategoryFilterSpec): string {
  return [
    ...spec.categories.map((v) => `category.eq.${v}`),
    ...spec.terms.map((t) => `title.imatch.\\y${t}\\y`),
  ].join(",");
}

/**
 * The same count, from counts per stored value instead of rows.
 *
 * /api/jobs/categories gets its numbers from one `group by category` in the database (`job_category_counts`), which
 * has no titles to match. A chip is still counted by the predicate its click applies: every stored value the chip's
 * spec selects is summed into it. With the title fallback off - where it is today - that is exact, because the spec
 * is values only. With it on, the terms cannot be counted from values alone, and the row-level twin above is the
 * honest path.
 *
 * A chip the spec does not describe ("other", the multi-value pills, a value the taxonomy has never heard of) keeps
 * its own stored count, so no option in the drawer is ever counted as zero by accident.
 */
export function countCategoriesFromValueCounts(
  valueCounts: Readonly<Record<string, number>>,
  slugs: ReadonlyArray<string>,
  enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED,
): Record<string, number> {
  const normalized = new Map<string, number>();
  for (const [raw, n] of Object.entries(valueCounts || {})) {
    const id = (raw || "").trim().toLowerCase();
    if (!id) continue;
    normalized.set(id, (normalized.get(id) || 0) + (Number(n) || 0));
  }
  const out: Record<string, number> = {};
  for (const slug of slugs) {
    const id = (slug || "").trim().toLowerCase();
    if (!id) continue;
    const spec = categoryFilterSpec(id, enabled);
    if (!spec) {
      out[id] = (out[id] || 0) + (normalized.get(id) || 0);
      continue;
    }
    let total = 0;
    for (const value of spec.categories) total += normalized.get(value) || 0;
    out[id] = (out[id] || 0) + total;
  }
  return out;
}

const termRegexCache = new Map<string, RegExp>();
function termRegex(term: string): RegExp {
  let re = termRegexCache.get(term);
  if (!re) {
    re = new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    termRegexCache.set(term, re);
  }
  return re;
}

/** The JS twin of the clause above: does this row belong to the category the spec describes? */
export function matchesCategorySpec(row: { category?: string | null; title?: string | null }, spec: CategoryFilterSpec): boolean {
  const category = (row.category || "").trim().toLowerCase();
  if (spec.categories.includes(category)) return true;
  if (spec.terms.length === 0) return false;
  const title = row.title || "";
  return spec.terms.some((t) => termRegex(t).test(title));
}

/**
 * Counts rows per category using the same specs the feed queries with. One pass, with the terms indexed by their
 * first word, so a caller can afford to count titles as well as category values.
 *
 * Wired into /api/jobs/categories for the scan path, and its twin countCategoriesFromValueCounts for the exact path,
 * so a chip is counted by the predicate its click applies. Both read categoryFilterSpec, the same spec the feed
 * queries with, so the chip and the page cannot disagree.
 *
 * Rows can belong to more than one category (a "Health Data Analyst" is healthcare by title and data by value), and
 * they are counted under each: that is what the reader sees when they pick either chip.
 */
export function countCategories(
  rows: ReadonlyArray<{ category?: string | null; title?: string | null }>,
  slugs: ReadonlyArray<string>,
  enabled: boolean = CATEGORY_TITLE_FALLBACK_ENABLED,
): Record<string, number> {
  const specs = slugs.map((slug) => ({ slug, spec: categoryFilterSpec(slug, enabled) })).filter((e) => e.spec);
  const byCategory = new Map<string, number[]>();
  const byWord = new Map<string, number[]>();
  const byPhraseStart = new Map<string, Array<{ index: number; phrase: string }>>();
  specs.forEach((entry, index) => {
    const spec = entry.spec!;
    for (const value of spec.categories) {
      const list = byCategory.get(value) ?? [];
      list.push(index);
      byCategory.set(value, list);
    }
    for (const term of spec.terms) {
      const lower = term.toLowerCase();
      if (/^[a-z0-9+#&]+$/.test(lower)) {
        const list = byWord.get(lower) ?? [];
        list.push(index);
        byWord.set(lower, list);
      } else {
        const first = lower.split(/[^a-z0-9+#&]+/).filter(Boolean)[0] || lower;
        const list = byPhraseStart.get(first) ?? [];
        list.push({ index, phrase: lower });
        byPhraseStart.set(first, list);
      }
    }
  });

  const counts: Record<string, number> = {};
  for (const entry of specs) counts[entry.slug] = 0;
  // A slug the spec does not describe ("other", the pills) is counted by its own stored value, the same rule its twin
  // countCategoriesFromValueCounts applies, so both paths agree on every option in the drawer.
  const plainSlugs = slugs.map((s) => (s || "").trim().toLowerCase()).filter((s) => s && !categoryFilterSpec(s, enabled));
  for (const slug of plainSlugs) counts[slug] = 0;

  for (const row of rows) {
    const hits = new Set<number>();
    const category = (row.category || "").trim().toLowerCase();
    for (const index of byCategory.get(category) ?? []) hits.add(index);
    const title = (row.title || "").toLowerCase();
    if (title) {
      for (const word of title.split(/[^a-z0-9+#&]+/)) {
        if (!word) continue;
        for (const index of byWord.get(word) ?? []) hits.add(index);
        for (const entry of byPhraseStart.get(word) ?? []) {
          if (title.includes(entry.phrase)) hits.add(entry.index);
        }
      }
    }
    for (const index of hits) counts[specs[index].slug] += 1;
    if (plainSlugs.length && category && plainSlugs.includes(category)) counts[category] += 1;
  }
  return counts;
}
