/**
 * src/lib/jobs/skillExtraction.ts
 *
 * Deterministic skill extraction from a job's title and description, matched against the SAME
 * SKILLS_TAXONOMY the resume parser uses (src/lib/resume/parser.ts). That shared list is the point:
 * job-side and resume-side skill names agree by construction, so a job's "Node.js" and a resume's
 * "Node.js" are one string. A second list here would silently break the match with no error.
 *
 * No model, no network: a curated dictionary over text, so it can run across the whole feed.
 *
 * Matching rules, learned from four substring defects fixed in PR #1743 (hr from "$55/hr", qa from
 * "Qatar", data from "Metadata", design from "Designated Hitter"):
 *  - every term matches as a whole word with explicit boundaries that also reject adjacent +#. tokens,
 *  - terms whose whole word is still ordinary English in job ads (Go, Rust, Swift, Spark, Excel, Shell,
 *    Sketch, Security, Onboarding, Forecasting) additionally require a technical context phrase,
 *  - nothing is inferred: a term that cannot be confirmed is left out and counted in `unmatched`.
 */

import { SKILLS_TAXONOMY } from "@/lib/resume/parser";

/** Upper bound on skills per job row; the score reads a bounded list. */
export const SKILL_MATCH_LIMIT = 25;
/** Descriptions are long; the tail of a 30k-character description is boilerplate. */
export const DESCRIPTION_SCAN_CHARS = 8000;

/**
 * Terms whose whole word is still ambiguous in job text, with the context that makes them a skill.
 * A term missing from this map is matched on its whole word alone.
 */
const CONTEXT_REQUIRED: Record<string, RegExp> = {
  Go: /\b(?:golang|(?:in|with|using|of)\s+go\b|go\s+(?:language|programming|developer|engineer|services?|runtime))\b/i,
  Rust: /\brust\b[^.]{0,60}\b(?:programming|language|developer|engineer|systems?|codebase)\b|\b(?:programming|developer|engineer)\b[^.]{0,40}\brust\b/i,
  Swift: /\bswift(?:ui)?\b[^.]{0,60}\b(?:ios|programming|language|developer|engineer|app)\b|\b(?:ios|apple)\b[^.]{0,40}\bswift\b/i,
  Spark: /\b(?:apache\s+spark|spark\s+(?:jobs?|sql|streaming|clusters?|framework|engine|dataframes?))\b/i,
  Excel: /\b(?:microsoft\s+excel|ms\s+excel|excel\s+(?:spreadsheets?|models?|formulas?|pivot|vba|macros?|reports?|workbooks?)|advanced\s+excel|excel\s+and\b)/i,
  Shell: /\bshell\s+(?:scripting|scripts?|commands?)\b|\b(?:bash|zsh|powershell)\b/i,
  Sketch: /\bsketch\s+(?:design|files?|app|prototypes?)\b|\b(?:figma|adobe xd)\b[^.]{0,40}\bsketch\b/i,
  Security: /\b(?:security\s+(?:engineer|analyst|architect|operations|controls?|practices?|clearance)|cyber\s?security|information\s+security|app(?:lication)?\s+security)\b/i,
  Onboarding: /\b(?:customer|client|user|employee|new\s+hire)\s+onboarding\b/i,
  Forecasting: /\b(?:demand|sales|financial|revenue|supply)\s+forecasting\b|\bforecasting\s+(?:models?|methods?|tools?)\b/i,
  Agile: /\b(?:agile\s+(?:methodology|methodologies|development|environment|ceremonies|framework)|scrum|kanban)\b/i,
  Bootstrap: /\bbootstrap\s*(?:[0-9]|css|framework|grid|components?)\b/i,
  Redux: /\bredux\b[^.]{0,40}\b(?:react|store|state|toolkit)\b|\b(?:react|state management)\b[^.]{0,40}\bredux\b/i,
  Svelte: /\bsvelte(?:kit)?\b/i,
  Express: /\bexpress(?:\.js|js)?\b[^.]{0,40}\b(?:node|server|framework|api|routes?)\b|\bnode(?:\.js)?\b[^.]{0,40}\bexpress\b/i,
  Flask: /\bflask\b[^.]{0,40}\b(?:python|app|api|framework)\b|\bpython\b[^.]{0,40}\bflask\b/i,
  Prisma: /\bprisma\b[^.]{0,40}\b(?:orm|database|schema|client)\b/i,
  Helm: /\bhelm\s+(?:charts?|templates?|releases?)\b|\bkubernetes\b[^.]{0,40}\bhelm\b/i,
  // Shell and Bash are NOT in ORDINARY_WORD_SKILLS (26 Dec 2026). They were, and that gate collapsed both ways: it
  // dropped "Shell scripting for deployments" while it was there to drop "a shell company with no trading history".
  // One token, one guard - the one that can tell the two uses apart. Shell already has one below; Bash gets one here.
  Bash: /\bbash\s+(?:scripting|scripts?|shell|commands?|functions?)\b|\b(?:shell|unix|linux|zsh)\b[^.]{0,40}\bbash\b/i,
  Ansible: /\bansible\b/i,
  // 26 Dec 2026: "react quickly to changes in trade" on a Product Manager and "point de vue" on an Expansion Manager.
  // Both are ordinary English on a title that is neither technical nor in the non-technical list, so the only gate
  // that can decide them is the sentence. A title that names the skill satisfies the context by itself
  // ("React Developer" -> react ... developer), which is why this cannot over-block a frontend role.
  React: /\breact(?:\.js)?\b[^.]{0,40}\b(?:developer|engineer|frontend|front-end|app|components?|hooks?|native|jsx|tsx|redux|spa|ui)\b|\b(?:frontend|front-end|javascript|typescript|next\.js)\b[^.]{0,40}\breact\b/i,
  Vue: /\bvue(?:\.js|js|3)?\b[^.]{0,40}\b(?:developer|engineer|frontend|front-end|nuxt|components?|spa|app|ui)\b|\b(?:nuxt|frontend|front-end)\b[^.]{0,40}\bvue\b/i,
  Selenium: /\bselenium\b/i,
};

