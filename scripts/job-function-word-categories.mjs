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

/**
 * The leadership section of each category that HAS one, with the director pill it holds (24 Dec 2026).
 *
 * Jobright files a leadership title under its category's leadership section, not under the section its technical
 * noun points at: "Director of Engineering" is `Software/Internet/AI / Technical Leadership / Engineering Director/VP`,
 * while "System Software Engineer" stays in System Reliability & Security. Our section follows the technical noun, so
 * the section has to be overridden where the section is assigned - here - rather than in the pill pass, which can
 * only choose a pill inside the section a row already has.
 *
 * Reach, measured on production 24 Dec 2026 (`is_active and title ilike '%director%'`, 23,088 rows):
 *   - 8,360 can be given a director pill by this rule - Sales 4,287, Software/Internet/AI 2,295,
 *     Human Resource/Administrative/Legal 817, Creative & Design 729, Production/Manufacturing 232;
 *   - 7,801 cannot, because their category holds no director pill;
 *   - 6,927 cannot, because they have no category at all - 30% of the population, and no pill fix reaches them.
 *
 * Finance is deliberately absent: it holds no director pill (the five are the ones above), so its 726 director jobs
 * stay in the left-alone set rather than being filed under VC/PE, which is not what those titles say.
 */
export const LEADERSHIP_SECTIONS = Object.freeze({
  "Software/Internet/AI": {
    section: "Technical Leadership",
    pill: "Engineering Director/VP",
    // The pill's own distinctive word, plus the short forms a real posting uses for it.
    distinctive: ["engineering", "engineer", "eng", "software", "swe"],
    // This category also holds Technical Sales, Technical Support and Project Management, so the distinctive word is
    // required here too: a "Director of Technical Sales" filed here must not take the engineering director pill.
    mixedFunction: true,
  },
  "Human Resource/Administrative/Legal": {
    section: "Human Resource",
    pill: "Human Resource Manager/Director",
    distinctive: ["hr", "human", "people", "personnel"],
    // The Legal and Executive and Administrative sections sit inside this category, so a legal director must not take
    // the HR director pill. This is the case the guard exists for.
    mixedFunction: true,
  },
  Sales: { section: "Sales Management", pill: "Sales Director/VP", distinctive: ["sales", "sale"] },
  "Production/Manufacturing": {
    section: "Operations & Safety",
    pill: "Operations Manager/Director",
    distinctive: ["operations", "operation", "ops"],
    // ...and this one also holds Chemical Engineering, Environmental Protection and Automotive R&D.
    mixedFunction: true,
  },
  "Creative & Design": {
    section: "Art/3D/Animation",
    pill: "Creative/Art Director",
    distinctive: ["creative", "art", "design"],
  },
});

/** A leadership head noun. "head" counts only as "head of": "Head Chef" is a kitchen role, not a leadership one. */
const LEADERSHIP_HEAD = /\b(director|directors|vp|vice president)\b|\bhead\s+of\b/;

/** Whether a title's head noun is a leadership one. */
export function isLeadershipTitle(titleKey) {
  return LEADERSHIP_HEAD.test(` ${String(titleKey ?? "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ")} `);
}

/**
 * The section and pill a leadership title should take, or null when its category has no leadership section.
 * Returning null is a decision, not a gap: the caller counts it.
 */
