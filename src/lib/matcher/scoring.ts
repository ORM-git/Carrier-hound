import { CandidateProfile, WorkExperienceItem } from "../resume/types";
import { SKILLS_TAXONOMY } from "../resume/parser";
import { recencyPoints } from "../jobs/recommendations";
import { extractJobExperience } from "../jobs/jobExperience";
import { skillKey, skillValuePart } from "../jobs/skillKey";
import { MASKED_COMPANY_PLACEHOLDER } from "@/lib/jobs/radarCompanies";

export interface FitDiagnosticsResult {
  score: number; // 0 to 100
  scoreGrade: "high" | "good" | "moderate" | "low";
  matchedSkills: string[];
  missingSkills: string[];
  inferredSignals: string[];
  whyYouFit: string[];
  gaps: string[];
  jobRequiredSkills: string[];
  breakdown: {
    skillScore: number;
    titleScore: number;
    experienceScore: number;
    remoteScore: number;
    yearsOfExperience: number;
    seniorityAdjustment?: number;
  };
}

/**
 * Genuine tech skill alias mapping with explicit canonical boundaries.
 * Distinct technologies are strictly segregated (React != React Native, Java != JavaScript, SQL != PostgreSQL).
 */
export const GENUINE_SKILL_ALIASES: Record<string, string[]> = {
  react: ["react", "react.js", "reactjs"],
  "react native": ["react native", "react-native", "reactnative"],
  javascript: ["javascript", "js", "es6", "es6+", "ecmascript"],
  java: ["java", "core java"],
  typescript: ["typescript", "ts"],
  sql: ["sql"],
  postgresql: ["postgresql", "postgres", "pg"],
  mysql: ["mysql"],
  sqlite: ["sqlite", "sqlite3"],
  "node.js": ["node.js", "nodejs", "node"],
  vue: ["vue", "vue.js", "vuejs"],
  python: ["python", "python3", "py"],
  golang: ["golang", "go"],
  kubernetes: ["kubernetes", "k8s"],
  aws: ["aws", "amazon web services"],
  gcp: ["gcp", "google cloud", "google cloud platform"],
  azure: ["azure", "microsoft azure"],
  "c#": ["c#", "csharp", ".net", "dotnet", "asp.net"],
  "c++": ["c++", "cpp"],
  docker: ["docker"],
  "ci/cd": ["ci/cd", "continuous integration", "continuous delivery"],
  graphql: ["graphql", "gql"],
  "rest api": ["rest api", "rest", "restful", "restful api", "restful apis"],
  mongodb: ["mongodb", "mongo"],
  redis: ["redis"],
  html: ["html", "html5"],
  css: ["css", "css3"],
  tailwind: ["tailwind", "tailwind css", "tailwindcss"],
  sass: ["sass", "scss"],
};

export function getCanonicalSkillId(skill: string): string | null {
  const clean = skill.trim().toLowerCase();
  if (!clean) return null;
  if (GENUINE_SKILL_ALIASES[clean]) return clean;
  for (const [key, aliases] of Object.entries(GENUINE_SKILL_ALIASES)) {
    if (aliases.includes(clean)) return key;
  }
  const noPunct = clean.replace(/[-_.]/g, " ").replace(/\s+/g, " ").trim();
  if (GENUINE_SKILL_ALIASES[noPunct]) return noPunct;
  for (const [key, aliases] of Object.entries(GENUINE_SKILL_ALIASES)) {
    if (aliases.some((a) => a.replace(/[-_.]/g, " ").replace(/\s+/g, " ").trim() === noPunct)) {
      return key;
    }
  }
  return null;
}

/**
 * The key two skill names are compared by in the match score: the canonical alias id when the alias table knows the
 * name, else skillKey.
 *
 * 7.2 case 1: the alias table existed and the fit scorer used it, but the recommendation score compared skills with
 * skillKey alone, so a resume saying ReactJS, NodeJS, Postgres covered none of React, Node.js, PostgreSQL - the same
 * three skills scored as zero coverage. skillKey itself is untouched on purpose: it is mirrored by a Postgres
 * translate() and decides the saved-exclusion filter, so merging aliases there would change which jobs an exclusion
 * hides. Matching reads this key instead.
 */
export function skillMatchKey(value: unknown): string {
  const key = skillKey(value);
  if (!key) return "";
  return getCanonicalSkillId(key) ?? key;
}

export function areSkillsGenuineMatch(skillA: string, skillB: string): boolean {
  const aClean = skillA.trim().toLowerCase();
  const bClean = skillB.trim().toLowerCase();
  if (aClean === bClean) return true;

  const aCanon = getCanonicalSkillId(aClean);
  const bCanon = getCanonicalSkillId(bClean);
  if (aCanon && bCanon) {
    return aCanon === bCanon;
  }
  return false;
}

/**
 * Normalizes a skill string into its canonical alias tokens and sub-tokens.
 * E.g. 'SQL (PostgreSQL, MySQL)' -> tokens ['sql', 'postgresql', 'mysql', 'postgres', ...]
 */
export function normalizeSkillToTokens(skill: string): { original: string; tokens: Set<string> } {
  const tokens = new Set<string>();
  // Row 62 (20 Dec 2026): a resume that files its skills under its own headings ("Frameworks & Libraries: React")
  // reaches matching as the whole line. The server scorer strips that label with skillValuePart; this path did not, so
  // the same candidate matched React on the server and matched nothing in the browser fit score - measured on one
  // posting: plain React 11.67, labelled React 5.00, Vue 5.00. One label, one value, on both paths. The stored string
  // is untouched: this is matching only, the field classifier keeps reading what the resume wrote.
  const clean = skillValuePart(skill).trim().toLowerCase();
  if (!clean) return { original: skill, tokens };

  // 1. Direct canonical check on the full skill string
  const canonicalFull = getCanonicalSkillId(clean);
  if (canonicalFull) {
    tokens.add(canonicalFull);
    const aliases = GENUINE_SKILL_ALIASES[canonicalFull] || [];
    aliases.forEach((a) => tokens.add(a));
    return { original: skill, tokens };
  }

  // 2. If not a single known canonical skill, split on composite delimiters: parentheses, slashes, commas, semicolons, " and "
  tokens.add(clean);
  const parts = clean
    .split(/[\(\),\/;+]|\s+and\s+/i)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  for (const part of parts) {
    tokens.add(part);
    const partCanon = getCanonicalSkillId(part);
    if (partCanon) {
      tokens.add(partCanon);
      const aliases = GENUINE_SKILL_ALIASES[partCanon] || [];
      aliases.forEach((a) => tokens.add(a));
    } else {
      const alphanumeric = part.replace(/[\s\-_.]/g, "");
      if (alphanumeric) tokens.add(alphanumeric);
    }
  }

  return { original: skill, tokens };
}

/**
 * Computes whether a candidate skill matches a job required skill using canonical tokens.
 * Direct symmetric substring matching is explicitly prohibited to prevent false equivalences.
 */
export function doesSkillMatch(
  jobReqSkill: string,
  candidateSkills: Array<{ original: string; tokens: Set<string> }>
): { matched: boolean; candidateEvidence?: string } {
  const reqNormalized = normalizeSkillToTokens(jobReqSkill);

  for (const cand of candidateSkills) {
    // Check if any canonical token overlaps
    for (const reqToken of Array.from(reqNormalized.tokens)) {
      if (cand.tokens.has(reqToken)) {
        return { matched: true, candidateEvidence: cand.original };
      }
    }
  }

  return { matched: false };
}

/**
 * Calculates genuine total years of experience from work history.
 */
export function calculateYearsOfExperience(experience?: WorkExperienceItem[]): number {
  if (!experience || experience.length === 0) return 0;
  const currentYear = new Date().getFullYear();
  let totalYears = 0;

  for (const exp of experience) {
    if (!exp.startDate) continue;
    const startYearMatch = exp.startDate.match(/\b(19\d\d|20\d\d)\b/);
    if (!startYearMatch) continue;
    const startYear = parseInt(startYearMatch[1], 10);

    let endYear = currentYear;
    if (exp.endDate && !/\b(present|now|current)\b/i.test(exp.endDate)) {
      const endYearMatch = exp.endDate.match(/\b(19\d\d|20\d\d)\b/);
      if (endYearMatch) {
        endYear = parseInt(endYearMatch[1], 10);
      }
    }
    const duration = Math.max(0.5, endYear - startYear);
    totalYears += duration;
  }

  return Math.round(totalYears * 10) / 10;
}

export interface StandardJobScoringInput {
  id?: string;
  title: string;
  company?: string;
  description?: string;
  location?: string;
  remote?: boolean;
  remote_scope?: string;
  remoteScope?: string;
  category?: string;
  skills?: string[];
  /**
   * Lean Pro list rows (no description, no raw skills): the server's extractSkillsFromJob(FULL row), exact order and case.
   * Used as the evidenced-skills list ONLY when present (an empty list counts) and the row carries no description.
   */
  evidencedSkills?: string[];
  /** Explicit lean-list-row marker; evidencedSkills is honored only when this is true. */
  lean?: boolean;
  salary_text?: string;
  salary?: string;
  /**
   * The years a posting states, carried from the row instead of read out of its description.
   *
   * Why this exists (16 Dec): the feed's pool is about to stop carrying description text, and the experience
   * component reads the years a posting asks for out of that text. Blanking it turns "the ad asks for 8 years" into
   * "the ad asks for nothing", which falls back to the candidate-side ladder - measured on 900 real rows, that moved
   * the score on 3.4% to 17.4% of them depending on the profile, always upward for a senior reader and downward for a
   * graduate. So the figure travels with the row, and the description is only the fallback when nothing was stored.
   */
  requiredYearsMin?: number | null;
  apply_url?: string;
  applyUrl?: string;
  /** Server-side paywall mask marker; true means location/salary are intentionally blanked. */
  comp_masked?: boolean | null;
}