/**
 * A tool is evidence of a tool, not of an occupation (13 Dec 2026).
 *
 * Measured on the 200-row labelled set drawn from the 5,000-row skills backfill: 18 of the 31 wrong skill instances
 * were a tool noun on a title outside its field - `Accounting` on a Head of Legal, `CRM` on a Product Marketing
 * Manager, `Market Research` on a recruiter, `Budgeting` on a product marketer, `Salesforce` on an AI architect.
 * The other 447 instances in that set were 96.8% precise, so the tool nouns are the defect, not the notion of a skill.
 *
 * A wrongly assigned skill is reader-visible: the live skills filter then excludes a job it should have kept.
 *
 * Two deliberate exceptions, both measured rather than assumed:
 *  - universal tools (Excel, Jira, Confluence) are NOT gated. Outside their field they are uninformative, not false
 *    - a supply chain analyst may well use Jira - and dropping them would cost recall on rows that are otherwise right.
 *  - an ambiguous acronym is resolved by the title's field or not assigned at all, because the stored value is then
 *    confidently a different technology: GCP is Good Clinical Practice on a clinical title, SEM is a scanning
 *    electron microscope on a materials title.
 */
const TITLE_FIELDS = {
  sales: /\b(?:sales|ventas|asesor\w*|comercial|vertrieb|commercial|account\s+(?:executive|manager|director|management)|business\s+development|partnerships?|customer\s+success|customer\s+support|service|revenue|implementation|solutions?\s+(?:consultant|engineer)|sales\s+engineer|presales|pre-sales|sdr|bdr|inside\s+sales|field\s+sales|territory|admissions|recruit\w*|sourc\w*|real\s+estate|insurance|advisor|broker|client|liaison|relationship\s+manager|channel|alliances?|salesforce|crm)\b/i,
  marketing: /\b(?:marketing|growth|brand|content|communications?|social|media|digital|seo|sem|demand\s+gen(?:eration)?|email|campaign|ecommerce|e-commerce|community|copywrit\w*|performance)\b/i,
  finance: /\b(?:account(?:ing|ant)s?|finance|financial|controller|audit\w*|tax|payroll|treasury|billing|collections?|custody|compensation|fp&a|bookkeep\w*|credit|pricing|analyst)\b/i,
  planning: /\b(?:operations?|project|program|planning|planner|estimator|supply\s+chain|procurement|grants?|general\s+manager|coordinator|analyst|strategy|strategist)\b/i,
  research: /\b(?:research\w*|insights?|strategy|strategist|consultant|investment|venture|analyst|scientist)\b/i,
  cloud: /\b(?:cloud|devops|sre|site\s+reliability|platform|infrastructure|data|software|backend|back-end|engineer|developer|architect|scientist|machine\s+learning|ml|security|analytics)\b/i,
} as const;

