/**
 * Unified Category Taxonomy for CareerMonke
 * Single source of truth for Category Pills, Specific Categories, Ingestion & API.
 */

export interface CanonicalCategory {
  slug: string;
  name: string;
  aliases: string[];
}

export const CANONICAL_CATEGORIES: CanonicalCategory[] = [
  {
    slug: "software",
    name: "Software Development",
    // "engineering-and-software" is the chip labelled "Engineering & Software" once a surface slugifies its label,
    // the same way "marketing-and-growth" arrives for the marketing chip. Without it that chip answers 400.
    aliases: ["engineering", "engineering-and-software", "technology", "architecture", "dev", "developer"],
  },
  {
    slug: "devops",
    name: "DevOps & Cloud",
    aliases: ["devops-cloud", "infrastructure", "sre", "cloud", "platform"],
  },
  {
    slug: "ai-ml",
    name: "AI & Machine Learning",
    aliases: ["ai", "ml", "artificial-intelligence", "deep-learning", "nlp", "ai-machine-learning", "machine-learning"],
  },
  {
    slug: "data-analytics",
    name: "Data & Analytics",
    aliases: ["data", "data-science", "analytics", "business-intelligence", "bi"],
  },
  {
    slug: "product",
    name: "Product Management",
    aliases: ["product-mgmt", "pm", "product-manager"],
  },
  {
    // Owner, 12 Dec: program and project managers were filed under product because there was nowhere else to put
    // them. They are a family readers search for by name, and under product they were unfindable.
    slug: "program-management",
    name: "Program & Project Management",
    aliases: ["program-and-project-management", "program-management", "project-management", "pmo", "tpm", "delivery-management"],
  },
  {
    slug: "design",
    name: "Product & UI/UX Design",
    aliases: ["art-design", "ui", "ux", "graphic-design"],
  },
  {
    slug: "marketing",
    name: "Marketing & Growth",
    aliases: ["product-marketing", "growth", "growth-marketing", "seo", "content-marketing"],
  },
  {
    slug: "sales",
    name: "Sales & Account Exec",
    aliases: ["business-dev", "bd", "account-executive", "partnerships"],
  },
  {
    slug: "finance",
    name: "Finance & Accounting",
    aliases: ["accounting", "fintech", "payroll"],
  },
  {
    slug: "hr",
    name: "HR & People Ops",
    aliases: ["hr-talent", "recruiting", "talent", "people"],
  },
  {
    slug: "operations",
    name: "Business Operations",
    aliases: ["bizops", "ops"],
  },
  {
    slug: "cyber-security",
    name: "Cyber Security & InfoSec",
    aliases: ["security", "infosec", "appsec"],
  },
  {
    slug: "mobile-dev",
    name: "Mobile Development (iOS/Android)",
    aliases: ["ios", "android", "mobile", "flutter", "react-native"],
  },
  {
    slug: "qa-testing",
    name: "Quality Assurance & QA",
    aliases: ["qa", "testing", "sdeta", "quality"],
  },
  {
    slug: "customer-support",
    name: "Customer Support & Success",
    aliases: ["customer-success", "support", "cx"],
  },
  {
    slug: "legal",
    name: "Legal & Compliance",
    aliases: ["compliance", "regulatory"],
  },
  {
    slug: "healthcare",
    name: "Healthcare & Biotech",
    aliases: ["health", "biotech", "medical"],
  },
  {
    slug: "writing",
    name: "Writing & Content Creation",
    aliases: ["writing-content", "copywriting", "technical-writing"],
  },
  {
    slug: "education",
    name: "Education & Teaching",
    aliases: ["teaching", "edtech"],
  },
  {
    slug: "logistics",
    name: "Logistics & Supply Chain",
    aliases: ["supply-chain", "warehouse", "transportation", "driving"],
  },
  {
    slug: "construction-trades",
    name: "Construction & Skilled Trades",
    aliases: ["construction", "trades", "skilled-trades"],
  },
  {
    slug: "hospitality",
    name: "Hospitality & Food Service",
    aliases: ["food-service", "restaurant", "hotel"],
  },
  {
    slug: "retail",
    name: "Retail",
    aliases: ["retail-sales", "stores"],
  },
  {
    slug: "other",
    name: "Other",
    aliases: ["something-else", "misc"],
  },
];