export const CATEGORY_LEVEL_WORDS = new Set([
  "engineering",
  "software engineering",
  "data engineering",
  "design",
  "product",
  "product management",
  "marketing",
  "sales",
  "operations",
  "finance",
  "accounting",
  "hr",
  "human resources",
  "customer support",
  "customer service",
  "customer-support",
  "legal",
  "healthcare",
  "cyber-security",
  "cybersecurity",
  "tech",
  "technology",
  "information technology",
  "administration",
  "general",
  "other",
  "recruiting",
  "talent acquisition",
  "internship",
  "internships",
]);

/**
 * Extracts ONLY skills actually evidenced in the job description, skills array, or title.
 * Never invents skills or pushes title-inferred assumptions as requirements.
 * Filters out category-level and department words (e.g. "engineering", "design")
 * so they are never classified as missing skills.
 * Handles missing/short description stubs identically across all surfaces.
 */
/** Step 2 of extractSkillsFromJob on its own: taxonomy skills evidenced in a substantive (60+ chars) description. */
export function extractDescriptionSkills(
  description: string | null | undefined,
  category?: string | null,
  opts?: { legacyBoundaries?: boolean }
): string[] {
  const found: string[] = [];
  const cleanDesc = (description || "").trim();
  if (cleanDesc.length < 60) return found;
  const descLower = cleanDesc.toLowerCase();
  const cat = category ? category.trim().toLowerCase() : "";
  for (const skill of SKILLS_TAXONOMY) {
    const lowerSkill = skill.toLowerCase();
    if (CATEGORY_LEVEL_WORDS.has(lowerSkill) || (cat && lowerSkill === cat)) continue;
    const escaped = lowerSkill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // Punctuation is a boundary, not part of the word (7.2 case 6). The old class accepted only whitespace, comma,
    // semicolon, slash and pipe, so "Python." "(Docker)" "Kubernetes:" and "AWS!" named nothing, the evidence set came
    // back short, and the skills part scored against a shorter list than the posting actually named. This class excludes
    // only what would make it a different skill, which keeps C++ and C# whole.
    const regex = opts?.legacyBoundaries
      ? new RegExp(`(?:^|[\\s,;/|])${escaped}(?:$|[\\s,;/|])`, "i")
      : new RegExp(`(?:^|[^a-z0-9+#])${escaped}(?:$|[^a-z0-9+#])`, "i");
    if (regex.test(descLower)) found.push(skill);
  }
  return found;
}

export function extractSkillsFromJob(job: StandardJobScoringInput, opts?: { legacyBoundaries?: boolean }): string[] {
  // Lean list row: the server already evidenced skills from the FULL row (raw skills + description + title). Present-but-empty is honored.
  // Authoritative ONLY for an explicit lean row (lean === true + array present). A full record with an empty/stub description ignores it.
  if (job.lean === true && Array.isArray(job.evidencedSkills)) return job.evidencedSkills.slice();
  const evidenced = new Set<string>();

  const isCategoryWord = (skill: string): boolean => {
    const lower = skill.trim().toLowerCase();
    if (CATEGORY_LEVEL_WORDS.has(lower)) return true;
    if (job.category && lower === job.category.trim().toLowerCase()) return true;
    return false;
  };

  // 1. If the job already has explicit skills array in database
  if (Array.isArray(job.skills) && job.skills.length > 0) {
    job.skills.forEach((s) => {
      if (s && typeof s === "string" && s.trim() && !isCategoryWord(s)) {
        evidenced.add(s.trim());
      }
    });
  }

  // 2. Search substantive description for evidenced skills (requires minimum 60 chars)
  const cleanDesc = (job.description || "").trim();
  if (cleanDesc.length >= 60) {
    extractDescriptionSkills(cleanDesc, job.category, opts).forEach((skill) => evidenced.add(skill));
  }

  // 3. Also check if title explicitly names a specific technology (e.g. "React Developer", "Python Engineer")
  const titleText = (job.title || "").toLowerCase();
  for (const skill of SKILLS_TAXONOMY) {
    if (isCategoryWord(skill)) continue;
    const lowerSkill = skill.toLowerCase();
    const escaped = lowerSkill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    // \b cannot close a match on "C++" or "C#" - the last character is not a word character - so a title naming
    // either named neither (7.2 case 6). Same boundary as the description scan above.
    const regex = opts?.legacyBoundaries
      ? new RegExp(`\\b${escaped}\\b`, "i")
      : new RegExp(`(?:^|[^a-z0-9+#])${escaped}(?:$|[^a-z0-9+#])`, "i");
    if (regex.test(titleText)) {
      evidenced.add(skill);
    }
  }

  return Array.from(evidenced).filter((s) => !isCategoryWord(s));
}

/**
 * Extracts domain-level signals inferred from title/category (kept separate from actual requirements).
 */
export function extractInferredDomainSignals(job: {
  title?: string;
  category?: string;
}): string[] {
  const signals: string[] = [];
  const t = (job.title || "").toLowerCase();
  const c = (job.category || "").toLowerCase();

  if (t.includes("frontend") || t.includes("front-end")) signals.push("Frontend Architecture");
  if (t.includes("backend") || t.includes("back-end")) signals.push("Backend & API Systems");
  if (t.includes("full") && t.includes("stack")) signals.push("Full-Stack Systems");
  if (t.includes("devops") || t.includes("cloud") || t.includes("sre")) signals.push("Cloud & Infrastructure");
  if (t.includes("data") || t.includes("ml") || t.includes("ai")) signals.push("Data & ML Pipelines");
  if (c && c !== "other" && !signals.includes(c)) signals.push(c.toUpperCase());

  return signals;
}

export type SeniorityLevel = "intern" | "entry" | "mid" | "senior" | "lead";

export function detectCandidateSeniority(candidate: CandidateProfile): SeniorityLevel {
  const headline = (candidate.headline || "").toLowerCase();
  const summary = (candidate.summary || "").toLowerCase();
  const years = calculateYearsOfExperience(candidate.experience);

  if (/\b(intern|internship|co-op|coop)\b/i.test(headline)) return "intern";
  if (
    /\b(entry|entry-level|junior|jr\.?|associate|graduate|grad|new grad|fresher|apprentice|trainee)\b/i.test(headline) ||
    (/\b(entry|entry-level|junior|fresher|new grad)\b/i.test(summary) && years <= 2)
  ) {
    return "entry";
  }
  if (/\b(lead|principal|staff|director|head of|vp|architect)\b/i.test(headline)) return "lead";
  if (/\b(senior|sr\.?)\b/i.test(headline)) return "senior";

  if (years <= 1.5) return "entry";
  if (years >= 5) return "senior";
  return "mid";
}

export function detectJobSeniority(title: string): SeniorityLevel {
  const t = (title || "").toLowerCase();
  if (/\b(intern|internship|co-op|coop)\b/i.test(t)) return "intern";
  if (/\b(lead|principal|staff|director|head of|vp|chief|architect)\b/i.test(t)) return "lead";
  if (/\b(senior|sr\.?)\b/i.test(t)) return "senior";
  if (/\b(junior|jr\.?|entry|entry-level|associate|graduate|new grad|apprentice|trainee|fresher)\b/i.test(t)) return "entry";
  return "mid";
}

export const DOMAIN_SKILL_TAXONOMY: Record<string, { patterns: RegExp; skills: string[] }> = {
  data_analytics: {
    patterns: /\b(data analyst|business analyst|bi analyst|analytics|reporting analyst|data analysis|insights analyst)\b/i,
    skills: ["sql", "python", "r", "excel", "tableau", "power bi", "data analysis", "statistics", "pandas", "looker", "bi", "reporting", "etl", "snowflake", "bigquery"],
  },
  data_engineering: {
    patterns: /\b(data engineer|etl developer|pipeline engineer|big data)\b/i,
    skills: ["python", "sql", "spark", "kafka", "airflow", "aws", "gcp", "snowflake", "etl", "databricks", "postgresql"],
  },
  frontend: {
    patterns: /\b(frontend|front-end|ui developer|web developer|react developer)\b/i,
    skills: ["javascript", "typescript", "react", "html", "css", "tailwind", "next.js", "vue", "redux", "ui"],
  },
  backend: {
    patterns: /\b(backend|back-end|api developer|server engineer|software engineer)\b/i,
    skills: ["python", "node.js", "java", "golang", "c#", "postgresql", "sql", "docker", "aws", "rest api", "graphql"],
  },
  machine_learning: {
    patterns: /\b(machine learning|ml engineer|ai engineer|data scientist|nlp|computer vision)\b/i,
    skills: ["python", "machine learning", "deep learning", "pytorch", "tensorflow", "scikit-learn", "sql", "ai", "pandas"],
  },
  devops_cloud: {
    patterns: /\b(devops|sre|site reliability|cloud engineer|platform engineer|infrastructure)\b/i,
    skills: ["docker", "kubernetes", "aws", "gcp", "azure", "terraform", "ci/cd", "linux", "git"],
  },
  qa_testing: {
    patterns: /\b(qa|quality assurance|test engineer|automation engineer|sdet)\b/i,
    skills: ["selenium", "cypress", "jest", "automation", "python", "javascript", "testing", "qa"],
  },
  security: {
    patterns: /\b(security|threat|soc|cybersecurity|infosec|incident response)\b/i,
    skills: ["cybersecurity", "security", "threat", "siem", "soc", "incident response", "network security", "compliance"],
  },
  product_management: {
    patterns: /\b(product manager|product owner|technical product)\b/i,
    skills: ["product management", "agile", "scrum", "jira", "roadmap", "user research", "analytics", "sql"],
  },
};

