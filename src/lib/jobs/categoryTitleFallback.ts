import { expandCategoryFilter } from "@/lib/taxonomy";

// Category filter for the v2 categories that still lean on a title fallback until the category backfill has run.
// The fallback matches WHOLE WORDS only (PostgREST imatch with \y word boundaries), so "Preconstruction" no longer
// matches "construction". Once the backfill has run, set CATEGORY_TITLE_FALLBACK_ENABLED to false: the filter then
// becomes category = <slug> only (index friendly, exact totals). One place, used by the search, recommended,
// service and capture filters so list and count always agree. Not an env flag: no new runtime switch.
export const CATEGORY_TITLE_FALLBACK_ENABLED = true;

const DATA_TERMS = ["data engineer", "data scientist", "data analyst", "data analytics", "data science", "data architect", "data warehouse", "data platform", "big data", "database"];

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
  // 12 Dec, main: "database" stays in the data list. It is a whole phrase, not the bare "data" the rule above rules
  // out, and dropping it lost real rows - fixture job 108 "Database Administrator" (remote, category engineering) is
  // the row sourceVisibility.postgrest.test.ts proves was in category=data before this change. Bare "data" stays out
  // because it is what served a Data Center Technician and every "Data ..." place name.
  //
  // Both keys are built from DATA_TERMS on purpose. normalizeCategorySlug maps "data" to "data-analytics", so the
  // job-function filter reads the data-analytics list while /api/jobs/search reads the data list for the same chip.
  // Two hand-kept copies of one list is how "database" got into one and not the other; there is now one array.
  data: DATA_TERMS,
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
  // 12 Dec: the slugs that still had a hardcoded branch with its own title substrings. cyber-security said "title
  // contains security", which served a product marketing manager and three Security Guard rows; data-analytics said
  // "title contains data ", which served a Data Center Technician. Same vocabulary as every other list here, so one
  // word has one definition no matter which route or branch reaches it.
  "cyber-security": ["security engineer", "security analyst", "security architect", "security specialist", "security operations", "security consultant", "cybersecurity", "cyber security", "cyber defense", "cyber defence", "cyber", "infosec", "appsec", "soc analyst", "threat intelligence", "vulnerability", "penetration test"],
  "data-analytics": [...DATA_TERMS, "analytics engineer", "business intelligence"],
  operations: ["operations", "operations manager", "operations analyst", "operations associate", "operations coordinator", "head of operations", "business operations", "bizops", "ops"],
  "customer-support": ["customer support", "support engineer", "technical support", "customer success", "customer service", "help desk", "client support"],
  legal: ["counsel", "lawyer", "paralegal", "legal", "compliance officer", "compliance"],
  healthcare: ["nurse", "physician", "clinical", "pharmacist", "healthcare", "medical", "patient care"],
};

/**
 * The or() clause for a slug that maps to several stored category values: the expanded values by equality, plus the
 * slug's phrases as whole-word title matches. This is the shape the job-function filter already uses, exposed here so
 * the category branches can stop carrying their own substrings.
 */
export function categoryValuesOrClause(slug: string): string | null {
  const terms = CATEGORY_TITLE_FALLBACK_TERMS[slug];
  if (!terms) return null;
  const values = expandCategoryFilter([slug]).filter((v) => /^[a-z0-9-]+$/.test(v));
  return [`category.in.(${values.join(",")})`, ...terms.map((t) => `title.imatch.\\y${t}\\y`)].join(",");
}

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
