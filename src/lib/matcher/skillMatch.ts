/**
 * Canonical skill matching, shared by the recommendation scorer and the Fit diagnostics.
 *
 * Extracted from src/lib/matcher/scoring.ts so the shared recommendation score (src/lib/jobs/recommendations.ts)
 * can reuse exactly this comparison instead of writing a second skill matcher: two matchers that disagree is how
 * the card score and the Fit panel drifted apart. scoring.ts re-exports every name here, so existing imports
 * (atsScorer, ai/security, tests) keep working.
 *
 * Distinct technologies are strictly segregated: React is not React Native, Java is not JavaScript,
 * SQL is not PostgreSQL.
 */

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
  const clean = skill.trim().toLowerCase();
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