const OR = (...res: RegExp[]): RegExp => new RegExp(res.map((r) => r.source).join("|"), "i");

/**
 * Test-automation tools are a software skill. "Quality Control Engineer" at an energy company is physical quality control,
 * and Playwright and Selenium there are the same-word-different-field failure as GCP on a clinical title.
 */
const SOFTWARE_TEST_TITLE = /\b(?:software|sdet|qa\b|quality\s+assurance|test\s+automation|automation\s+engineer|web|frontend|front-end|backend|back-end|fullstack|full-stack|e2e)\b/i;

/** A tool noun that must not be assigned unless the TITLE is in the tool's field. Exported for the eval harness. */
export const TOOL_FIELD_GATE: Record<string, RegExp> = {
  CRM: TITLE_FIELDS.sales,
  Salesforce: TITLE_FIELDS.sales,
  HubSpot: OR(TITLE_FIELDS.sales, TITLE_FIELDS.marketing),
  Accounting: TITLE_FIELDS.finance,
  Bookkeeping: TITLE_FIELDS.finance,
  QuickBooks: TITLE_FIELDS.finance,
  Payroll: TITLE_FIELDS.finance,
  "Financial Analysis": TITLE_FIELDS.finance,
  "Financial Modeling": TITLE_FIELDS.finance,
  Budgeting: OR(TITLE_FIELDS.finance, TITLE_FIELDS.planning),
  "Market Research": OR(TITLE_FIELDS.marketing, TITLE_FIELDS.research),
  "Google Analytics": TITLE_FIELDS.marketing,
  "Google Ads": TITLE_FIELDS.marketing,
  "Meta Ads": TITLE_FIELDS.marketing,
  SEO: TITLE_FIELDS.marketing,
  SEM: TITLE_FIELDS.marketing,
  GCP: TITLE_FIELDS.cloud,
  SAP: OR(TITLE_FIELDS.finance, TITLE_FIELDS.planning, /\b(?:sap|abap|erp|s\/4hana|hana|fico|abap|bw|mm|sd|erp\s+consultant|engenheiro\w*)\b/i),
  HRIS: /\b(?:hr|human\s+resources?|people|talent|payroll|benefits|workforce|recruit\w*)\b/i,
  // 24 Dec: the six names that carried most of the false tail in the 200-row read.
  Security: /\b(?:security|cyber|infosec|soc|appsec|threat|grc|firewall|penetration|vulnerab\w*|iam|identity|access\s+management|network|infrastructure)\b/i,
  "Talent Acquisition": /\b(?:hr|human\s+resources?|people|talent|recruit\w*|hris|workforce|staffing|personnel)\b/i,
  Recruiting: /\b(?:hr|human\s+resources?|people|talent|recruit\w*|hris|workforce|staffing|personnel)\b/i,
  "Lead Generation": TITLE_FIELDS.marketing,
  PPC: TITLE_FIELDS.marketing,
  Airflow: /\b(?:data|analytics|business\s+intelligence|bi|warehouse|etl|pipeline|scientist|statistic\w*)\b/i,
  Tableau: /\b(?:data|analytics|business\s+intelligence|bi|warehouse|etl|pipeline|scientist|statistic\w*)\b/i,
  Photoshop: /\b(?:design\w*|creative|art|photo\w*|brand|visual|illustrat\w*|marketing|content|social)\b/i,
  CSS: /\b(?:frontend|front-end|web|ui|software|developer|engineer\w*|react|html|angular|vue)\b/i,
  LLM: /\b(?:ai|ml|machine\s+learning|data\s+scientist|nlp|research\s+(?:scientist|engineer)|genai|llm|prompt)\b/i,
  Playwright: SOFTWARE_TEST_TITLE,
  Selenium: SOFTWARE_TEST_TITLE,
};

