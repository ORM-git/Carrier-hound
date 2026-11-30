/**
 * Offline extraction of job-post education and language requirements (checklist #28, first slice). Pure and
 * unwired: nothing in matching, scoring, ranking, ingestion, the API or the UI reads it yet.
 *
 * Contract:
 * - Reads only the explicit headed bullet lists lifted by `extendedDescriptionSections`: Education, Languages,
 *   Requirements/Qualifications and Preferred. Title, company, country, seniority, responsibilities, benefits and
 *   prose are never read, so nothing is inferred from them.
 * - Education/Languages bullets are always candidates. A Requirements/Preferred bullet is an education candidate
 *   only if it names a degree level or says "degree"/"diploma", and a language candidate only if it names a
 *   language together with a proficiency or a speaking/writing/language word.
 * - `bucket`: Requirements section defaults to required, Preferred to preferred, Education/Languages to
 *   unspecified; an explicit cue in the bullet ("required", "must", "preferred", "a plus"...) sets it. Both cues in
 *   one bullet, or a required cue in a Preferred list, go to `ambiguous`, not to a bucket.
 * - Several degree levels in one bullet joined by "or" / "/" are alternatives (`levels`, any one of them); joined
 *   any other way they go to `ambiguous`. "or equivalent" is kept as `orEquivalent`.
 * - A proficiency is attached only when the bullet names exactly one language and one proficiency.
 * - Language names joined by ","/"/"/"and"/"or"/a space form a chain, read from what follows its last member. It
 *   counts as languages only at the end of a clause, or before "speaker", "skills", a CEFR level, "and"/"or" or a
 *   cue. Before any other word the whole chain is a subject modifier ("German tax law", "English and German GAAP"):
 *   no member is a language, and they are kept in `ambiguous` as `language_as_modifier` (with `mentions`). A
 *   hyphenated compound after a chain ("English and German-speaking") counts the same; a lone one is ignored.
 * - Negations ("no degree required") and candidate bullets with nothing recognisable go to `ambiguous` with
 *   their source text. Requirements that disagree are all kept and listed in `conflicts`, never merged.
 * - Empty lists with status "not_stated" mean the post does not say. They never mean "no requirement".
 *   shortcut: keyword rules, no sentence parsing or NLP; upgrade to a clause parser if real postings need it.
 */
import { extendedDescriptionSections } from "./descriptionSections";

export const extractorVersion = "education-language-requirements-v1";

export type EducationLevel = "high_school" | "associate" | "bachelor" | "master" | "doctorate";
export type Bucket = "required" | "preferred" | "unspecified";
export type Provenance = "education_section" | "languages_section" | "requirements_section" | "preferred_section";
export type Status = "stated" | "not_stated";

export interface Evidence {
  /** The whole bullet, exactly as lifted by the section parser. */
  sourceText: string;
  provenance: Provenance;
}

export interface EducationRequirement {
  /** Explicitly named levels; more than one means any of them. Empty when only "degree" is said. */
  levels: EducationLevel[];
  /** Field of study as written after "in", or null when not stated. */
  field: string | null;
  orEquivalent: boolean;
  bucket: Bucket;
  evidence: Evidence;
}

export interface LanguageRequirement {
  language: string;
  /** Proficiency as written, or null when not stated or not attributable to this language. */
  proficiency: string | null;
  bucket: Bucket;
  evidence: Evidence;
}

export interface AmbiguousItem extends Evidence {
  domain: "education" | "language";
  reason: "mixed_cues" | "negated" | "levels_not_alternatives" | "proficiency_unclear" | "language_as_modifier" | "unrecognized";
  /** For language_as_modifier: the language names that were not counted. */
  mentions?: string[];
}

export interface EducationLanguageRequirements {
  extractorVersion: string;
  educationStatus: Status;
  languageStatus: Status;
  education: EducationRequirement[];
  languages: LanguageRequirement[];
  ambiguous: AmbiguousItem[];
  /** Groups of stated requirements that disagree; every member is still in its list above. */
  conflicts: { domain: "education" | "language"; evidence: Evidence[] }[];
}

