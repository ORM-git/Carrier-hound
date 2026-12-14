/**
 * Related job titles for search. No AI: a small curated, versioned synonym table plus a token-overlap rule.
 * Pure and deterministic. Output is bounded (MAX_RELATED_PATTERNS) so a search never fans out into a heavy query.
 *
 * Used only for TITLE matching (never company or description), so it adds no paid-data oracle.
 */
export const RELATED_TITLES_VERSION = "2026-12-08.1";
export const MAX_RELATED_PATTERNS = 8;

// Each group lists titles that mean nearly the same job. A query that equals, or contains, any member of a group
// is expanded with the other members.
const GROUPS: string[][] = [
  // Engineering, field and industrial
  ["field engineer", "field service engineer", "service engineer", "site engineer", "field technician", "installation engineer", "commissioning engineer"],
  ["mechanical engineer", "design engineer", "manufacturing engineer", "product engineer"],
  ["electrical engineer", "electronics engineer", "power engineer", "controls engineer"],
  ["civil engineer", "structural engineer", "site engineer", "construction engineer"],
  ["quality engineer", "quality assurance engineer", "quality control engineer", "qa engineer", "test engineer"],
  ["maintenance engineer", "reliability engineer", "plant engineer", "maintenance technician"],
  ["process engineer", "chemical engineer", "production engineer"],
  ["project engineer", "project manager", "project coordinator"],
  // Media and creative
  ["photographer", "news photographer", "photo editor", "photojournalist", "videographer", "photography", "photo producer", "visual journalist"],
  ["videographer", "video editor", "video producer", "photographer", "motion graphics designer", "cinematographer"],
  ["journalist", "reporter", "news editor", "producer", "correspondent", "photojournalist"],
  // Software and data
  ["software engineer", "software developer", "programmer", "application developer", "backend engineer", "full stack engineer"],
  ["frontend engineer", "front end developer", "ui engineer", "web developer"],
  ["backend engineer", "backend developer", "server engineer", "api engineer"],
  ["full stack developer", "full stack engineer", "software engineer"],
  ["mobile developer", "ios developer", "android developer", "mobile engineer"],
  ["devops engineer", "site reliability engineer", "platform engineer", "cloud engineer", "infrastructure engineer"],
  ["data engineer", "analytics engineer", "etl developer", "big data engineer"],
  ["data scientist", "machine learning engineer", "applied scientist", "research scientist"],
  ["data analyst", "business analyst", "analytics analyst", "bi analyst", "reporting analyst"],
  ["qa engineer", "software tester", "test engineer", "sdet", "quality assurance engineer"],
  ["security engineer", "cybersecurity engineer", "information security analyst", "security analyst"],
  ["product manager", "product owner", "technical product manager"],
  // 13 Dec: program and project management became its own category (ffbf210) and these titles were left in the product
  // group, so a program manager was expanded into product roles by name.
  ["program manager", "project manager", "technical program manager", "tpm", "scrum master", "delivery manager", "pmo",
    "project coordinator", "project lead", "program lead", "delivery lead", "project planner", "release train engineer"],
  ["ux designer", "ui designer", "product designer", "user experience designer", "interaction designer"],
  ["graphic designer", "visual designer", "brand designer", "creative designer"],
  ["technical writer", "documentation specialist", "content writer"],
  ["systems administrator", "system administrator", "it administrator", "network administrator", "it support engineer"],
  ["it support", "help desk", "desktop support", "technical support engineer", "service desk analyst"],
  // Sales, marketing, customer
  ["sales representative", "sales executive", "account executive", "business development representative", "sales associate"],
  ["business development manager", "business development executive", "sales manager", "partnerships manager"],
  ["account manager", "customer success manager", "client manager", "relationship manager"],
  ["customer support", "customer service representative", "customer care executive", "support specialist", "customer success"],
  ["marketing manager", "digital marketing manager", "growth manager", "brand manager"],
  ["digital marketing", "performance marketing", "seo specialist", "social media manager", "content marketing"],
  ["content writer", "copywriter", "content strategist", "editor"],
  ["inside sales", "telesales", "sales development representative", "lead generation specialist"],
  // Operations, supply chain, admin
  ["operations manager", "operations executive", "operations analyst", "operations coordinator"],
  ["supply chain", "logistics coordinator", "logistics manager", "procurement specialist", "supply planner"],
  ["warehouse associate", "warehouse supervisor", "inventory associate", "material handler", "storekeeper"],
  ["procurement manager", "purchasing manager", "buyer", "sourcing specialist"],
  ["administrative assistant", "office administrator", "executive assistant", "receptionist", "office coordinator"],
  ["project coordinator", "program coordinator", "project administrator", "project assistant"],
  ["driver", "delivery driver", "truck driver", "courier"],
  // Finance, legal, HR
  ["accountant", "accounts executive", "bookkeeper", "accounts payable", "accounts receivable", "financial accountant"],
  ["financial analyst", "finance analyst", "fp&a analyst", "investment analyst"],
  ["auditor", "internal auditor", "audit associate", "compliance analyst"],
  ["hr manager", "human resources manager", "hr generalist", "people operations", "hr business partner"],
  ["recruiter", "talent acquisition", "talent acquisition specialist", "technical recruiter", "recruitment consultant"],
  ["paralegal", "legal assistant", "legal analyst", "legal counsel", "compliance officer"],
  // Healthcare and education
  ["nurse", "registered nurse", "staff nurse", "nursing assistant", "clinical nurse"],
  ["caregiver", "care assistant", "home health aide", "personal care assistant", "support worker"],
  ["medical assistant", "clinic assistant", "patient care technician", "healthcare assistant"],
  ["pharmacist", "pharmacy technician", "clinical pharmacist", "pharmacy assistant"],
  ["physician", "doctor", "medical officer", "general practitioner", "clinician"],
  ["lab technician", "laboratory technician", "medical laboratory technologist", "phlebotomist", "clinical research associate"],
  ["teacher", "instructor", "lecturer", "tutor", "trainer", "educator"],
  ["teaching assistant", "classroom assistant", "school assistant", "learning support assistant"],
  // Hospitality, retail, food, trades
  ["event coordinator", "event manager", "event planner", "events specialist", "meetings and events specialist", "conference coordinator"],
  ["hotel manager", "front desk agent", "front office executive", "guest service agent", "hospitality manager"],
  ["chef", "cook", "sous chef", "line cook", "kitchen manager"],
  ["server", "waiter", "waitress", "restaurant server", "food and beverage associate", "bartender"],
  ["store manager", "retail manager", "shop manager", "assistant store manager"],
  ["retail associate", "sales associate", "cashier", "store associate", "retail sales assistant"],
  ["electrician", "electrical technician", "maintenance electrician", "wireman"],
  ["plumber", "pipefitter", "plumbing technician", "hvac technician"],
  ["welder", "fabricator", "metal fabricator", "welding technician"],
  ["machine operator", "production operator", "cnc operator", "assembly operator", "production associate"],
  ["security guard", "security officer", "patrol officer", "loss prevention officer"],
  ["cleaner", "janitor", "housekeeper", "custodian", "housekeeping attendant"],
  ["mechanic", "automotive technician", "service technician", "diesel mechanic", "auto mechanic"],
  ["construction worker", "construction laborer", "site supervisor", "foreman"],
];