/**
 * Computes a transparent, reproducible fit score (0-100) and diagnostics breakdown.
 * Formula:
 * - Technical Skill Evidence (50%)
 * - Title & Role Alignment (25%)
 * - Experience & Seniority (15% based on actual years of experience)
 * - Location Compatibility (10% - 0 if geography restricted and not matching)
 *
 * Guarantees 100% score consistency across list cards, detail pages, and dashboards
 * by using the same normalized inputs and handling missing/short JDs identically.
 */
export function computeFitDiagnostics(
  candidate: CandidateProfile,
  job: StandardJobScoringInput
): FitDiagnosticsResult {
  const normalizedJob: StandardJobScoringInput = {
    id: job.id,
    title: job.title || "Untitled Position",
    company: job.company || MASKED_COMPANY_PLACEHOLDER,
    description: typeof job.description === "string" ? job.description : "",
    location: job.location || "",
    remote: Boolean(job.remote),
    remote_scope: job.remote_scope || job.remoteScope || (job.remote ? "worldwide" : undefined),
    category: job.category || "",
    skills: Array.isArray(job.skills) ? job.skills : [],
    evidencedSkills: job.lean === true && Array.isArray(job.evidencedSkills) ? job.evidencedSkills : undefined,
    lean: job.lean === true ? true : undefined,
    salary_text: job.salary_text || job.salary || "",
    requiredYearsMin: job.requiredYearsMin === undefined ? undefined : job.requiredYearsMin,
  };

  const candidateSkillTokens = (candidate.skills || []).map(normalizeSkillToTokens);
  const jobEvidencedSkills = extractSkillsFromJob(normalizedJob);
  const inferredSignals = extractInferredDomainSignals(normalizedJob);
  const jobTitleLower = (normalizedJob.title || "").toLowerCase();

  // 1. Skill Match Component (Weight: 50%)
  const matchedSkills: string[] = [];
  const missingSkills: string[] = [];
  const matchEvidenceMap: Record<string, string> = {};

  for (const skill of jobEvidencedSkills) {
    const matchRes = doesSkillMatch(skill, candidateSkillTokens);
    if (matchRes.matched) {
      matchedSkills.push(skill);
      if (matchRes.candidateEvidence) {
        matchEvidenceMap[skill] = matchRes.candidateEvidence;
      }
    } else {
      missingSkills.push(skill);
    }
  }

  // Count candidate's domain skills for the job title / category
  let matchedDomain: { key: string; skills: string[] } | null = null;
  for (const [key, domain] of Object.entries(DOMAIN_SKILL_TAXONOMY)) {
    if (domain.patterns.test(jobTitleLower) || (normalizedJob.category && domain.patterns.test(normalizedJob.category))) {
      matchedDomain = { key, skills: domain.skills };
      break;
    }
  }

  let candidateDomainSkillCount = 0;
  if (matchedDomain) {
    for (const dSkill of matchedDomain.skills) {
      if (doesSkillMatch(dSkill, candidateSkillTokens).matched) {
        candidateDomainSkillCount++;
      }
    }
  }

  let skillScore = 0;
  if (jobEvidencedSkills.length >= 3) {
    // Rich job posting with explicit requirements list. Owner, 15 Dec: not rounded. Two postings that match 7 of 10
    // and 8 of 10 skills are different answers, and rounding them to the same integer was one of the reasons a whole
    // feed read the same percentage.
    const skillRatio = matchedSkills.length / jobEvidencedSkills.length;
    skillScore = skillRatio * 50;
  } else if (jobEvidencedSkills.length > 0) {
    // 1-2 tagged skills (common in scraped jobs that only have ['ai'] or ['sql'])
    const listedRatioScore = Math.round((matchedSkills.length / jobEvidencedSkills.length) * 20);
    let domainScore = 0;
    if (candidateDomainSkillCount >= 4) domainScore = 30;
    else if (candidateDomainSkillCount >= 2) domainScore = 20;
    else if (candidateDomainSkillCount >= 1) domainScore = 10;
    skillScore = Math.min(50, Math.max(listedRatioScore + domainScore, matchedSkills.length > 0 ? 35 : 0));
  } else {
    // 0 listed skills
    if (candidateDomainSkillCount >= 4) skillScore = 35;
    else if (candidateDomainSkillCount >= 2) skillScore = 25;
    else if (candidateDomainSkillCount >= 1) skillScore = 15;
    else {
      const candidateHasRelevantSkill = (candidate.skills || []).some((s) => {
        const sLower = skillValuePart(s).toLowerCase();
        return jobTitleLower.includes(sLower) || (normalizedJob.category && normalizedJob.category.toLowerCase().includes(sLower));
      });
      if (candidateHasRelevantSkill) {
        skillScore = 20;
      } else if ((candidate.skills || []).length > 0) {
        skillScore = 10;
      } else {
        skillScore = 0;
      }
    }
  }

  // 2. Title & Role Alignment (Weight: 25%)
  let titleScore = 0;
  const headlineLower = (candidate.headline || "").toLowerCase();

  const TITLE_STOP_TOKENS = new Set([
    "senior", "junior", "entry", "level", "lead", "principal", "staff", "intern", "internship", "associate", "and", "the", "for", "with", "remote"
  ]);
  const jobTokens = jobTitleLower
    .split(/[\s\-_,()/]+/)
    .filter((t) => t.length > 2 && !TITLE_STOP_TOKENS.has(t));
  let titleMatches = 0;
  for (const token of jobTokens) {
    if (headlineLower.includes(token)) {
      titleMatches++;
    }
    for (const exp of candidate.experience || []) {
      if ((exp.role || "").toLowerCase().includes(token)) {
        titleMatches += 0.5;
        break;
      }
    }
  }

  // Owner, 15 Dec: continuous, not four buckets. Two tokens matched out of two is a full 25 and one of two is half,
  // instead of 25 / 18 / 10 / 0. The old buckets made every posting whose title shared two words with the resume land
  // on exactly 25, which is how fifty different jobs printed one number.
  titleScore = 25 * Math.min(1, Math.max(0, titleMatches / 2));

  // Seniority Alignment Adjustments
  const candSeniority = detectCandidateSeniority(candidate);
  const jobSeniority = detectJobSeniority(normalizedJob.title);
  const yearsOfExperience = calculateYearsOfExperience(candidate.experience);
  const hasDomainAlignment = skillScore > 0 || titleScore > 0;
  let seniorityAdjustment = 0;

  if (candSeniority === "entry" || candSeniority === "intern") {
    if (jobSeniority === "senior" || jobSeniority === "lead") {
      titleScore = Math.min(5, titleScore); // Heavy mismatch: cap title score at 5
      seniorityAdjustment = -20; // -20 penalty
    } else if ((jobSeniority === "entry" || jobSeniority === "intern") && hasDomainAlignment) {
      seniorityAdjustment = +10; // Entry match bonus when domain aligns!
    }
  } else if (candSeniority === "senior" || candSeniority === "lead") {
    if (jobSeniority === "entry" || jobSeniority === "intern") {
      titleScore = Math.min(8, titleScore); // Overqualified penalty
      seniorityAdjustment = -15;
    } else if ((jobSeniority === "senior" || jobSeniority === "lead") && hasDomainAlignment) {
      seniorityAdjustment = +10; // Senior match bonus when domain aligns!
    }
  } else if (candSeniority === "mid") {
    if (jobSeniority === "mid" && hasDomainAlignment) {
      seniorityAdjustment = +5;
    } else if (jobSeniority === "senior" && yearsOfExperience < 3) {
      seniorityAdjustment = -5;
    }
  }

  // 3. Years of experience (Weight: 15%). This is the YEARS part, not relevant experience: the job's stated
  // requirement is a number of years and belongs to the tile that says years.
  //
  // Until 13 Dec 2026 this part read the candidate's years alone, so "7+ years" and "new grad" scored identically for
  // the same candidate. When the ad states a figure, the candidate's years are compared against it: inside or above
  // the band scores full, one year short scores 12, two or more short scores 8. Being over the band is deliberately
  // not penalised here - the seniority rule owns over-qualification, and penalising one mismatch twice would stop the
  // composition being explainable. A row that states no figure keeps the old candidate-side ladder, because absent
  // data must not become a penalty.
  const jobYears = normalizedJob.requiredYearsMin === undefined || normalizedJob.requiredYearsMin === null
    // Nothing stored: read the figure from the text, exactly as before this field existed.
    ? extractJobExperience({ title: normalizedJob.title, description: normalizedJob.description })
    : { requiredYearsMin: normalizedJob.requiredYearsMin };
  let experienceScore = 0;

  if (jobYears.requiredYearsMin !== null) {
    const shortfall = jobYears.requiredYearsMin - yearsOfExperience;
    experienceScore = shortfall <= 0 ? 15 : shortfall <= 1 ? 12 : 8;
  } else if (yearsOfExperience >= 5) experienceScore = 15;
  else if (yearsOfExperience >= 2) experienceScore = 12;
  else if (yearsOfExperience >= 0.5) experienceScore = 8;
  else if (yearsOfExperience > 0) experienceScore = 4;
  else experienceScore = candSeniority === "entry" || candSeniority === "intern" ? 2 : 0;

  if (jobSeniority === "senior" || jobSeniority === "lead") {
    if (yearsOfExperience < 1) {
      experienceScore = 0; // 0 points for senior role with 0 or negligible years
    } else if (yearsOfExperience < 4) {
      experienceScore = Math.min(experienceScore, 4);
    }
  }

  // 4. Remote & Location Compatibility (Weight: 10%)
  // STRICT: Do not award default points when geography restrictions exist
  let remoteScore = 0;
  const jobRemote = (normalizedJob.remote_scope || "").toLowerCase();
  const jobLoc = (normalizedJob.location || "").toLowerCase();
  const candLoc = (candidate.location || "").toLowerCase();

  const isWorldwide =
    jobRemote === "worldwide" ||
    (/\b(worldwide|anywhere|global|work from anywhere)\b/i.test(jobLoc) &&
      !/\b(us only|u\.s\. only|united states only|uk only|eu only|india only)\b/i.test(jobLoc));

  const isGeographicallyRestricted =
    jobRemote === "country_restricted" ||
    /\b(united states|u\.s\.|usa|remote - us|remote \(us\)|uk|canada|india|germany|europe|emea|apac)\b/i.test(jobLoc) ||
    (!isWorldwide && normalizedJob.location && !jobLoc.includes("remote"));

  if (isWorldwide) {
    remoteScore = 10;
  } else if (candLoc && jobLoc && (jobLoc.includes(candLoc) || candLoc.includes(jobLoc))) {
    remoteScore = 10;
  } else if (isGeographicallyRestricted) {
    remoteScore = 0; // Restricted to another region
  } else if (jobRemote === "remote" || jobLoc.includes("remote")) {
    remoteScore = 5; // General remote with unspecified eligibility
  } else {
    remoteScore = 0;
  }

  // Sum components
  const finalScore = Math.min(
    100,
    Math.max(5, skillScore + titleScore + experienceScore + remoteScore + seniorityAdjustment)
  );

  const scoreGrade = gradeForScore(finalScore);

  // Construct factual "Why You Fit" reasons
  const whyYouFit: string[] = [];
  if (matchedSkills.length > 0) {
    const evidenceSnippets = matchedSkills.slice(0, 3).map((s) => {
      const orig = matchEvidenceMap[s];
      return orig && orig.toLowerCase() !== s.toLowerCase() ? `${s} (via "${orig}")` : s;
    });
    whyYouFit.push(
      `Evidenced ${matchedSkills.length} of ${jobEvidencedSkills.length} listed requirements: ${evidenceSnippets.join(", ")}${matchedSkills.length > 3 ? ` +${matchedSkills.length - 3} more` : ""}.`
    );
  } else if (candidateDomainSkillCount >= 3 && matchedDomain) {
    whyYouFit.push(
      `Strong foundational domain skill coverage for ${matchedDomain.key.replace("_", " ")} role.`
    );
  }

  if (titleMatches >= 1) {
    whyYouFit.push(
      `Background as "${candidate.headline || candidate.experience?.[0]?.role || "Engineer"}" aligns with "${normalizedJob.title}".`
    );
  }

  if ((candSeniority === "entry" && (jobSeniority === "entry" || jobSeniority === "intern")) || (candSeniority === "senior" && (jobSeniority === "senior" || jobSeniority === "lead"))) {
    whyYouFit.push(`Seniority level (${jobSeniority}) aligns directly with your career stage.`);
  }

  if (yearsOfExperience > 0) {
    whyYouFit.push(`~${yearsOfExperience} years of work history provides relevant seniority for this opening.`);
  }

  if (isWorldwide) {
    whyYouFit.push("Worldwide remote role with flexible location compatibility.");
  } else if (remoteScore === 10) {
    whyYouFit.push("Location aligns with role's geographic eligibility.");
  }

  if (whyYouFit.length === 0) {
    whyYouFit.push("Core background provides a foundation for this position.");
  }

  // Construct "Gaps" reasons
  const gaps: string[] = [];
  if (candSeniority === "entry" && (jobSeniority === "senior" || jobSeniority === "lead")) {
    gaps.push(
      `Seniority mismatch: Role is ${jobSeniority} level, but your profile is entry level.`
    );
  } else if (candSeniority === "senior" && (jobSeniority === "entry" || jobSeniority === "intern")) {
    gaps.push(
      `Seniority mismatch: Role is entry/junior level, but your profile indicates senior experience.`
    );
  }

  if (missingSkills.length > 0) {
    gaps.push(
      `Skills mentioned in listing without explicit resume evidence (${missingSkills.length}): ${missingSkills.slice(0, 5).join(", ")}${missingSkills.length > 5 ? "..." : ""}.`
    );
  }

  if (jobSeniority === "senior" && yearsOfExperience < 4) {
    gaps.push(`Senior role scope typically requires 5+ years; resume shows ~${yearsOfExperience} years.`);
  }

  if (isGeographicallyRestricted && remoteScore === 0) {
    gaps.push(`Listing has geographic restrictions (${normalizedJob.location || "specific region"}) that may not match your profile location.`);
  }

  return {
    score: finalScore,
    scoreGrade,
    matchedSkills,
    missingSkills,
    inferredSignals,
    whyYouFit,
    gaps,
    jobRequiredSkills: jobEvidencedSkills,
    breakdown: {
      skillScore,
      titleScore,
      experienceScore,
      remoteScore,
      yearsOfExperience,
      seniorityAdjustment,
    },
  };
}