// Words are case-insensitive; abbreviations are case-sensitive and must not be followed by a capitalised word, so
// "MS Office" is not a degree. "Scrum Master" is not one either: the word needs "'s", "of" or "degree".
const LEVELS: [EducationLevel, RegExp[]][] = [
  ["high_school", [/\bhigh[- ]school\b|\bsecondary school\b/i, /\bGED\b/]],
  ["associate", [/\bassociate(?:['’]s)? degree\b/i]],
  ["bachelor", [/\bbachelor(?:['’]?s\b| of\b| degree\b)|\bundergraduate degree\b/i, /\b(?:BSc|BS|BA|B\.S\.|B\.A\.|BEng|B\.Tech|BTech)(?![A-Za-z]|\s+[A-Z])/]],
  ["master", [/\bmaster(?:['’]?s\b| of\b| degree\b)/i, /\b(?:MSc|MS|MA|MBA|M\.S\.|M\.A\.|MEng|M\.Tech|MTech)(?![A-Za-z]|\s+[A-Z])/]],
  ["doctorate", [/\bdoctorate\b|\bdoctoral\b|\bPh\.?D\b/i]],
];
const DEGREE_WORD = /\bdegree\b|\bdiploma\b/i;
const FIELD = /\b(?:degree|diploma|bachelor(?:['’]?s)?|master(?:['’]?s)?|doctorate|Ph\.?D|BSc|BS|BA|MSc|MS|MA|MBA|BEng|MEng|B\.?Tech|M\.?Tech)\b(?: of [A-Z]\w*(?: [A-Z]\w*)?)?(?: degree)?\s+in\s+([^,.;()]+?)(?=\s+(?:or equivalent|preferred|required|is|are|from|with)\b|[,.;()]|$)/i;
const EQUIVALENT = /\bor (?:an? )?equivalent\b/i;

const LANGUAGE_NAMES = ["English", "Spanish", "French", "German", "Portuguese", "Italian", "Dutch", "Mandarin", "Chinese", "Cantonese", "Japanese", "Korean", "Hindi", "Arabic", "Russian", "Polish", "Turkish", "Swedish", "Norwegian", "Danish", "Finnish", "Hebrew", "Greek", "Vietnamese", "Thai", "Indonesian", "Malay", "Tagalog", "Bengali", "Urdu", "Tamil", "Telugu", "Marathi", "Gujarati", "Punjabi", "Kannada", "Malayalam", "Czech", "Hungarian", "Romanian", "Ukrainian", "Farsi", "Persian", "Swahili"];
const LANGUAGE = new RegExp(`\\b(${LANGUAGE_NAMES.join("|")})\\b(?!-)`, "g"); // case-sensitive; "Spanish-speaking" is not a language requirement
// Names joined by ",", "/", "and", "or" or a space ("English German or French") form one chain.
const LANGUAGE_CHAIN = new RegExp(`\\b(?:${LANGUAGE_NAMES.join("|")})(?:(?:\\s*[,/]\\s*|\\s+)(?:(?:and|or)\\s+)?(?:${LANGUAGE_NAMES.join("|")}))*\\b`, "g");
// What may follow a chain used as languages; any other word makes the whole chain a modifier ("English and German GAAP").
const USED_AS_LANGUAGE = /^(?:\s*(?:[,.;:()/!]|$)|\s+(?:and|or|is|are|required|preferred|mandatory|essential|desired|a plus|nice|speaker|speakers|language|languages|skills|proficiency|fluency|communication|level|[ABC][12])\b)/;
const PROFICIENCY = /\b(?:native(?:[- ]level)?|bilingual|fluent|fluency|proficient|proficiency|conversational|basic|intermediate|advanced|business[- ]level|professional working|working knowledge|[ABC][12])\b/gi;
const LANGUAGE_CONTEXT = /\b(?:speak|speaker|speakers|speaking|spoken|written|writing|verbal|language|languages|communication)\b/i;

const PREFERRED_CUE = /\b(?:preferred|nice[- ]to[- ]have|a plus|bonus|ideally|desirable|desired|advantage|advantageous)\b/i;
const REQUIRED_CUE = /\b(?:required|requirement|mandatory|must|essential|minimum)\b/i;
const NEGATED = /\bno (?:\w+ ){0,2}(?:degree|diploma|qualification)s?\b|\bnot (?:required|necessary|needed|mandatory)\b|\b(?:isn|aren)['’]t (?:required|needed|necessary)\b/i;

const all = (re: RegExp, text: string) => Array.from(text.matchAll(new RegExp(re.source, re.flags)));

/** Levels named in the text, in the order they appear. */
function levelsIn(text: string): EducationLevel[] {
  return LEVELS.map(([level, res]) => ({ level, at: Math.min(...res.map((re) => text.search(re)).filter((i) => i >= 0)) }))
    .filter(({ at }) => at !== Infinity)
    .sort((a, b) => a.at - b.at)
    .map(({ level }) => level);
}

/** Section default, overridden by an explicit cue; null when the wording is contradictory. */
function bucketOf(text: string, provenance: Provenance): Bucket | null {
  const required = REQUIRED_CUE.test(text), preferred = PREFERRED_CUE.test(text);
  if (required && preferred) return null;
  if (provenance === "preferred_section") return required ? null : "preferred";
  if (preferred) return "preferred";
  if (required || provenance === "requirements_section") return "required";
  return "unspecified";
}

export function extractEducationLanguageRequirements(description?: string | null): EducationLanguageRequirements {
  const sections = extendedDescriptionSections(description);
  const result: EducationLanguageRequirements = { extractorVersion, educationStatus: "not_stated", languageStatus: "not_stated", education: [], languages: [], ambiguous: [], conflicts: [] };
  const sources: [string[], Provenance][] = [
    [sections.education, "education_section"],
    [sections.languages, "languages_section"],
    [sections.requirements, "requirements_section"],
    [sections.preferred, "preferred_section"],
  ];
  for (const [bullets, provenance] of sources) {
    for (const sourceText of bullets) {
      const evidence = { sourceText, provenance };
      const ambiguous = (domain: AmbiguousItem["domain"], reason: AmbiguousItem["reason"]) => result.ambiguous.push({ domain, reason, ...evidence });

      const levels = levelsIn(sourceText);
      if (provenance === "education_section" || levels.length || (provenance !== "languages_section" && DEGREE_WORD.test(sourceText))) {
        const bucket = bucketOf(sourceText, provenance);
        if (NEGATED.test(sourceText)) ambiguous("education", "negated");
        else if (!levels.length && !DEGREE_WORD.test(sourceText)) ambiguous("education", "unrecognized");
        else if (!bucket) ambiguous("education", "mixed_cues");
        else if (levels.length > 1 && !/\bor\b|\//i.test(sourceText)) ambiguous("education", "levels_not_alternatives");
        else result.education.push({ levels, field: sourceText.match(FIELD)?.[1].trim() ?? null, orEquivalent: EQUIVALENT.test(sourceText), bucket, evidence });
      }

      // Every member of a chain takes the reading of what follows its last member.
      const used = new Set<string>(), modifiers = new Set<string>();
      for (const chain of all(LANGUAGE_CHAIN, sourceText)) {
        const members = all(LANGUAGE, chain[0]).map((m) => m[1]);
        const rest = sourceText.slice(chain.index! + chain[0].length);
        // A lone "Spanish-speaking" stays ignored; "English and German-speaking" distributes the compound to every member.
        if (rest.startsWith("-") && members.length === 1) continue;
        const target = USED_AS_LANGUAGE.test(rest) ? used : modifiers;
        for (const member of members) target.add(member);
      }
      const mentioned = used.size + modifiers.size > 0;
      const languages = Array.from(used);
      const proficiencies = all(PROFICIENCY, sourceText).map((m) => m[0]);
      if (provenance === "languages_section" || (mentioned && provenance !== "education_section" && (proficiencies.length || LANGUAGE_CONTEXT.test(sourceText)))) {
        const bucket = bucketOf(sourceText, provenance);
        if (modifiers.size && !NEGATED.test(sourceText)) result.ambiguous.push({ domain: "language", reason: "language_as_modifier", mentions: Array.from(modifiers), ...evidence });
        if (!mentioned) ambiguous("language", "unrecognized");
        else if (NEGATED.test(sourceText)) ambiguous("language", "negated");
        else if (!languages.length) continue;
        else if (!bucket) ambiguous("language", "mixed_cues");
        else {
          const clear = languages.length === 1 && proficiencies.length === 1;
          if (proficiencies.length && !clear) ambiguous("language", "proficiency_unclear");
          for (const language of languages) result.languages.push({ language, proficiency: clear ? proficiencies[0] : null, bucket, evidence });
        }
      }
    }
  }

  // Disagreement is reported, never resolved: required degrees naming different levels, or one language stated
  // with a different bucket or proficiency.
  const requiredDegrees = result.education.filter((e) => e.bucket === "required" && e.levels.length);
  if (new Set(requiredDegrees.map((e) => e.levels.join("|"))).size > 1) result.conflicts.push({ domain: "education", evidence: requiredDegrees.map((e) => e.evidence) });
  for (const language of Array.from(new Set(result.languages.map((l) => l.language)))) {
    const stated = result.languages.filter((l) => l.language === language);
    if (new Set(stated.map((l) => `${l.bucket}|${l.proficiency?.toLowerCase() ?? ""}`)).size > 1) result.conflicts.push({ domain: "language", evidence: stated.map((l) => l.evidence) });
  }

  const stated = (domain: AmbiguousItem["domain"], items: unknown[]): Status => (items.length || result.ambiguous.some((a) => a.domain === domain) ? "stated" : "not_stated");
  result.educationStatus = stated("education", result.education);
  result.languageStatus = stated("language", result.languages);
  return result;
}