/**
 * Rule 2 (13 Dec 2026): a technical skill on a non-technical title.
 *
 * 6 of the 31 wrong instances in the 200-row labelled set. It is the class that puts SAP on a CDL-A driver and
 * Machine Learning on a business development rep: the words are in the ad, but the role never uses them. A title
 * with any technical word in it keeps every skill - "Technical Sales Engineer" is a technical role, and the
 * failure mode to avoid here is starving a real engineering row.
 */
// 26 Dec 2026: "product manager" is deliberately NOT here. It would close the React case, but React and Vue are
// context-required now and that closes it without cost. Adding it would drop SQL, Python and every other technical
// skill from every Product Manager row unless the title names the skill - the over-blocking class this list has been
// narrowed for twice. "alliances" and "channel" are here because a Strategic Alliances Director's AWS is the
// partnership, not the skill.
// 26 Dec 2026: "program manager" is out for the same reason "product manager" was never in. It dropped SQL and Python
// from every plain Program Manager row, and a programme manager is as likely to query a warehouse as a product manager
// is - rule 2 exists for SAP on a CDL-A driver, not for a title that plausibly uses the tool. A Technical Program
// Manager already escaped this list through TECHNICAL_TITLE; the plain title should not be blocked where that one is not.
// The cost is stated in the PR body: a non-technical programme manager at a non-tech employer can now keep a stray
// technical word from a body sentence, because SQL is not an ordinary-word skill and no sentence test guards it.
const NON_TECHNICAL_TITLE = /\b(?:recruit\w*|sourc\w*|talent|nurse|clinical|physician|therapist|behavior\w*|legal|counsel|lawyer|paralegal|account(?:ant|ing)|finance|controller|auditor|designer|writer|editor|copywriter|sales|marketing|brand|content|coordinator|administrator|assistant|driver|teacher|instructor|cashier|clerk|receptionist|warehouse|admissions|scheduler|planner|buyer|merchandis\w*|operator|business\s+development|account\s+executive|sdr|bdr|partnerships?|alliances?|channel|expansion\s+manager)\b/i;
const TECHNICAL_TITLE = /\b(?:engineer\w*|developer|scientist|analyst|architect|data|software|technical|devops|sre|platform|security|systems?|programmer|qa|tester|automation|machine\s+learning|ml|ai|it)\b/i;
const TECHNICAL_SKILL = /^(?:Python|Java|JavaScript|TypeScript|C\+\+|C#|Go|Golang|Rust|Ruby|PHP|Swift|Kotlin|Scala|R|SQL|HTML|CSS|React|Angular|Vue(?:\.js)?|Svelte|Next\.js|Node\.js|Django|Flask|Laravel|Spring Boot|\.NET|GraphQL|REST API|MySQL|PostgreSQL|MongoDB|Redis|Snowflake|BigQuery|Airflow|dbt|Spark|Apache Spark|Kafka|Docker|Kubernetes|Terraform|Ansible|AWS|Azure|GCP|Google Cloud|Linux|Bash|Shell|Git|GitHub|GitLab|GitHub Actions|GitLab CI|Jenkins|CI\/CD|Machine Learning|Deep Learning|NLP|LLM|PyTorch|TensorFlow|Scikit-Learn|Pandas|NumPy|Computer Vision|OpenAI|LangChain|Security|OAuth|Microservices|gRPC|System Design|API Design|Data Modeling|ETL|SAP)$/i;

/**
 * Rule 3 (13 Dec 2026): a brand named in a sentence about the EMPLOYER, not the role.
 *
 * This is a different question from "does this word name a skill", which is why it is a sentence test rather than a
 * field test: OpenAI and Figma reached an Account Executive's row from a customer list, and "partnered with OpenAI"
 * reached a BDR's row from a partnership statement. The evidence for putting it here rather than upstream is that the
 * cue is in the sentence itself, not in a section heading: both live examples sit in body prose with no heading above
 * them. A sentence with no such cue keeps its skills, so "you will use the OpenAI API" survives.
 */
const COMPANY_MENTION_RE = /\b(?:trusted by|used by|customers? include|our customers|partnered with|partners? include|customer logos?|logo wall|backed by|investors include|companies\s+\(?including|the company behind|representation of|on behalf of|recent engagements?|client stories|case studies?|case study|selected work|our work)|\(including\b/i;
// 26 Dec 2026: "our product", "our platform", "our clients" and "for our clients" are NOT cues. They were added on 24 Dec to close "Grafana Labs is the
// company behind Grafana Cloud", which "the company behind" already closes, and they cost a real skill: "You will demo
// our platform, run proof-of-concept deployments on AWS" and "You will write SQL for our clients" are the role's own
// work, and rule 3 must not touch either. The
// case-study cues are section language ("recent engagements", "client stories", "case studies", "selected work"),
// which is the MLOps paragraph on a consultancy's Data Analytics Engineer.

/**
 * Rule 4 (24 Dec 2026): a page that is not a posting.
 *
 * "Join Our Talent Network" produced Agile, Scrum, Jest and Cypress from a page that lists every technology the
 * company uses and requires none of them. Detecting the page type is cheaper and more reliable than any word list:
 * a talent pool, a general application, a "don't see the role you want" page carries no requirement at all, so
 * nothing is extracted from it.
 */
const BOILERPLATE_PAGE_RE = /\b(?:join\s+(?:our|the)\s+(?:talent|future)\s+(?:network|pool|community)|talent\s+(?:network|pool|pipeline)|general\s+application|don'?t\s+see\s+(?:a|the)\s+(?:role|position|job)|no\s+(?:suitable|matching)\s+(?:role|position)|speculative\s+application|open\s+application|submit\s+your\s+(?:cv|resume)\s+for\s+future)\b/i;

/**
 * Rule 5 (24 Dec 2026): an ordinary English word that is also a skill name.
 *
 * "Recruiting" on six Social Worker - Child Protection rows was the word about recruiting foster parents, not a
 * skill. A name in this list only counts when the sentence it sits in is a requirements construction ("experience
 * with", "proficiency in", "knowledge of", "you will use", a qualifications heading) or the title itself names it.
 */
const ORDINARY_WORD_SKILLS = new Set([
  "Recruiting", "Onboarding", "Forecasting", "Budgeting", "Auditing", "Employee Relations",
  "Operations Management", "Product Management", "Market Research", "Content Strategy", "Copywriting",
  "Prototyping", "Wireframing", "Performance Optimization", "Data Analysis", "Data Visualization",
  "Data Modeling", "Valuation", "Financial Analysis", "Financial Modeling", "Business Development",
]);
/**
 * 24 Dec: the field each ordinary word belongs to, used to admit it when the TITLE is already in that field.
 *
 * The ordinary-word rule rejected "Onboarding" on a Customer Success Manager and "Market Research" on a Product
 * Marketing Manager, both because the sentence around the word did not read like a requirement list. That is the
 * same over-tightening the December reversal came from, one layer in: the word was real, the role was its own field,
 * and only the sentence shape was wrong. A title inside the skill's field is stronger evidence than a sentence
 * shape, so it is checked first and the requirement-context test only decides the rows the title does not cover.
 */
const ORDINARY_WORD_FIELD: Record<string, RegExp> = {
  Onboarding: /\b(?:customer\s+success|onboarding|implementation|professional\s+services|hr|human\s+resources?|people|talent|recruit\w*|operations)\b/i,
  "Market Research": /\b(?:marketing|growth|brand|research|insights?|strategy|product)\b/i,
  Recruiting: /\b(?:hr|human\s+resources?|people|talent|recruit\w*|staffing)\b/i,
  "Business Development": /\b(?:business\s+development|sales|partnerships?|account\s+management|growth)\b/i,
  // Shell was removed on 26 Dec with Shell's own entry in ORDINARY_WORD_SKILLS: a field entry for a name that is no
  // longer an ordinary word can never be read, so it is not a guard, it is a line that looks like one.
};

const REQUIREMENT_CONTEXT_RE = /\b(?:experience\s+(?:with|in|using)|proficien\w*|skilled?\s+(?:in|with)|knowledge\s+of|familiar\w*\s+with|ability\s+to|requirements?|qualifications?|you\s+will\s+(?:use|work\s+with)|must\s+have|hands-on|expertise\s+in|strong\s+\w+\s+skills?|skills?\s*(?::|include))\b/i;

/**
 * 24 Dec: the company-description region.
 *
 * Three false positives in a 24-row hand check were all the same thing - a skill matched inside the employer's own
 * "About us" paragraph ("applying frontier AI to help unlock deeper scientific insights" on a pharmacology role,
 * "commercialization services" on a district sales manager, a generic disclaimer page). The sentence test cannot see
 * them because the sentences are ordinary prose about the company, not about the role.
 *
 * The region is found by heading and closed by the first role heading. A region with no detectable end would swallow
 * the posting, so an unterminated heading region is capped at 1,200 characters.
 */
const ABOUT_HEADING_RE = /\b(?:about\s+(?:us|the\s+company|our\s+team)|who\s+we\s+are|our\s+mission|our\s+story|company\s+overview|about\s+the\s+company)\b/i;
const REGION_END_RE = /\b(?:responsibilities|what\s+you(?:'|’|\s)?ll\s+do|the\s+role|about\s+the\s+role|your\s+(?:role|tasks|mission|responsibilities)|requirements|qualifications|key\s+duties|what\s+we(?:'|’|\s)?re\s+looking\s+for|the\s+opportunity)\b/i;

function aboutRegion(text: string): { start: number; end: number } | null {
  const m = ABOUT_HEADING_RE.exec(text);
  if (!m) return null;
  const start = m.index;
  const rest = text.slice(start + m[0].length);
  const e = REGION_END_RE.exec(rest);
  const end = e ? start + m[0].length + e.index : Math.min(text.length, start + 1200);
  return { start, end };
}

/** Every occurrence of the skill's pattern in the text, as indices. */
function allIndices(pattern: RegExp, text: string): number[] {
  const re = new RegExp(pattern.source, "gi");
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    out.push(m.index);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
  return out;
}

function sentenceAround(text: string, index: number): string {
  const before = text.slice(0, index);
  const start = Math.max(before.lastIndexOf("."), before.lastIndexOf("\n"), before.lastIndexOf(";")) + 1;
  const after = text.slice(index);
  const ends = [after.indexOf("."), after.indexOf("\n"), after.indexOf(";")].filter((i) => i >= 0);
  const end = ends.length ? index + Math.min(...ends) : text.length;
  return text.slice(start, end);
}

/** Characters that must not touch a term, so "Node.js" is not found inside "Node.jsx" or "C++" inside "C+++". */
const LEFT_GUARD = "(?<![a-z0-9+#.])";
const RIGHT_GUARD = "(?![a-z0-9+#])";

function escapeTerm(term: string): string {
  return term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface CompiledSkill {
  /** Canonical name exactly as it appears in SKILLS_TAXONOMY. */
  name: string;
  pattern: RegExp;
  context?: RegExp;
}

/** Built once at module load; the taxonomy is static. */
const COMPILED: CompiledSkill[] = SKILLS_TAXONOMY.map((name) => {
  const escaped = escapeTerm(name).replace(/\s+/g, "\\s+");
  const pattern = new RegExp(`${LEFT_GUARD}${escaped}${RIGHT_GUARD}`, "i");
  const context = CONTEXT_REQUIRED[name];
  return context ? { name, pattern, context } : { name, pattern };
});

export interface SkillExtractionInput {
  title?: string | null;
  description?: string | null;
  /**
   * The employer the posting is for, when the caller knows it.
   *
   * Rule 3 rejects a skill whose sentence names the employer rather than the role (a customer list, a partnership
   * statement). The phrase list catches "trusted by", "our customers include" and the like; this field catches the
   * case the phrase list cannot - the sentence simply names the company, e.g. "Kailera Therapeutics uses GCP".
   * Optional: without it the rule works exactly as before.
   */
  company?: string | null;
}

export interface SkillExtractionResult {
  /** Characters of description the caller made available, whether or not they were read. */
  skippedDescriptionChars?: number;
  /** Canonical taxonomy names, deduped, capped at SKILL_MATCH_LIMIT. */
  skills: string[];
  /** True when at least one skill came from the title (a title hit is stronger evidence). */
  fromTitle: boolean;
  /** How many taxonomy terms had a whole-word hit rejected by the context guard. */
  contextRejected: number;
  /** How many tool nouns were rejected because the title is not in that tool's field. */
  fieldRejected: number;
  /** How many technical skills were rejected because the title is a non-technical occupation. */
  technicalTitleRejected: number;
  /** How many skills were rejected because the sentence describes the employer, not the role. */
  companyMentionRejected: number;
  /** How many ordinary English words were rejected for want of a requirements construction. */
  ordinaryWordRejected?: number;
  /** How many skills were rejected because every occurrence sat inside the employer's company-description region. */
  regionRejected?: number;
  /** True when the page was recognised as boilerplate and nothing was extracted. */
  boilerplatePage?: boolean;
  /** Characters of description actually scanned. */
  descriptionChars: number;
}

/**
 * Extracts canonical skills from a job title and description.
 * Deterministic and side-effect free: same input, same output, no clock, no network.
 */
/**
 * Options for a caller that needs less than the full extractor.
 *
 * `titleOnly` exists because the live write path cannot yet be trusted with body text (13 Dec 2026): a sample of 50
 * rows it had written found about one in four skills wrong, and every wrong one came from the description - a company
 * blurb ("we process every payment through our own payroll partner" -> Payroll), a product description ("the Platform
 * for AI Success" -> Machine Learning), or a neighbouring function ("at the intersection of Product Management" ->
 * Product Management). The skills filter is live, so a wrong skill makes it exclude a job a reader should have seen.
 * The title is the strongest single signal we have, so this writes what the title supports and leaves the rest null.
 */
export interface SkillExtractionOptions {
  titleOnly?: boolean;
}

/** What the extractor saw and what it read. `skippedDescriptionChars` is the coverage trade, in characters. */
export interface SkillExtractionStats {
  descriptionChars: number;
  skippedDescriptionChars: number;
}

export function extractJobSkills(input: SkillExtractionInput, options: SkillExtractionOptions = {}): SkillExtractionResult {
  const title = (input.title || "").trim();
  const fullDescription = (input.description || "").slice(0, DESCRIPTION_SCAN_CHARS);
  const description = options.titleOnly ? "" : fullDescription;
  const skippedDescriptionChars = options.titleOnly ? fullDescription.length : 0;
  const haystack = `${title}\n${description}`;
  // Lowercased once: rule 3 compares a sentence against the employer's name when the caller supplies it.
  const companyName = (input.company || "").trim().toLowerCase();
  // The region is computed over `haystack`, the same string every index below is taken from. It used to be computed
  // over `fullDescription`, which is `haystack` with the title and its newline removed: every rule-6 comparison was
  // then short by `title.length + 1`, so the window reached backwards into the role text by exactly the length of the
  // title. The same posting kept Kubernetes under "Ops Lead" and dropped it under "Senior Director of Commercial
  // Strategy and Business Operations EMEA", and since rowSkillsForIngest reads the body, a dropped skill filters a
  // real job out of the live list. One string, one coordinate space.
  const region = aboutRegion(haystack);
  if (!haystack.trim()) {
    return { skills: [], fromTitle: false, contextRejected: 0, fieldRejected: 0, technicalTitleRejected: 0, companyMentionRejected: 0, descriptionChars: fullDescription.length, skippedDescriptionChars };
  }

  if (BOILERPLATE_PAGE_RE.test(title) || BOILERPLATE_PAGE_RE.test(haystack.slice(0, 600))) {
    return { skills: [], fromTitle: false, contextRejected: 0, fieldRejected: 0, technicalTitleRejected: 0, companyMentionRejected: 0, ordinaryWordRejected: 0, boilerplatePage: true, descriptionChars: fullDescription.length, skippedDescriptionChars };
  }

  const found = new Set<string>();
  let contextRejected = 0;
  let fieldRejected = 0;
  let technicalTitleRejected = 0;
  let companyMentionRejected = 0;
  let ordinaryWordRejected = 0;
  let regionRejected = 0;
  let fromTitle = false;
  const nonTechnicalTitle = NON_TECHNICAL_TITLE.test(title) && !TECHNICAL_TITLE.test(title);

  for (const skill of COMPILED) {
    if (!skill.pattern.test(haystack)) continue;
    if (skill.context && !skill.context.test(haystack)) {
      contextRejected++;
      continue;
    }
    const fieldGate = TOOL_FIELD_GATE[skill.name];
    // A tool named in the TITLE is in the role's field by definition ("Google Ads Manager", "CRM Manager"):
    // the gate is for body text, never for a title hit.
    if (fieldGate && !fieldGate.test(title) && !skill.pattern.test(title)) {
      fieldRejected++;
      continue;
    }
    // Rule 2: a technical skill on a non-technical title, unless the title itself names the skill.
    if (nonTechnicalTitle && TECHNICAL_SKILL.test(skill.name) && !skill.pattern.test(title)) {
      technicalTitleRejected++;
      continue;
    }
    const idxs = allIndices(skill.pattern, haystack);
    // Rule 6: every occurrence sits inside the company-description region. One occurrence outside it is a real skill.
    if (region && idxs.length > 0 && idxs.every((i) => i >= region.start && i < region.end)) {
      regionRejected++;
      continue;
    }
    // Rule 3: every occurrence sits in a sentence that names the employer or a client. One occurrence in a sentence
    // about the role is a real skill - the same all-occurrences test as Rule 6, for the same reason.
    if (idxs.length > 0 && !skill.pattern.test(title)) {
      const allMentions = idxs.every((i) => {
        const sentence = sentenceAround(haystack, i);
        return COMPANY_MENTION_RE.test(sentence) || (companyName.length > 0 && sentence.toLowerCase().includes(companyName));
      });
      if (allMentions) {
        companyMentionRejected++;
        continue;
      }
    }
    // Rule 5: an ordinary English word counts only inside a requirements construction, or in the title.
    if (ORDINARY_WORD_SKILLS.has(skill.name) && !skill.pattern.test(title) && !(ORDINARY_WORD_FIELD[skill.name]?.test(title))) {
      const hit = skill.pattern.exec(haystack);
      const sentence = hit ? sentenceAround(haystack, hit.index) : "";
      if (!REQUIREMENT_CONTEXT_RE.test(sentence)) {
        ordinaryWordRejected++;
        continue;
      }
    }
    found.add(skill.name);
    if (!fromTitle && skill.pattern.test(title)) fromTitle = true;    if (found.size >= SKILL_MATCH_LIMIT) break;
  }

  return { skills: Array.from(found), fromTitle, contextRejected, fieldRejected, technicalTitleRejected, companyMentionRejected, ordinaryWordRejected, regionRejected, boilerplatePage: false, descriptionChars: fullDescription.length, skippedDescriptionChars };
}