/**
 * Single shared scoring function used across list card, detail page, dashboard, and Top 10.
 */
export const calculateConsistentJobMatchScore = computeFitDiagnostics;

export function gradeForScore(score: number): FitDiagnosticsResult["scoreGrade"] {
  if (score >= 75) return "high";
  if (score >= 55) return "good";
  if (score >= 35) return "moderate";
  return "low";
}

/**
 * Recommendation lists rank and display the shared recommendation score (src/lib/jobs/recommendations.ts);
 * computeFitDiagnostics only supplies the explanation (matched/missing skills, why-you-fit). This puts the
 * shared score and its grade on the diagnostics so the number shown matches the ranking.
 */
export function withSharedScore(diagnostics: FitDiagnosticsResult, sharedScore: number): FitDiagnosticsResult {
  const score = Math.max(0, Math.min(100, Math.round(sharedScore)));
  return { ...diagnostics, score, scoreGrade: gradeForScore(score) };
}

/** Bump when the shared recommendation scorer or computeFitDiagnostics changes, so cached display scores are dropped. */
/**
 * 5 (owner, 14 Dec): the role term no longer pays for a generic title noun or a field-collision word, and an entry or
 * intern reader keeps a stretch title at a damped score instead of losing the row. Both change the number a row gets,
 * so the version says so and the golden corpus and the row-75 baseline were regenerated in the same commit.
 * 6 (owner, 14 Dec): the displayed number is the 9 Dec curve again (raw 0 -> 50, 78 -> 95, 100 -> 99, floor 50). The
 * computed total and the ranking are unchanged, but the number a row serves moves, so the version says so.
 */
/**
 * 7 (owner, 14 Dec): the score is the parsed resume compared against the job - four parts (skills, experience,
 * seniority, industry), each skipped when the job does not state it, with no preference parts and no base. 6 was the
 * display curve alone; this changes the number itself, so a cached row scored under 6 cannot be reused under 7.
 */
/**
 * 8 (owner, 14 Dec): the experience part reads the years the job asks for, one-sided, from the same source that draws
 * the card's years chip; a job that states no years leaves the part unstated instead of being scored against the
 * midpoint of its level. A degree row inside experience_json no longer counts as employment, so the years themselves
 * move. The number a row gets changes, so a cached row scored under 7 cannot be reused under 8.
 */
/**
 * 9 (owner, 14 Dec): a job that lists no skills of its own and whose text mentions none of the reader's no longer scores
 * a stated 0 on the skills part - it is unstated, like the experience part when the job states no years. Measured: 373
 * of the 600 newest rows list no skills, and every one of them produced a stated zero. The number a row gets changes,
 * so a cached row scored under 8 cannot be reused under 9.
 */
/**
 * 11 (owner, 15 Dec, second pass): the number a reader sees is composed in recommendations.ts (99 x the weighted mix of
 * skills, experience, seniority and industry), not by the fit diagnostics alone, and that composition was still quantised:
 * the four parts returned rounded points off hand-picked buckets, so a whole feed printed one value. The parts are
 * continuous now, skills carry the most weight, and a part nobody could measure is credited at half of what the
 * measurable parts scored instead of being renormalised away. The number a row gets changes, so a cached row scored
 * under 10 cannot be reused under 11.
 */