export function leadershipSectionFor(titleKey, category) {
  if (!category || !isLeadershipTitle(titleKey)) return null;
  const entry = LEADERSHIP_SECTIONS[category];
  if (!entry) return null;
  // The pill's distinctive word has to appear in the title before the title is moved into the pill's section
  // (24 Dec 2026). Without this, "Director of Legal Affairs" - which the word table files in
  // Human Resource/Administrative/Legal, because that category also holds the Legal section - would take the
  // Human Resource Manager/Director pill. A wrong label on a real job is the failure this whole pass exists to avoid,
  // so a title that does not name the function falls back to section level and is counted there.
  // The distinctive word is required only where the category's own sections mix functions (24 Dec 2026). Sales and
  // Creative & Design hold one function each - every Sales section is a kind of selling - so the category is already
  // the evidence and a second test would only reject titles the category has already placed. Where a category does
  // hold a foreign section, the test is what stops "Director of Legal Affairs" taking the HR director pill.
  if (!entry.mixedFunction) return entry;
  const titleToks = new Set(String(titleKey ?? "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  return entry.distinctive.some((word) => titleToks.has(word)) ? entry : null;
}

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

// ============================================================================
// The 24 Dec 2026 rule set: collision precedence, seniority by domain, coverage.
// Appended here so every rule that decides a job function lives in one file, is versioned
// with it, and is covered by scripts/test-job-function-word-categories.mjs.
// ============================================================================

export const JOB_FUNCTION_RULES_VERSION = "job-function-rules-2027-01-01.v1";

const SOFTWARE = "Software/Internet/AI";
const HR_ADMIN_LEGAL = "Human Resource/Administrative/Legal";
const PRODUCTION = "Production/Manufacturing";
const REAL_ESTATE = "Real Estate/Architecture";
const CREATIVE = "Creative & Design";

/** Words that mean "this is a software title" when they appear anywhere in a title. */
export const SOFTWARE_WORDS =
  /(software|developer|developers|programmer|devops|site reliability|\bsre\b|back.?end|front.?end|full.?stack|machine learning|\bml\b|\bai\b|data engineer|data scien|data analyst|database|\bsql\b|cloud|platform engineer|\bapi\b|python|java|golang|react|android|\bios\b|web developer|web engineer|\bqa\b|test engineer|test automation|security engineer|cyber|network engineer|systems engineer|sysadmin|system administrator|it support|help ?desk|technical support|software architect|solutions architect|cloud architect)/;

/**
 * The technical vocabulary the word table did not know. Measured on 1,496 titles that a null pass had taken to no
 * category even though they name software: "Developer", "OpenStack Engineer", "Vulnerability Engineer", "Sailpoint".
 * A word table that does not know these words cannot be the definition of "has a software word".
 */
export const TECH_VOCABULARY =
  /(openstack|kubernetes|k8s|docker|terraform|ansible|jenkins|gitlab|sailpoint|okta|splunk|datadog|snowflake|databricks|kafka|spark|hadoop|mulesoft|outsystems|\bpega\b|\baem\b|sharepoint|abap|cobol|\bphp\b|nodejs|node\.js|\brpa\b|salesforce (developer|admin|architect)|servicenow (developer|admin|architect)|\bdba\b|database administrator|cybersecurity|cyber security|devops|full.?stack|front.?end|back.?end|\bqa\b|test automation|mobile developer|android developer|\bios\b developer|web developer|api developer|integration developer|software developer|application developer|applications developer|systems administrator|network administrator|cloud engineer|platform engineer|data engineer|data scientist|machine learning engineer)/;

/** Words that mean the title is about building systems, not writing software. */
export const HARDWARE_WORDS =
  /(mems|semiconductor|wafer|photonics|optics|\brf\b|analog|mixed signal|\bpcb\b|asic|fpga|electrical|electronics)/;
export const MECHANICAL_WORDS =
  /(mechanical|materials engineer|manufacturing engineer|industrial engineer|process engineer|metallurg|welding|hvac|tooling|tool and die|machinist)/;
export const CIVIL_WORDS = /(civil engineer|civil engineering|structural engineer|construction)/;
export const TRADES_WORDS =
  /(mechanic|automotive|hvac|electrician|plumber|welder|heavy equipment|field technician|service technician|maintenance technician)/;
export const HEALTH_LICENSED_WORDS =
  /(nurse|physician|therapist|pharmacist|dental|dentist|hygienist|psychiatr|psycholog|sonograph|radiolog|phlebotom|paramedic|medical coder|coding specialist|\bhim\b|social worker|audiolog|optometr|podiatr|chiropract|veterinar)/;
export const LEGAL_WORDS = /(attorney|paralegal|lawyer|counsel|solicitor|barrister|\blegal\b)/;
export const EDUCATION_WORDS = /(teacher|tutor|lecturer|professor|educator)/;
export const SENIORITY_WORDS = /(director|vice president|\bvp\b|head of|^head|chief|managing director)/;
export const HR_WORDS =
  /(\bhr\b|human resource|people|talent|recruit|personnel|workforce|hrbp|compensation|benefits|payroll|learning and develop|learning & develop|organisational develop|organizational develop|\bdei\b|diversity|staffing)/;

/**
 * Collision rules: a word that was allowed to decide a whole title, scoped to the category the title is wrongly in.
 * `when` is tested against the normalised title; `from` is the category the row must currently carry.
 */
export const COLLISION_RULES = [
  {
    id: "fix:public-sector-clinical",
    from: "Public Sector and Government",
    when: /(therapist|lcsw|licsw|lmsw|lmhc|lpcc|lmft|\blpc\b|psychotherapist|mental health counselor|licensed counselor|residential counselor|substance abuse counselor|addiction counselor|clinical social worker|psychologist|psychiatric)/,
    // Legal counsel lives in this category too: "Senior Counsel, U.S. Policy Legal" and "Counsel,
    // Government Contracts & Compliance" both match a bare "counsel", so the legal nouns are excluded.
    not: /(attorney|legal counsel|general counsel|senior counsel|contracts|court|litigation|policy legal)/,
    to: "Healthcare",
    section: "Clinical & Regulatory",
    why: "licensed clinical social work, therapy and counselling sat in Public Sector and Government; a licensed clinician is Healthcare. Statutory social work stays in Public Sector - it is a public-sector job and there is no social-services category.",
    proof: "Licensed Clinical Social Worker (LCSW)",
  },
  {
    id: "fix:data-warehouse",
    from: "Logistics/Supply Chain",
    when: /(data warehouse|datawarehouse|\betl\b|\bdbt\b|snowflake|redshift|bigquery|analytics engineer|data engineer|data scien|business intelligence|\bsql\b|data platform)/,
    to: SOFTWARE,
    section: "Data & Analytics",
    why: 'the word "warehouse" decided Logistics for data-warehouse roles',
    proof: "Data Warehouse and ETL Developer",
  },
  {
    id: "fix:consultant-sales",
    from: "Consulting",
    when: /(\bsales\b|retail|store|merchandis|cashier|showroom|salesperson)/,
    to: "Sales",
    section: null,
    why: 'the word "consultant" decided Consulting for sales roles',
    proof: "Wellness Sales Consultant",
  },
  {
    id: "fix:trades-out-of-realestate",
    from: REAL_ESTATE,
    when: TRADES_WORDS,
    to: PRODUCTION,
    section: null,
    why: "trade titles were left in Real Estate/Architecture",
    proof: "Heavy Equipment Field Technician (Mechanic)",
  },
  {
    id: "fix:health-out-of-software",
    from: SOFTWARE,
    when: HEALTH_LICENSED_WORDS,
    to: "Healthcare",
    section: null,
    why: 'a software word ("AI", "systems") beat a licensed clinical word',
    proof: "Registered Nurses - AI Training",
  },
  {
    id: "fix:legal-out-of-software",
    from: SOFTWARE,
    when: LEGAL_WORDS,
    to: "Legal Services",
    section: null,
    why: 'the rule listed attorney/paralegal/lawyer/counsel and missed the word "legal"',
    proof: "Legal Professionals - AI Training",
  },
  {
    id: "fix:education-out-of-software",
    from: SOFTWARE,
    when: EDUCATION_WORDS,
    to: "Education and Training",
    section: null,
    why: "a teaching title carrying a software word",
    proof: "Data Science & Analysis - AI Training",
  },
  {
    id: "fix:production-engineering",
    from: SOFTWARE,
    when: MECHANICAL_WORDS,
    to: PRODUCTION,
    section: null,
    why: "the old category default put mechanical and process titles in Software",
    proof: "Mechanical engineering intern",
  },
  {
    id: "fix:electrical-engineering",
    from: SOFTWARE,
    when: HARDWARE_WORDS,
    to: "Electrical Engineering",
    section: null,
    why: "hardware titles carrying a software word",
    proof: "Systems Engineering Intern - MEMS",
  },
  {
    id: "fix:civil-engineering",
    from: SOFTWARE,
    when: CIVIL_WORDS,
    to: REAL_ESTATE,
    section: "Construction",
    why: "civil and construction titles were in Software",
    proof: "Civil Engineering Internship- Site Design",
  },
  {
    id: "fix:business-strategy-out-of-software",
    from: SOFTWARE,
    when: /(business strategy|strategy associate|strategic planning|business planning)/,
    to: "Consulting",
    section: null,
    why: 'the word "AI" beat a business/strategy function',
    proof: "AI Business Strategy Associate",
  },
];

/**
 * An engineer or a designer is placed by the SUBJECT of the title (row 377). The role word alone decides nothing: a fire
 * protection engineer is not software, and a fire alarm designer is not UI/UX Design. Order is precedence.
 *
 * Every section here holds a pill for that subject, or it is the section that SENIORITY_DOMAIN_RULES already uses.
 * A subject that is not in this table moves nothing: a blank title stays blank, and the facet refresh counts it.
 */
export const SUBJECT_RULES = [
  { id: "subject:fire-protection", when: /\bfire (protection|alarm|sprinkler|suppression|safety|(and|&) life safety)\b/, to: REAL_ESTATE, section: "Construction" },
  { id: "subject:hardware-in-the-loop", when: /(\bhil\b|hardware.in.the.loop)/, to: "Electrical Engineering", section: "Testing" },
  { id: "subject:aerospace", when: /\b(aerospace|avionics|spacecraft|rocket|propulsion)\b/, to: "Electrical Engineering", section: "Aerospace Engineering" },
  { id: "subject:mechanical", when: MECHANICAL_WORDS, to: PRODUCTION, section: "Mechanical Design & Manufacturing" },
  { id: "subject:electrical", when: /\belectrical\b/, to: "Electrical Engineering", section: "Electrical & Automation" },
  { id: "subject:electronics", when: /\b(electronics|pcb|fpga|asic|rf)\b/, to: "Electrical Engineering", section: "Electronics & Hardware" },
  { id: "subject:civil", when: /\b(civil|structural|construction)\b/, to: REAL_ESTATE, section: "Construction" },
  { id: "subject:prototype", when: /\bprototyp(e|es|ing)\b/, to: PRODUCTION, section: "Mechanical Design & Manufacturing" },
];

const SUBJECT_ROLE = /\b(engineer|designer)\b/;

/** Words that already say what an engineer or a designer does, or that the title is another job. */
const OTHER_SUBJECT =
  /(software|firmware|developer|programmer|full.?stack|back.?end|front.?end|devops|site reliability|cloud|cyber|machine learning|user experience|graphic|visual|motion|interior|landscape|brand|creative|fashion|instructional|recruit|\b(web|mobile|apps?|ai|ml|ux|ui|games?|sales|data(?! cent))\b)/;

/**
 * The subject rule for a title, or null. The subject has to stand beside the role word: in "HIL Engineer - Huracan Rocket
 * Engine" it is HIL, and in "Accounts Engineer (Aerospace)" the bracket names a customer. Only a bare "Engineer, ..."
 * takes its subject from the rest of the title.
 */
function subjectRule(tk) {
  if (OTHER_SUBJECT.test(tk) || HEALTH_LICENSED_WORDS.test(tk) || LEGAL_WORDS.test(tk) || EDUCATION_WORDS.test(tk)) return null;
  const part = tk.split(/\s[-\u2013\u2014|:]\s|[(),]/).map((p) => p.trim()).find((p) => SUBJECT_ROLE.test(p));
  if (!part) return null;
  const subject = BARE_ENGINEER.test(part) ? tk : part;
  return SUBJECT_RULES.find((r) => r.when.test(subject)) ?? null;
}

/** An engineer or a designer in Software or Design with no word in this file to prove it. Counted, never moved. */
export function isRoleWordOnly(titleKey, category) {
  const tk = String(titleKey ?? "").toLowerCase();
  if (!SUBJECT_ROLE.test(tk) || (category !== SOFTWARE && category !== CREATIVE)) return false;
  return !OTHER_SUBJECT.test(tk) && !SOFTWARE_WORDS.test(tk) && !TECH_VOCABULARY.test(tk);
}

/** The same test as a filter on a read of public.jobs, so that Postgres can count these jobs. Its `\y` is the `\b` of JavaScript. */
export function filterRoleWordOnly(query) {
  const are = (re) => re.source.replaceAll("\\b", "\\y");
  return [OTHER_SUBJECT, SOFTWARE_WORDS, TECH_VOCABULARY].reduce(
    (q, re) => q.not("title", "imatch", are(re)),
    query.in("job_function_category", [SOFTWARE, CREATIVE]).filter("title", "imatch", are(SUBJECT_ROLE)),
  );
}

/** Seniority titles resolve by domain before the function word, because the function word can be the wrong domain. */
export const SENIORITY_DOMAIN_RULES = [
  // Order is precedence: the first match decides. A seniority title ("Director of X") with a domain
  // word in it gets that domain's category; a seniority title with none of these words stays blank.
  // Two orderings are load-bearing and each is pinned by a cell in the tests:
  //   * the narrow engineering words (mechanical, electrical, civil) sit ABOVE the broad
  //     engineer|engineering entry and BELOW the business domains, so "Director of Sales Engineering"
  //     is Sales, "Director of Mechanical Engineering" is Production, "Director of Engineering" is
  //     Software;
  //   * "quality" sits BELOW the engineering block, so "Director of Manufacturing Quality" is
  //     Production (manufactur fires first), "Director of Quality" is Production (nothing else
  //     matches), and "Director of Quality Engineering" is Software (engineer fires first).
  // Counts in the comments are active rows on 24 Dec 2026 that were blank and would move.
  { when: /(food\s*(&|and)?\s*beverage|\bf&b\b|culinary|restaurant|banquet|hotel|hospitality)/, to: "Hospitality", section: null }, // 66
  { when: /(account management|\baccount\b|\bsales\b|capture|business develop|revenue)/, to: "Sales", section: null },           // 32
  { when: /(manufactur|production|supply chain|procurement|logistic)/, to: PRODUCTION, section: null },                             // part of 180
  { when: /(clinical|medical|pharma|biostat|nurs|health|patient|regulatory affairs|toxicolog|pharmacovigilance|preclinical)/, to: "Healthcare", section: null }, // 135
  { when: /(mechanical|hvac|process engineer)/, to: PRODUCTION, section: null },
  { when: /(electrical|electronics)/, to: "Electrical Engineering", section: null },
  { when: /(civil|structural|construction|fire protection)/, to: REAL_ESTATE, section: "Construction" },
  { when: /(building|facilit|property|plant|maintenance)/, to: PRODUCTION, section: null },
  { when: /(engineer|engineering|technical|technology|software|cloud|security|architect|data science|\bit\b|information technology)/, to: SOFTWARE, section: null }, // 88
  { when: /\bquality\b/, to: PRODUCTION, section: null },                                                                          // part of 180
  { when: /product/, to: "Product", section: null },                                                                               // part of 77
  // "Creative Director" and "Design Director" were sent to Product with the line above until 1 Jan 2027. The word table in
  // this file has always called both Creative & Design.
  { when: /(design|creative)/, to: CREATIVE, section: null },                                                                       // part of 77
  { when: /(accounting|\btax\b|\baudit\b|controllership|controller)/, to: "Accounting", section: null },                            // part of 49
  { when: /(finance|financial|fp&a|treasur)/, to: "Finance", section: null },                                                        // part of 49
  { when: /(legal|counsel|compliance|contract|\brisk\b)/, to: "Legal Services", section: null },                                    // 25
  { when: /(marketing|brand|communication|growth)/, to: "Marketing", section: null },                                                // 16
  { when: /(education|academic|school|curriculum|student)/, to: "Education and Training", section: null },                           // 28
  { when: /(consult|advisory|strateg)/, to: "Consulting", section: null },                                                           // 35
];

/** Coverage rules: only for a title that has no category at all. Order is precedence. */
export const COVERAGE_RULES = [
  { id: "cover:psychiatry", when: /(psychiatr|psycholog)/, to: "Healthcare", proof: "Psychiatrist (MD)" },
  { id: "cover:nursing", when: /(nurse|\brn\b|\blpn\b|\blvn\b)/, to: "Healthcare", proof: "Part-Time Nurse" },
  {
    id: "cover:clinical",
    when: /(physician|dentist|dental|pharmacist|pharmacy technician|physical therapist|occupational therapist|speech therapist|respiratory therapist|radiolog|sonograph|phlebotom|paramedic|medical assistant|medical coder|audiolog|optometr|podiatr|chiropract|veterinar|therapist)/,
    not: /(fitness|gym|yoga|pilates|martial|swim|personal trainer|massage)/,
    to: "Healthcare",
    proof: "Orthopedist",
  },
  {
    id: "cover:lab-technician",
    when: /(laboratory|lab|medical|clinical|pharmacy|phlebotomy|radiology|dental|ophthalmic|optometry|histology|pathology).{0,25}technician|technician.{0,25}(laboratory|lab|medical|clinical|pharmacy)/,
    to: "Healthcare",
    proof: "Microbiology Locum Biomedical Scientist",
  },
  {
    id: "cover:electrical-technician",
    when: /(electrical|electronics).{0,25}technician|technician.{0,25}(electrical|electronics)/,
    to: "Electrical Engineering",
    proof: "Journeyman Electrician (Licensed)",
  },
  {
    id: "cover:maintenance-technician",
    when: /(maintenance|facility|facilities|hvac|mechanical|industrial|building|plant|field service).{0,25}technician|technician.{0,25}(maintenance|facility|facilities|hvac|mechanical)/,
    to: PRODUCTION,
    proof: "Apartment Maintenance Technician",
  },
  {
    id: "cover:it-technician",
    when: /(^it |desktop|help ?desk|network|computer|systems|pc).{0,25}technician|technician.{0,25}(it support|help ?desk|network)/,
    to: SOFTWARE,
    proof: "IT Field Technician",
  },
  {
    id: "cover:education",
    when: /(teacher|tutor|lecturer|professor|educator|teaching assistant)/,
    not: /(fitness|gym|yoga|pilates|martial|swim|personal trainer)/,
    to: "Education and Training",
    proof: "Math Teacher",
  },
  { id: "cover:accounting", when: /(accountant|bookkeep|auditor|tax preparer|accounts payable|accounts receivable)/, to: "Accounting", proof: "Accountant" },
  {
    id: "cover:finance",
    when: /(financial analyst|credit analyst|investment analyst|treasury analyst|fp&a|pricing analyst|revenue analyst|risk analyst|fraud analyst|financial advisor|financial consultant|investment advisor|wealth advisor|mortgage advisor|finance|treasury|investment|underwriter|loan officer|mortgage)/,
    to: "Finance",
    proof: "Senior FP&A Analyst",
  },
  {
    id: "cover:data-analyst",
    when: /(data analyst|business intelligence analyst|\bbi analyst|reporting analyst|analytics analyst|data scientist|data engineer|security analyst|\bsoc analyst)/,
    to: SOFTWARE,
    proof: "Data Science & Analysis",
  },
  { id: "cover:legal", when: /(paralegal|attorney|lawyer|legal assistant|legal secretary|counsel)/, to: "Legal Services", proof: "Paralegal Virtual Assistant" },
  {
    id: "cover:hr",
    when: /(recruiter|talent acquisition|human resources|\bhr\b|hr generalist|hr coordinator|people operations|hr administrator)/,
    to: HR_ADMIN_LEGAL,
    proof: "Head of People",
  },
  {
    id: "cover:sales",
    when: /(\bsales\b|retail|store manager|cashier|account executive|business develop|showroom)/,
    not: /(dishwasher|cook|chef|housekeep|barista|server)/,
    to: "Sales",
    proof: "Renewals Specialist",
  },
  { id: "cover:customer-service", when: /(customer service|customer support|call cent|client services)/, to: "Customer Service", proof: "Patient Services Specialist" },
  { id: "cover:marketing", when: /(marketing|brand manager|content|social media|\bseo\b|communications|public relations)/, to: "Marketing", proof: "Field Marketing Manager" },
  {
    id: "cover:logistics",
    when: /(warehouse|logistics|supply chain|dispatcher|truck driver|\bcdl\b|delivery driver|inventory|forklift|crane operator|heavy equipment operator|shipping|receiving)/,
    to: "Logistics/Supply Chain",
    proof: "Supply Chain Analyst",
  },
  {
    id: "cover:production",
    when: /(production|manufacturing|assembler|machine operator|quality inspector|quality control)/,
    not: /(housekeep|hotel|rooms|room attendant|janitor|cleaner)/,
    to: PRODUCTION,
    proof: "Production Operator - Days",
  },
  { id: "cover:software", when: /(software|developer|programmer)/, to: SOFTWARE, proof: "Golang Intern" },
  {
    id: "cover:education-advisor",
    when: /(academic advisor|student advisor|education advisor|admissions advisor|academic counselor|school counselor)/,
    to: "Education and Training",
    proof: "Academic Advisor",
  },
  { id: "cover:tech-vocabulary", when: TECH_VOCABULARY, to: SOFTWARE, proof: "OpenStack Engineer" },
];

/** A bare "engineer" title carries no function: it must not be counted as software by default. */
export const BARE_ENGINEER = /^(sr\.? |senior |staff |principal |lead |jr\.? |junior |entry.level |associate )?(software )?engineers?( (i|ii|iii|iv|v))?$/;

/**
 * Decide a title's category from its own words.
 *
 * It never answers a blank for a job that has a category (1 Jan 2027, row 367). A title that names no
 * function is a gap in what we can read, so it is reported and the job stays where it is: a job with no category is in no
 * filter at all. The two rules that used to blank a job are now called `names-nothing:` and hand back the category it has.
 *
 * @param {string} titleKey  lower(btrim(title))
 * @param {string|null} current  the category the row carries now, or null when it has none
 * @returns {{category: string|null, section: string|null, rule: string}} rule is the id that fired, or "unchanged"
 */
export function decideJobFunction(titleKey, current = null) {
  const tk = String(titleKey ?? "").toLowerCase().trim();
  if (!tk) return { category: current, section: null, rule: "unchanged" };

  // 0. the subject of an engineer or designer title, where the role word is all that can have decided it
  if (current === null || current === SOFTWARE || current === CREATIVE) {
    const r = subjectRule(tk);
    if (r) return { category: r.to, section: r.section, rule: r.id };
  }

  // 1. collision rules, scoped to the category the row is wrongly in
  for (const r of COLLISION_RULES) {
    if (current !== r.from) continue;
    if (!r.when.test(tk)) continue;
    if ((r.id === "fix:production-engineering" || r.id === "fix:electrical-engineering" || r.id === "fix:civil-engineering")
        && SOFTWARE_WORDS.test(tk) && !HARDWARE_WORDS.test(tk) && !MECHANICAL_WORDS.test(tk) && !CIVIL_WORDS.test(tk)) continue;
    if (r.id === "fix:electrical-engineering" && MECHANICAL_WORDS.test(tk)) continue;
    if (r.id === "fix:business-strategy-out-of-software"
        && /(software|developer|engineer|data|cloud|platform|api|security)/.test(tk)) continue;
    return { category: r.to, section: r.section, rule: r.id };
  }

  // 2. seniority: a domain word decides, then the function word, then nothing
  if (current === HR_ADMIN_LEGAL && SENIORITY_WORDS.test(tk) && !HR_WORDS.test(tk)) {
    for (const d of SENIORITY_DOMAIN_RULES) {
      if (d.when.test(tk)) return { category: d.to, section: d.section, rule: "fix:seniority-domain" };
    }
    const word = firstFunctionWord(tk);
    if (word && word.category) return { category: word.category, section: null, rule: "fix:seniority-function-word" };
    return { category: current, section: null, rule: "names-nothing:seniority" };
  }

  // 3. the old software default: a bare engineer is not software, and an old category is a hint, not a decision
  if (current === SOFTWARE && BARE_ENGINEER.test(tk) && !/software/.test(tk)) {
    return { category: current, section: null, rule: "names-nothing:engineer" };
  }

  // 4. coverage, only where there is nothing to correct
  if (current === null) {
    for (const r of COVERAGE_RULES) {
      if (r.not && r.not.test(tk)) continue;
      if (!r.when.test(tk)) continue;
      return { category: r.to, section: null, rule: r.id };
    }
  }

  return { category: current, section: null, rule: "unchanged" };
}

/** The first function word in a title, using this module's own table. */
function firstFunctionWord(tk) {
  const toks = tk
    .replace(/\b[mfdhw]\s*[/|]\s*[mfdhw](\s*[/|]\s*[mfdhw])?\b/g, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const t of toks) {
    if (NON_FUNCTION_WORDS.has(t)) continue;
    if (Object.prototype.hasOwnProperty.call(WORD_CATEGORY, t)) {
      return { word: t, category: WORD_CATEGORY[t] };
    }
  }
  return null;
}