/** Quick pill mappings resolving to canonical slugs */
export const PILL_TO_CANONICAL: Record<string, string[]> = {
  tech: ["software", "devops", "ai-ml", "mobile-dev"],
  ai: ["ai-ml"],
  "ai-ml": ["ai-ml"],
  "ai-machine-learning": ["ai-ml"],
  design: ["design"],
  marketing: ["marketing"],
  finance: ["finance"],
  data: ["data-analytics"],
  product: ["product"],
  hr: ["hr"],
  operations: ["operations"],
  sales: ["sales"],
  "cyber-security": ["cyber-security"],
  "qa-testing": ["qa-testing"],
  "customer-support": ["customer-support"],
  legal: ["legal"],
  healthcare: ["healthcare"],
  writing: ["writing"],
  education: ["education"],
  logistics: ["logistics"],
  "construction-trades": ["construction-trades"],
  hospitality: ["hospitality"],
  retail: ["retail"],
  other: ["other"],
};

/** Normalize any incoming slug/synonym to canonical slug */
export function normalizeCategorySlug(rawSlug: string): string {
  const clean = rawSlug.trim().toLowerCase();
  for (const cat of CANONICAL_CATEGORIES) {
    if (cat.slug === clean || cat.aliases.includes(clean)) {
      return cat.slug;
    }
  }
  return clean;
}

/** One key for slug, name and alias comparison: case, spaces, underscores, "&" and "and" all fold together. */
export function normalizeCategoryKey(raw: string): string {
  return (raw || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Resolve a category as the UI sends it to a canonical slug: by slug, then by display name, then by alias.
 *
 * The UI sends slugified DISPLAY names ("marketing-and-growth" for the chip labelled "Marketing & Growth"), and the
 * taxonomy's slug is "marketing". Before this, an unrecognised value fell through to a wildcard ILIKE on category and
 * title, which matched almost nothing (7 rows for marketing-and-growth, 0 with country IN + full-time) and looked to
 * the reader like "no jobs". Returns null when the value is not a category at all.
 */
export function resolveCategorySlug(raw: string): string | null {
  const key = normalizeCategoryKey(raw);
  if (!key) return null;
  for (const cat of CANONICAL_CATEGORIES) {
    if (normalizeCategoryKey(cat.slug) === key) return cat.slug;
    if (normalizeCategoryKey(cat.name) === key) return cat.slug;
    if (cat.aliases.some((a) => normalizeCategoryKey(a) === key)) return cat.slug;
  }
  return null;
}

/**
 * The taxonomy's own name for a value, whether it arrives as a canonical slug, an alias or a display name.
 *
 * The job-function label map speaks the picker's vocabulary (engineering, ai, data); the taxonomy speaks canonical
 * slugs (software, ai-ml, data-analytics). A surface that resolves a pick to the canonical and then labels it with the
 * map falls back to the raw slug for every canonical the map does not carry - which is 24 of the 25 (18 Dec).
 * Returns null when the taxonomy does not know the value, so the caller keeps its own fallback.
 */
export function categoryDisplayName(raw: string): string | null {
  const slug = resolveCategorySlug(raw);
  if (!slug) return null;
  return CANONICAL_CATEGORIES.find((cat) => cat.slug === slug)?.name ?? null;
}

/** Expand an array of category slugs (handling aliases and pill groupings) to all matching DB slugs */
export function expandCategoryFilter(slugs: string[]): string[] {
  const expanded = new Set<string>();

  for (const slug of slugs) {
    const clean = slug.trim().toLowerCase();

    // Check if it's a pill key (e.g. 'tech')
    if (PILL_TO_CANONICAL[clean]) {
      PILL_TO_CANONICAL[clean].forEach((canonical) => {
        expanded.add(canonical);
        const entry = CANONICAL_CATEGORIES.find((c) => c.slug === canonical);
        if (entry) {
          entry.aliases.forEach((a) => expanded.add(a));
        }
      });
      continue;
    }

    // Check if canonical or alias
    const canonical = normalizeCategorySlug(clean);
    expanded.add(canonical);
    const entry = CANONICAL_CATEGORIES.find((c) => c.slug === canonical);
    if (entry) {
      entry.aliases.forEach((a) => expanded.add(a));
    }
  }

  return Array.from(expanded);
}