/**
 * 12 (owner, 15 Dec, third pass): a Free reader's number is computed over the same inputs as a Pro reader's. The paywall
 * is the skills list, not the arithmetic, so the Free lane no longer strips the posting's skills and description before
 * scoring. Only the number changes: the breakdown a Free read returns keeps its hidden tiles, and no skills list is
 * shown. The number a row gets changes for a Free viewer, so a cached row scored under 11 cannot be reused under 12.
 */
/**
 * 15 (owner, 22 Dec 2026, option 2 of the seniority-scale question put to him on 15 Dec): the seniority part is a 0-100
 * scale of its own - the reader's own level is 100 and two levels above it is 50 - in place of the curve that put a
 * two-level stretch at 29. A level match is unchanged at full credit; every mismatch moves up, most of all the
 * two-level stretch, which the old curve punished hardest. Measured on one fixture with all four parts stated: a
 * Director row 86 -> 90 and a Staff row 89 -> 92, against a Senior match that stays 99. The first level above the
 * reader costs the most (40 points, so one up is 60 and two up is the 50 he named), which is also what keeps a stated
 * one-level stretch from out-earning a row whose level nobody stated. The number a row gets changes
 * for every row whose title and the reader's titles disagree on level, so a cached row scored under 14 cannot be
 * reused under 15.
 */
/**
 * 16: 7.2 cases 1, 4, 5 and 6 (23 Dec 2026) - aliases in the match score, a reader's level read from years when no
 * title states one, level words that point at a role, and skill boundaries that tolerate punctuation and keep C++ and
 * C# whole. 15 stays reachable (PREVIOUS_MATCH_SCORE_VERSION) so the same row can be scored both ways and the pair
 * logged; the golden corpus is re-baselined at 16.
 */
/**
 * 19: the field vocabulary. A resume lands in a field from the technologies it names, not only from a job title or a
 * heading, so a profile whose skills say React and Python counts as engineering even when no label says so. Measured on
 * the golden corpus: 22 (job, profile) pairs move, three of them up a band (low -> moderate) and none down. Rows scored
 * under 18 cannot be reused under 19.
 */
export const MATCH_SCORE_VERSION = 19;
/** The scorer the current one replaces. Reachable on purpose: see scoreJobRecommendation's shadow line. */
export const PREVIOUS_MATCH_SCORE_VERSION = 18;

/** FNV-1a 32-bit, hex: change detection for score inputs, not a security hash. */
export function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

// jobs-row columns the recommendation scorer reads. Paid inputs are only selected (and scored) on Pro paths.
const SCORE_INPUT_COLUMNS = ["title", "location", "remote", "remote_scope", "remote_eligibility", "job_type", "category", "country_code", "posted_at"] as const;
// salary_period: the salary filter annualises salary_min/max by it, so a period-only change can flip eligibility.
const PAID_SCORE_INPUT_COLUMNS = ["description", "skills", "salary_text", "salary_min", "salary_max", "currency", "salary_period"] as const;
/**
 * The stored inputs the score falls back on when a row's text does not answer (row 344, 1 Jan 2027).
 *
 * The years come from the text, then requiredYearsMin, then the experience_years pair; the skills of a lean row come
 * from evidencedSkills. A backfill can rewrite any of them with no deploy, and the revision covered none of them, so the
 * number moved under an unchanged revision and a surface that held the old number had no reason to drop it.
 */
const STORED_SCORE_INPUTS = ["experience_years_min", "experience_years_max", "requiredYearsMin", "evidencedSkills", "lean"] as const;

/**
 * Authoritative revision of a job's score inputs, stamped by every jobs API route (list and detail) from the
 * same jobs-table columns, so the client only reuses a feed score for a job whose inputs are unchanged.
 * Includes MATCH_SCORE_VERSION, so a scoring change also invalidates. Also includes the score's recency points at
 * `now` (the same reference instant the response scored this row at): recency is a continuous decay, and the
 * revision moves with its integer contribution (round(recencyPoints)), so it is stable between refetches and a
 * job ageing into another recency point gets a new revision. Because the displayed score rounds the total and
 * the non-recency base can be fractional, the displayed score can differ by at most 1 point inside one recency
 * step window without the revision moving; the drift self-heals at the next step.
 */
/**
 * A stable digest of the answers a score was computed over.
 *
 * The revision used to cover only the row, so two routes that scored the same row against different answers produced the
 * same revision: the detail adopted the feed's number and printed its own breakdown underneath it (owner report, 13 Dec:
 * ring 95 over tiles that sum to 80.45 on a Marketing Manager row). The digest is part of the revision now, so a number is
 * only reused by a surface that scored the same row with the same answers. Keys are sorted at every level, so two
 * equal answer objects always hash the same whatever order they were built in.
 */
export function scoreAnswersRevision(answers: unknown): string {
  if (answers === null || answers === undefined) return "none";
  const canonical = (value: any): any => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      const out: Record<string, any> = {};
      for (const k of Object.keys(value).sort()) out[k] = canonical(value[k]);
      return out;
    }
    return value;
  };
  return fnv1aHex(JSON.stringify(canonical(answers)));
}

export function scoreInputRevision(row: Record<string, unknown>, _includePaidInputs: boolean, now: number, answers?: unknown): string {
  // Owner, 15 Dec: the revision hashes exactly the inputs the score reads, on both lanes. Since the Free score now reads
  // the posting's skills, description and salary columns (the paywall is the skills list, not the arithmetic), a revision
  // that skipped them kept the same value across a salary-only or skills-only change, and a cached Free score was served
  // under a revision that no longer described its inputs. This is a cache-contract change: Free revisions now hash the
  // paid columns too, so every Free cache entry written before it is invalid and will be recomputed. That is the point.
  // The parameter stays because every caller passes it positionally; it no longer changes the digest.
  const cols: readonly string[] = [...SCORE_INPUT_COLUMNS, ...PAID_SCORE_INPUT_COLUMNS];
  // Recency is a continuous decay now, so hash its integer contribution: the revision stays stable between
  // refetches (the score cache keeps working) and moves when the job ages into another recency point.
  // A column that throws on read is treated as absent: the revision is a cache key, not a place to 500 a feed.
  const readCol = (c: string) => { try { return row[c] ?? null; } catch { return null; } };
  const inputs: unknown[] = [...cols.map(readCol), Math.round(recencyPoints(row as Parameters<typeof recencyPoints>[0], now))];
  // Named, and appended only where the row states one, so a row that carries none keeps the revision it had, and a route
  // that reads a null agrees with one that read nothing.
  const stored = STORED_SCORE_INPUTS.map((c) => [c, readCol(c)] as const).filter(([, v]) => v !== null && v !== false);
  if (stored.length > 0) inputs.push(stored);
  // The answers segment: the same row scored against different answers is a different score, so it is a different
  // revision. Cost of the stricter revision: within one reader it only moves when their saved answers change (a
  // preference save, a resume confirmation), which is one cache miss and one recompute per row - not per request.
  // The .p./.f. segment stays the audience marker it always was (it tells a reader which lane wrote the row); it is not
  // part of what the digest covers, so a Free row and a Pro row over the same inputs now share the same hash.
  return `${MATCH_SCORE_VERSION}.${_includePaidInputs ? "p" : "f"}.${fnv1aHex(JSON.stringify(inputs))}.a-${scoreAnswersRevision(answers)}`;
}

/**
 * The one displayed score for card, detail and Match Insights: the job's shared (server) score, else the fit
 * fallback computed from the same job object, one clamp. Same job object + candidate => same number everywhere.
 */
type MatchScoreEvidence = { matchScoreSuppressed?: boolean; tierProvenance?: { tier: number } };

export function isMatchScoreSuppressed(job: MatchScoreEvidence): boolean {
  // Only an explicit server flag suppresses a number now. A broader tier used to suppress it too, because the number
  // could not be printed under a lower-scoring exact row; the owner settled that on 13 Dec - every served job shows
  // its score, the tier decides the position and the card's pill says why it is there.
  return job.matchScoreSuppressed === true;
}

export function displayMatchScore(job: MatchScoreEvidence & { matchScore?: number | null }, fallback: { score: number } | null): number | null {
  if (isMatchScoreSuppressed(job)) return null;
  if (typeof job.matchScore === "number" && !Number.isNaN(job.matchScore)) return clampMatchScore(job.matchScore);
  return fallback && typeof fallback.score === "number" && !Number.isNaN(fallback.score) ? displaySumScore(fallback.score) : null;
}

/** Display clamp shared by every match-score surface (cards, detail, Match Insights). Idempotent on a remapped score. */
// Owner, 9 Dec: every job's shown score has a floor of 50 and never prints below it. The floor was removed on 14 Dec
// with the curve below; it is restored here on the owner's call of the same day. The floor is a display rule only -
// it never changes the computed score, the ranking, or the breakdown beside the number.
export const MATCH_SCORE_FLOOR = 50;
export const MATCH_SCORE_CEIL = 99;
export function clampMatchScore(score: number): number {
  // Bounds only. This used to lift every positive score back to MATCH_SCORE_FLOOR, which put a second floor on the
  // same number: once the zero rule started returning ZERO_MATCH_DISPLAY (35), a zero that reached a clamping path
  // read 50 while the same zero on a remapping path read 35 - the value depended on the surface. The curve owns the
  // floor now (it returns the zero rule for 0 and at least MATCH_SCORE_FLOOR for anything positive), so clamping only
  // keeps a value inside the scale.
  return Math.max(0, Math.min(MATCH_SCORE_CEIL, Math.round(score)));
}