const STOPWORDS = new Set(["a", "an", "and", "the", "of", "for", "in", "at", "to", "with", "or", "jobs", "job", "role", "roles", "hiring", "work", "senior", "junior", "sr", "jr", "lead", "intern", "remote"]);
// Words that match thousands of unrelated titles on their own: never a standalone related pattern.
const GENERIC = new Set(["engineer", "manager", "specialist", "associate", "executive", "analyst", "assistant", "officer", "coordinator", "developer", "technician", "representative", "consultant", "administrator", "supervisor", "operator"]);

const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9&+#.\s-]/g, " ").replace(/\s+/g, " ").trim();
/** A pattern must be safe inside a PostgREST or() filter and an ilike. */
const safe = (s: string) => s.replace(/[%,()\\*"]/g, "").trim();

export function queryTokens(query: string): string[] {
  return clean(query).split(" ").filter((t) => t.length >= 3 && !STOPWORDS.has(t));
}

/** Related title patterns (lowercase, bounded). Excludes the query itself; empty when nothing sensible relates. */
export function relatedTitlePatterns(query: string): string[] {
  const q = clean(query);
  if (!q || q.length < 3) return [];
  const out: string[] = [];
  const add = (p: string) => {
    const v = safe(p);
    if (v && v !== q && !out.includes(v) && out.length < MAX_RELATED_PATTERNS) out.push(v);
  };
  for (const group of GROUPS) {
    const hit = group.some((member) => q === member || q.includes(member) || (member.length > q.length && member.startsWith(q) && q.length >= 5));
    if (hit) for (const member of group) add(member);
  }
  if (out.length < MAX_RELATED_PATTERNS) {
    // Token overlap for anything the table does not know: the most specific (non-generic) token, alone.
    const specific = queryTokens(q).filter((t) => !GENERIC.has(t) && t.length >= 4);
    for (const t of specific) add(t);
  }
  return out;
}

/** Stage C: tokens for the cheap "latest title matches" fallback (at most 4). */
export function titleTokenPatterns(query: string): string[] {
  const tokens = queryTokens(query).map(safe).filter(Boolean);
  const specific = tokens.filter((t) => !GENERIC.has(t));
  return (specific.length ? specific : tokens).slice(0, 4);
}

/** PostgREST or() clause matching any pattern in the title. */
export function titleOrClause(patterns: string[]): string | null {
  const list = patterns.map(safe).filter(Boolean);
  return list.length ? list.map((p) => `title.ilike.%${p}%`).join(",") : null;
}