/**
 * Owner 9 Dec: the shown score is a monotone remap of the raw recommendation score: raw 0 -> 50, raw 78 -> 95, raw 100 -> 99
 * (piecewise linear), floor 50 for every job (seniority hard-zero rows too), cap 99. Apply ONCE, where a raw score becomes a
 * wire/display score (sharedDisplayScore, the free card score, the browser fit fallback). A score already remapped goes
 * through clampMatchScore only. Two decimals are kept so ordering by this value matches ordering by raw; display rounds.
 */
/**
 * The ring, and why it does not equal the average of the tiles beside it.
 *
 * The tiles are each part as a whole percentage of its OWN maximum (role 40, location 30, level 20, job type 10,
 * recency 5). The ring is the weighted sum of those parts on that 105-point scale (recommendations.ts, totalScore),
 * capped at 100 and then remapped into the 50-99 display band here. So a job can honestly show Level 0% beside a
 * 90% ring: level's 20 points are empty and the other four carry the rest.
 *
 * This reads as a bug every few weeks (owner report 12 Dec: "5 he andar but bahar 4", and the level-0 question
 * with it). It is not one. Making the ring the tiles' average would change what the score means for every job, so
 * that is a scoring decision, not a display fix.
 */
// Owner, 14 Dec: the piecewise curve removed on 14 Dec is back, on the owner's call, exactly as it was: raw 0 -> 50,
// raw 78 -> 95, raw 100 -> 99, linear in between, floor 50 for every positive score, cap 99. Ranking is untouched -
// the feed is ordered by the raw total and this only changes the number printed on top of it.
/**
 * What a row that shares nothing with the resume displays.
 *
 * Owner, 14 Dec, on his live feed with zeros on it: "zero to nhi rakhna he 30 40 hi dedo" and "Jobright ka match nhi
 * ho rha to thodi na wo zero deta he". A zero reads as a broken measurement rather than a low match, and the ring
 * renders empty with no tier word. 35 sits inside the range he gave and below the curve's floor of 50, so a row that
 * matches nothing still reads lower than a row that matches a little - the order is preserved, not flattened.
 *
 * This supersedes the 13 Dec rule that a genuine zero prints 0. That rule was written when a zero was rare and meant
 * "we measured this and it is nothing"; now that the number is the resume against the job, a zero is common. Raise it
 * to 40 by changing this line.
 */
export const ZERO_MATCH_DISPLAY = 35;

/**
 * Owner, 21 Dec, option (a), on a card that read 93% and expanded to a single "industry 100%" line: the number a card
 * prints is the sum of the parts shown beside it, so there is no curve between the two any more. This is that one
 * arithmetic, for every surface that prints a number from a raw total (the feed, search, the pro list, Top Ten, the
 * page cut's displayed value, the dashboard panel and the browser fit fallback).
 *
 *  - A positive total prints rounded, and a non-zero under 1 prints 1: a near miss is a measurement, not a zero.
 *  - Nothing prints below ZERO_MATCH_DISPLAY (35). That is a DISPLAY MINIMUM and not arithmetic: on a row whose parts
 *    add up to less, the number prints 35 and the surface marks it as a minimum, so the reader is never shown 35 as
 *    though the parts had added up to it. Owner, 14 Dec ("zero to nhi rakhna he 30 40 hi dedo") and 16 Dec ("Nhi 35
 *    rakho pro k liye") on a page where 23 of 25 cards were floored: a floor on every card is what he asked for twice.
 *    An unstated floor would invert the order (a rejected row at 35 above a genuine 16), which is why it is stated.
 *  - Nothing prints above MATCH_SCORE_CEIL, and nothing prints a decimal.
 *
 * boostBelow80 and remapResumeScore are no longer part of a printed number. They were what let a card print 93 above a
 * single 100% part: industry alone is 12 points of the mix, so the printed number could not be reproduced from the
 * parts, which is the defect the owner reported.
 */
export function displaySumScore(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return ZERO_MATCH_DISPLAY;
  if (!(raw > 0)) return ZERO_MATCH_DISPLAY;
  return Math.max(ZERO_MATCH_DISPLAY, Math.min(MATCH_SCORE_CEIL, Math.round(raw)));
}

export function remapMatchScore(raw: number): number {
  if (typeof raw !== "number" || Number.isNaN(raw)) return MATCH_SCORE_FLOOR;
  const r = Math.max(0, Math.min(100, raw));
  // Owner, 13 Dec 20:20, superseded on 14 Dec (see ZERO_MATCH_DISPLAY): a row whose relevance is genuinely zero used
  // to print 0 rather than the curve's floor. It now prints the zero floor, and only the exact zero moves: the curve
  // above it, and every anchor on it (78 -> 95, 100 -> 99), is unchanged.
  if (r <= 0) return ZERO_MATCH_DISPLAY;
  // Owner, 15 Dec: one straight band, anchored where a row that matches NOTHING lands rather than at zero.
  //
  // Location, recency and salary are worth 30 raw points between them under the current weights, and every fresh,
  // salaried, in-country row collects all 30 whether or not it matches the reader at all. A band that ran from raw 0
  // to raw 100 carried those 30 points a third of the way up the scale, so a nothing-match read 74.5. Anchoring the
  // band at that floor puts nothing-match at 50, a half match mid-scale, and keeps 99 for a perfect one.
  const anchor = Math.min(
    99,
    (RECOMMENDED_RANKING_WEIGHTS.locationRemoteFit + RECOMMENDED_RANKING_WEIGHTS.recency + RECOMMENDED_RANKING_WEIGHTS.salaryListed) * 100
  );
  const span = Math.max(1, MATCH_SCORE_CEIL - anchor);
  const v = MATCH_SCORE_FLOOR + ((r - anchor) * (MATCH_SCORE_CEIL - MATCH_SCORE_FLOOR)) / span;
  return Math.round(Math.max(MATCH_SCORE_FLOOR, Math.min(MATCH_SCORE_CEIL, v)) * 100) / 100;
}

/**
 * Display score of a row that carries a RAW ranker score (rankJobsByRecommendation sets matchScore/_matchScore = raw).
 * The one remap for the service.ts card path (lives here, not in jobs/displayScore, so the client bundle does not pull the server-only resume loader), so a ranker-scored card and sharedDisplayScore for the same row agree.
 * Never pass a row that already carries a wire (remapped) score.
 */
export function displayScoreFromRankedRow(r: { matchScore?: unknown; _matchScore?: unknown }): number | null {
  const raw = r.matchScore ?? r._matchScore;
  return typeof raw === "number" && Number.isFinite(raw) ? displaySumScore(raw) : null;
}

/**
 * Owner, 13 Dec, twice: "jitna hua usme +15 kardena if that's not above 80" - a raw score under 80 gets fifteen points.
 *
 * This is the decayed form of that rule, the alternative to the step at 80. The boost is fifteen points at the bottom
 * and fades linearly to none at 80: +15 at raw 0, +7.5 at 40, +0.19 at 79, nothing at 80 and above. So the rule still
 * lifts the low scores, which is what he asked for, without the cliff - the step made raw 79 print above raw 80, and a
 * worse row outranking a better one contradicts the one ordering rule he has stated ("highest score uper ana chyiye").
 *
 * Applied ONCE, to the raw number, before anything sorts or prints. A decay is not idempotent the way the step was
 * (the step was capped at 80, so a second application was a no-op; this one would fade a second time), so the single
 * application is pinned at the call site in displayScore.ts rather than relied on here. A computed zero is left alone:
 * the never-zero rule prints it as 35, and a boost on a zero would put a row that matches nothing above a row that
 * matches a little.
 */
export function boostBelow80(raw: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return raw;
  if (raw <= 0) return raw;
  if (raw >= 80) return raw;
  return raw + 15 * (1 - raw / 80);
}

/**
 * The display map for the RESUME score, which is a different scale from the one remapMatchScore was built for.
 *
 * remapMatchScore anchors its band at raw 30 because the preference ranking gives every fresh, salaried, in-country
 * row 30 points before any fit is counted (locationRemoteFit .12 + recency .10 + salaryListed .08). The resume score
 * has no such floor: its four parts are skills 35, experience 30, seniority 20, industry 15, they sum to 100, and a
 * row can legitimately earn none of them. Running that scale through a band anchored at 30 threw away its bottom
 * third - every raw value from 1 to 30 printed exactly 50, so a card at 50 could be a near-miss or a third of the
 * way up and the reader could not tell - and lifted every other score by up to twenty points (raw 64.35 printed
 * 74.39). Measured on the map alone: 30 of the 100 raw points collapsed into one printed number.
 *
 * This map uses the whole scale instead: raw 0 prints the zero rule (35, owner 14 Dec: never 0), and the band runs
 * linearly from there to 99 at raw 100, so the bottom of the scale is reachable and one raw point is worth one
 * printed point. Order is preserved, which is what lets the card print the number the feed sorted by.
 */
export function remapResumeScore(raw: number): number {
  if (typeof raw !== "number" || Number.isNaN(raw)) return ZERO_MATCH_DISPLAY;
  const r = Math.max(0, Math.min(100, raw));
  if (r <= 0) return ZERO_MATCH_DISPLAY;
  const v = ZERO_MATCH_DISPLAY + (r * (MATCH_SCORE_CEIL - ZERO_MATCH_DISPLAY)) / 100;
  return Math.round(Math.max(ZERO_MATCH_DISPLAY, Math.min(MATCH_SCORE_CEIL, v)) * 100) / 100;
}

/** The one job -> fit-input mapping for cards and detail, so a fallback fit score is identical on both. */
export function toFitInput(job: {
  id: string;
  title: string;
  company?: string;
  location?: string;
  remote?: boolean;
  remoteScope?: string;
  category?: string;
  skills?: string[];
  description?: string;
  evidencedSkills?: string[];
  /** Explicit lean-list-row marker; evidencedSkills is honored only when this is true. */
  lean?: boolean;
  salary?: string;
  applyUrl?: string;
}): StandardJobScoringInput {
  return {
    id: job.id,
    title: job.title,
    company: job.company,
    location: job.location,
    remote: job.remote,
    remote_scope: job.remoteScope || (job.remote ? "worldwide" : undefined),
    category: job.category,
    skills: job.skills,
    description: job.description,
    evidencedSkills: job.evidencedSkills,
    lean: job.lean,
    salary_text: job.salary,
    apply_url: job.applyUrl,
  };
}

/**
 * Constructs a factual, 1-2 line summary built strictly from real diagnostics
 * (matched skills, years of experience) with zero invented claims or marketing fluff.
 */
export function getDiagnosticsSummary(diagnostics: FitDiagnosticsResult): string {
  const matched = diagnostics.matchedSkills || [];
  const years = diagnostics.breakdown?.yearsOfExperience ?? 0;

  if (matched.length > 0 && years > 0) {
    const skillList = matched.slice(0, 3).join(", ");
    const more = matched.length > 3 ? ` +${matched.length - 3} more` : "";
    return `Matches ${matched.length} of your skills (${skillList}${more}) and ${years}+ years of experience.`;
  }
  if (matched.length > 0) {
    const skillList = matched.slice(0, 3).join(", ");
    const more = matched.length > 3 ? ` +${matched.length - 3} more` : "";
    return `Matches ${matched.length} of your confirmed skills: ${skillList}${more}.`;
  }
  if (years > 0) {
    return `Aligns with your ${years}+ years of confirmed experience in this opening.`;
  }
  return "Evaluated against your confirmed resume facts and requirements.";
}

// =============================================================================
// RECOMMENDED-FEED RANKING SCORE
// Pure, deterministic 0-100 ranking score for ordering the "Recommended" tab.
// Ranking only: it never excludes a job, it only orders them. No LLM, no
// embeddings — every input below is a plain, inspectable number.
// =============================================================================

/** One constants object for every ranking weight; must sum to 1. */
export const RECOMMENDED_RANKING_WEIGHTS = {
  /** Title/skills + experience-level fit, from the existing computeFitDiagnostics score. */
  fitScore: 0.7,
  /** Preferred country match, or worldwide-remote eligibility. */
  locationRemoteFit: 0.12,
  /** How recently the job was posted/discovered. */
  recency: 0.1,
  /** Whether the listing states a salary at all (not its amount). */
  salaryListed: 0.08,
} as const;

const RECENCY_HALF_LIFE_HOURS = 72; // score halves roughly every 3 days
const RECENCY_FLOOR = 10;

export interface RecommendedRankingJobInput {
  /** Stable identifier, used only as the final, deterministic tie-break. */
  id?: string;
  title: string;
  company?: string;
  description?: string;
  skills?: string[];
  /** Lean list rows: server-derived evidenced skills (see StandardJobScoringInput.evidencedSkills); forwarded to the fit score. */
  evidencedSkills?: string[];
  /** Explicit lean-list-row marker; evidencedSkills is honored only when this is true. */
  lean?: boolean;
  category?: string;
  location?: string;
  /** ISO alpha-2 country code of the listing, if known. */
  country?: string | null;
  remote?: boolean;
  remoteScope?: string;
  remoteEligibility?: string;
  /** Display salary text; empty/undefined means "not listed". */
  salary?: string | null;
  /** Most recent known timestamp for the listing (posted/discovered), ISO string. */
  postedAt?: string | null;
  /** Shared recommendation score from the server (src/lib/jobs/recommendations.ts), when the feed provides one. */
  matchScore?: number | null;
  /** Which tier admitted the row (0 = the strict pool, >0 = admitted by a relaxation). Absent means strict. */
  tierProvenance?: { tier?: number | null; relaxations?: string[] } | null;
}

export interface RecommendedRankingPreferences {
  /** The candidate's preferred country code from onboarding, e.g. UserPreferences.countryCode. */
  preferredCountryCode?: string | null;
  /** The candidate's remote preference from onboarding, e.g. UserPreferences.remotePreference. */
  remotePreference?: "remote" | "hybrid" | "onsite" | "any" | string | null;
}

function clamp0to100(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function isWorldwideRemoteEligible(job: RecommendedRankingJobInput): boolean {
  const scope = (job.remoteScope || "").toLowerCase();
  const eligibility = (job.remoteEligibility || "").toLowerCase();
  if (scope === "worldwide" || eligibility === "worldwide" || eligibility === "unrestricted") return true;
  return Boolean(job.remote) && !scope && !eligibility;
}

/** 100 when the listing is worldwide-remote-eligible or matches the preferred country; a
 * smaller non-zero score otherwise (ranking only — never used to exclude a job). */
function computeLocationRemoteFit(
  job: RecommendedRankingJobInput,
  preferences?: RecommendedRankingPreferences | null
): number {
  if (isWorldwideRemoteEligible(job)) return 100;

  const preferredCountry = (preferences?.preferredCountryCode || "").toUpperCase();
  const jobCountry = (job.country || "").toUpperCase();
  if (preferredCountry && jobCountry && preferredCountry === jobCountry) return 100;

  const wantsRemote = preferences?.remotePreference === "remote" || preferences?.remotePreference === "any";
  if (wantsRemote && job.remote) return 70;

  if (!preferredCountry) return 50; // no stated preference: neutral, don't penalize
  return 30;
}

/** Exponential decay from 100 (just posted) down to a floor; unknown date is neutral (50).
 * `now` is a caller-supplied snapshot (ms epoch) so a whole sort pass compares every job
 * against the same instant instead of re-reading the clock inside the comparator. */
function computeRecencyScore(postedAt: string | null | undefined, now: number): number {
  if (!postedAt) return 50;
  const posted = new Date(postedAt).getTime();
  if (!Number.isFinite(posted)) return 50;
  const hoursAgo = Math.max(0, (now - posted) / (1000 * 60 * 60));
  const decayed = 100 * Math.pow(0.5, hoursAgo / RECENCY_HALF_LIFE_HOURS);
  return Math.max(RECENCY_FLOOR, decayed);
}

/**
 * Pure, deterministic 0-100 ranking score for the Recommended feed's sort step.
 * Reuses computeFitDiagnostics (title/skills + experience fit) when a confirmed
 * resume exists; falls back to a neutral midpoint otherwise so ranking still
 * works — driven by recency/salary/location — without fabricating a fit score.
 * `now` defaults to the current time; pass one snapshot for an entire sort pass
 * so every comparison is evaluated against the same instant.
 */
export function computeRecommendedRankingScore(
  job: RecommendedRankingJobInput,
  candidate: CandidateProfile | null,
  preferences?: RecommendedRankingPreferences | null,
  now: number = Date.now()
): number {
  const f = computeRankingFactors(job, candidate, preferences, now);
  const weighted =
    clamp0to100(f.fitScore.value) * RECOMMENDED_RANKING_WEIGHTS.fitScore +
    f.locationRemoteFit.value * RECOMMENDED_RANKING_WEIGHTS.locationRemoteFit +
    f.recency.value * RECOMMENDED_RANKING_WEIGHTS.recency +
    f.salaryListed.value * RECOMMENDED_RANKING_WEIGHTS.salaryListed;

  return Math.round(clamp0to100(weighted));
}

/**
 * How one ranking factor got its value. Only "used-real-data" counts as coverage.
 * - used-real-data: the value rests on observed, usable inputs (a mismatch between two valid countries included).
 * - used-neutral-fallback: the neutral 50, because the input is absent (no resume, no date, no stated preference).
 * - used-unusable-input: the value came from a branch whose inputs are missing or invalid (e.g. the location 30
 *   for a job with no or unrecognised country). It still counts in the score; it is not observed job data.
 * - binary-absent: salary's real 0.
 */
export type RankingFactorStatus = "used-real-data" | "used-neutral-fallback" | "used-unusable-input" | "binary-absent";

const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
/** A two-letter code the platform's region list recognises (Intl echoes unknown codes back). */
function isKnownCountryCode(code: string): boolean {
  if (!/^[A-Z]{2}$/.test(code)) return false;
  const name = REGION_NAMES.of(code);
  return Boolean(name) && name !== code && name !== "Unknown Region";
}

/** Report-only: follows computeLocationRemoteFit's branches and says whether the inputs behind the value are usable. */
function locationEvidenceStatus(
  job: RecommendedRankingJobInput,
  preferences: RecommendedRankingPreferences | null | undefined
): RankingFactorStatus {
  if (isWorldwideRemoteEligible(job)) return "used-real-data";
  const preferredCountry = (preferences?.preferredCountryCode || "").toUpperCase();
  const jobCountry = (job.country || "").toUpperCase();
  if (preferredCountry && jobCountry && preferredCountry === jobCountry) {
    return isKnownCountryCode(jobCountry) ? "used-real-data" : "used-unusable-input";
  }
  const wantsRemote = preferences?.remotePreference === "remote" || preferences?.remotePreference === "any";
  if (wantsRemote && job.remote) return "used-real-data";
  if (!preferredCountry) return "used-neutral-fallback";
  // The 30 branch: a real signal only when both sides are valid, known countries.
  // Both sides are validated the same way, as-is: computeLocationRemoteFit never trims, so a padded code
  // (" US") is not a code to the score either. Reporting only; the 30 above is unchanged.
  return isKnownCountryCode(preferredCountry) && isKnownCountryCode(jobCountry) ? "used-real-data" : "used-unusable-input";
}

export interface RankingFactorReport {
  value: number;
  status: RankingFactorStatus;
}

type RankingFactorName = keyof typeof RECOMMENDED_RANKING_WEIGHTS;

/** Single source of every factor value, shared by the score and the coverage report so they cannot drift. */
function computeRankingFactors(
  job: RecommendedRankingJobInput,
  candidate: CandidateProfile | null,
  preferences: RecommendedRankingPreferences | null | undefined,
  now: number
): Record<RankingFactorName, RankingFactorReport> {
  let fitScore: RankingFactorReport = { value: 50, status: "used-neutral-fallback" };
  if (candidate && candidate.confirmedAt) {
    try {
      const diagnostics = computeFitDiagnostics(candidate, {
        title: job.title,
        company: job.company,
        location: job.location,
        remote_scope: job.remoteScope || (job.remote ? "worldwide" : undefined),
        category: job.category,
        skills: job.skills,
        description: job.description,
        evidencedSkills: job.evidencedSkills,
        lean: job.lean,
        salary_text: job.salary || undefined,
      });
      if (typeof diagnostics?.score === "number" && !Number.isNaN(diagnostics.score)) {
        fitScore = { value: diagnostics.score, status: "used-real-data" };
      }
    } catch {
      // Keep the neutral fallback; ranking must never throw.
    }
  }

  const location = computeLocationRemoteFit(job, preferences);
  const postedMs = job.postedAt ? new Date(job.postedAt).getTime() : NaN;
  const salaryPresent = Boolean(job.salary && job.salary.trim());

  return {
    fitScore,
    // Status comes from the evidence behind the value, never from the value itself (a 30 can be a missing-input default).
    locationRemoteFit: { value: location, status: locationEvidenceStatus(job, preferences) },
    recency: {
      value: computeRecencyScore(job.postedAt, now),
      status: Number.isFinite(postedMs) ? "used-real-data" : "used-neutral-fallback",
    },
    // Binary feature: absence is a real 0, never a neutral fallback.
    salaryListed: salaryPresent ? { value: 100, status: "used-real-data" } : { value: 0, status: "binary-absent" },
  };
}

/**
 * Bands for inputConfidence, as minimum coverageRatio. They describe DATA COMPLETENESS only,
 * not a calibrated probability of a good recommendation. Thresholds sit on reachable weight sums:
 * medium = at least the resume-fit weight (0.45); high = fit + location + salary (0.8).
 */
/**
 * Bands on the COUNT of inputs that carry real evidence, not on their weights.
 *
 * Owner, 15 Dec: coverage answers "how much evidence did we have", while the weights answer "how much does each
 * input matter to the match". Deriving confidence from the weights made the two the same number, and once fit
 * became 0.70 of the weight a row with only its fit present would have read high confidence on a quarter of the
 * evidence - backwards. Four inputs exist (fit, location, recency, salary), so the ratio is quarters: 4/4 and 3/4
 * are high (one missing salary does not, on its own, make a row less trustworthy), 2/4 is medium, 1/4 or none is low.
 */
export const RANKING_INPUT_CONFIDENCE_BANDS = {
  high: 0.75,
  medium: 0.5,
  low: 0,
} as const;

export type RankingInputConfidence = keyof typeof RANKING_INPUT_CONFIDENCE_BANDS;

export interface RankingInputCoverageReport {
  factors: Record<RankingFactorName, RankingFactorReport>;
  /** Share of the four inputs that used real data (salary counted by its 0/100 state), 0-1, 4 dp. */
  coverageRatio: number;
  inputConfidence: RankingInputConfidence;
}

/**
 * Opt-in INPUT COVERAGE report for computeRecommendedRankingScore (same inputs, same factor values).
 * It measures only how much of the formula had real data. It says nothing about recommendation
 * accuracy; accuracy is only measurable through the judged evaluation harness (docs/ranking-eval.md).
 * Not wired into any payload, feed, cache or UI.
 */
export function computeRankingInputCoverage(
  job: RecommendedRankingJobInput,
  candidate: CandidateProfile | null,
  preferences?: RecommendedRankingPreferences | null,
  now: number = Date.now()
): RankingInputCoverageReport {
  const factors = computeRankingFactors(job, candidate, preferences, now);
  // Counted, not weighted (owner, 15 Dec): every input that carries real evidence counts once, whatever its weight.
  const names = Object.keys(RECOMMENDED_RANKING_WEIGHTS) as RankingFactorName[];
  const present = names.filter((name) => factors[name].status === "used-real-data").length;
  const coverageRatio = Math.round((present / names.length) * 10000) / 10000;
  const inputConfidence: RankingInputConfidence =
    coverageRatio >= RANKING_INPUT_CONFIDENCE_BANDS.high
      ? "high"
      : coverageRatio >= RANKING_INPUT_CONFIDENCE_BANDS.medium
        ? "medium"
        : "low";
  return { factors, coverageRatio, inputConfidence };
}

/** The explicit sort controls ranking, including on the For You tab. */
export function shouldApplyRecommendedRanking(activeTab: string, sortBy: string): boolean {
  void activeTab;
  return sortBy === "match";
}

/**
 * Deterministic comparator for the Recommended feed: higher ranking score first;
 * ties break by newest postedAt, then by id, so ordering never depends on
 * array/sort stability quirks. Pass one `now` snapshot for the whole sort pass
 * (take it once before calling Array#sort, not inside this comparator) so every
 * comparison is evaluated against the same instant.
 */
/**
 * The tier a row was admitted in: 0 is the strict pool, above 0 means a relaxation let it in. A row with no
 * provenance is a strict row, because every path that widens a row marks it.
 */
export function recommendedRowTier(job: RecommendedRankingJobInput): number {
  const tier = job.tierProvenance?.tier;
  return typeof tier === "number" && Number.isFinite(tier) ? tier : 0;
}

export function compareByRecommendedRanking(
  a: RecommendedRankingJobInput,
  b: RecommendedRankingJobInput,
  candidate: CandidateProfile | null,
  preferences?: RecommendedRankingPreferences | null,
  now: number = Date.now()
): number {
  // Tier before score (owner, 13 Dec): a row admitted by relaxing a filter is a broader match, and no score can
  // make it an exact one. The server already sends the page tier-then-score (recommended/route.ts); the browser
  // re-sorts the merged list to order it by the score it prints, and that pass used to lift a relaxed row above
  // an exact one whenever the relaxed row printed a bigger number (audit: an engineering row at 82 above five
  // design rows at 50). Comparing the tier first keeps the server's boundary and the browser's order the same.
  const tierA = recommendedRowTier(a);
  const tierB = recommendedRowTier(b);
  if (tierA !== tierB) return tierA - tierB;

  // The feed already ranked these with the shared recommendation score: keep that order (one scoring path).
  // The weighted local score below only orders lists that carry no shared score.
  //
  // The two scales are not comparable: the shared score is the server's remapped display score and the local
  // one is the browser-side estimate. Comparing one against the other made the comparator non-transitive, which
  // is how a higher score ends up below a lower one (owner report 12 Dec: "highest score uper ana chyiye").
  // A row the server did not score therefore never outranks one it did; unscored rows keep their own order below.
  const sharedA = typeof a.matchScore === "number" && Number.isFinite(a.matchScore) ? a.matchScore : null;
  const sharedB = typeof b.matchScore === "number" && Number.isFinite(b.matchScore) ? b.matchScore : null;
  if (sharedA !== null && sharedB === null) return -1;
  if (sharedA === null && sharedB !== null) return 1;
  const scoreA = sharedA !== null ? sharedA : computeRecommendedRankingScore(a, candidate, preferences, now);
  const scoreB = sharedB !== null ? sharedB : computeRecommendedRankingScore(b, candidate, preferences, now);
  if (scoreB !== scoreA) return scoreB - scoreA;

  const dateA = a.postedAt ? new Date(a.postedAt).getTime() : 0;
  const dateB = b.postedAt ? new Date(b.postedAt).getTime() : 0;
  if (dateB !== dateA) return dateB - dateA;

  const idA = a.id || "";
  const idB = b.id || "";
  return idA < idB ? -1 : idA > idB ? 1 : 0;
}

