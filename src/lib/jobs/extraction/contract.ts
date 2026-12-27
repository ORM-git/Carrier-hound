/**
 * The extraction contract: the one shape a model is allowed to return, and the rules that decide whether what it
 * returned may be written to the database.
 *
 * Versioned on purpose. The model is a swappable slot - the 3B candidate is still being chosen - but the stored shape
 * must not move under the readers when the model changes. A model that returns a different shape fails validation and
 * writes nothing; a new shape means a new version and a migration, never a silent drift.
 *
 * Two rules run through everything here:
 * - Nothing is written without evidence. Every section item and keyword carries a quote, and the quote must appear in
 *   the posting text. An item whose quote is not found is rejected, not flagged.
 * - Stated is not inferred. Each fact carries a confidence: `stated` means the posting says it and the quote proves it,
 *   `inferred` means we concluded it (a seniority band, a work model) and `basis` says from what, `unknown` means the
 *   posting is silent and the value is null. Only fields that a reader would expect us to reason about may be inferred.
 *
 * Measured against JobRight, 22 Dec 2026: description 1,726-3,253 chars, summary 217-315 (mean 277), 6-11 keyword
 * chips of 1-4 Title Case words, and a seniority band they infer from text that never states one.
 */
import { trimToCeiling } from "./summary";

export const EXTRACTION_CONTRACT_VERSION = "job-extraction-v1";

/**
 * A floor exists to reject a stub, not to enforce a length.
 *
 * It was 217, taken from the JobRight sample's own summary range, and it was defensible while the prompt asked for
 * 217-315 characters. The prompt no longer does: every model tested ignored the count (in range on 2-25% of rows,
 * medians 153 to 524), so the instruction was removed and the ceiling moved into code. A floor at 217 against that
 * behaviour rejects honest summaries, and a rejected row costs an attempt and leaves a job unextracted, which is
 * worse than a short summary on a row that is otherwise fine.
 *
 * 80 keeps a real sentence and still rejects empty or placeholder output, which is what the guard is for. Owner's
 * decision, 22 Dec 2026.
 */
export const SUMMARY_MIN_CHARS = 80;
export const SUMMARY_MAX_CHARS = 315;
export const KEYWORDS_MIN = 6;
export const KEYWORDS_MAX = 11;
export const KEYWORD_MAX_WORDS = 4;
export const ITEM_MAX_CHARS = 400;
export const EVIDENCE_MIN_QUOTE_CHARS = 3;

export const SECTION_KEYS = ["responsibilities", "required", "preferred", "benefits"] as const;
export type SectionKey = (typeof SECTION_KEYS)[number];

export type Confidence = "stated" | "inferred" | "unknown";

export interface Evidence {
  /** 1-based line number in the posting text this quote came from. Checked against the text, not trusted. */
  line: number;
  quote: string;
}

export interface SectionItem {
  text: string;
  evidence: Evidence[];
}

export interface Keyword {
  term: string;
  evidence: Evidence[];
}

export type EmploymentType = "full_time" | "part_time" | "contract" | "temporary" | "internship" | "volunteer" | "other";
export type WorkModel = "onsite" | "hybrid" | "remote";
export type SeniorityBand =
  | "intern" | "entry" | "associate" | "mid" | "senior" | "lead" | "manager" | "director" | "executive";
export type SalaryPeriod = "year" | "month" | "day" | "hour";

export interface SalaryRange {
  min: number | null;
  max: number | null;
  currency: string;
  period: SalaryPeriod;
}

export interface YearsRange {
  min: number | null;
  max: number | null;
}

export interface FactField<T> {
  value: T | null;
  confidence: Confidence;
  /** Required when confidence is `stated`; the quote must appear in the posting. */
  evidence?: Evidence[];
  /** Required when confidence is `inferred`; one short phrase, e.g. "title says Senior". */
  basis?: string;
}

export interface FactGrid {
  location: FactField<string>;
  employment_type: FactField<EmploymentType>;
  work_model: FactField<WorkModel>;
  seniority_band: FactField<SeniorityBand>;
  salary: FactField<SalaryRange>;
  years_experience: FactField<YearsRange>;
  travel_percent: FactField<number>;
}

export interface Extraction {
  contract_version: string;
  sections: Record<SectionKey, SectionItem[]>;
  keywords: Keyword[];
  summary: string;
  facts: FactGrid;
}

/** The only fields a model may reason about rather than quote. Everything else is stated or unknown. */
export const INFERABLE_FIELDS: ReadonlySet<keyof FactGrid> = new Set(["seniority_band", "work_model", "employment_type"]);

export const EMPLOYMENT_TYPES: readonly EmploymentType[] = ["full_time", "part_time", "contract", "temporary", "internship", "volunteer", "other"];
export const WORK_MODELS: readonly WorkModel[] = ["onsite", "hybrid", "remote"];
export const SENIORITY_BANDS: readonly SeniorityBand[] = ["intern", "entry", "associate", "mid", "senior", "lead", "manager", "director", "executive"];
export const SALARY_PERIODS: readonly SalaryPeriod[] = ["year", "month", "day", "hour"];

export interface Issue {
  /** Dotted path into the payload, e.g. `sections.required[2].evidence[0].quote`. */
  path: string;
  code:
    | "missing"
    | "wrong_type"
    | "unknown_key"
    | "not_in_source"
    | "confidence_requires_evidence"
    | "confidence_requires_basis"
    | "inferred_not_allowed"
    | "unknown_requires_null"
    | "out_of_range"
    | "bad_shape"
    | "duplicate";
  detail: string;
}

export type ValidationResult = { ok: true; value: Extraction } | { ok: false; issues: Issue[] };

/** Collapse whitespace so a quote that spans a wrapped line still matches the source. */
export function normalizeForMatch(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** 1-based line numbers, for checking that a quote really came from the line it claims. */
export function sourceLines(text: string): string[] {
  return text.split(/\r?\n/).map((line) => line.trim());
}

function quoteInSource(quote: string, normalizedSource: string, lines: string[], line: number): boolean {
  const q = normalizeForMatch(quote);
  if (q.length < EVIDENCE_MIN_QUOTE_CHARS) return false;
  if (normalizedSource.includes(q)) return true;
  // A quote may name a line and appear there even when the body repeats it; line wins when it holds the quote.
  if (line >= 1 && line <= lines.length && normalizeForMatch(lines[line - 1]).includes(q)) return true;
  return false;
}

const TITLE_CASE_WORD = /^(?:[A-Z0-9][\w+#./&-]*|[A-Z]{2,}|\d+[A-Za-z]*)$/;
const PLURAL_ALLOWED = /(?:ss|ics|us|is|sis|ous|ness|ware|data|series|es)$/i;

export function isTitleCaseKeyword(term: string): boolean {
  const words = term.trim().split(/\s+/);
  if (!words.length || words.length > KEYWORD_MAX_WORDS) return false;
  return words.every((w) => TITLE_CASE_WORD.test(w));
}

/**
 * Singular by shape, not by dictionary. A prompt-side hint, deliberately NOT a validation rule: shape cannot tell
 * "Kubernetes" or "Postgres" from "Clusters", and rejecting a term we cannot read is worse than keeping a plural -
 * the term still names a real thing, and dropping it loses a keyword the score would use.
 */
export function looksSingular(term: string): boolean {
  const last = term.trim().split(/\s+/).pop() ?? "";
  if (!/s$/i.test(last)) return true;
  return PLURAL_ALLOWED.test(last);
}

/**
 * Attach evidence to a claim that arrived without any, by finding the claim's own name in the posting text.
 *
 * Measured on the 500-row pilot: 340 of 1,530 skill claims arrived with no quote at all, and 337 of those names are
 * present in the posting. Rejecting them threw away grounded skills for a formatting failure, so the name is located
 * instead - deterministically, in the text the model actually read, first occurrence only, and the line it was found on
 * is the evidence, never a reconstructed sentence.
 *
 * The limitation, written down so nobody later reads this as a guarantee: a name found in the body is not proof it is
 * a skill. "Excel" in "we do not use Excel" would pass. That is acceptable for skills and it is still strictly better
 * than trusting a model's own quote, but it is a lower grade of evidence than a quote the model supplied.
 */
export function locateMissingEvidence<T extends { sections: Record<string, { text: string; evidence: Evidence[] }[]>; keywords: { term: string; evidence: Evidence[] }[] }>(
  payload: T,
  sourceText: string,
): { payload: T; located: number; notFound: string[] } {
  const lines = sourceLines(sourceText);
  const normalizedLines = lines.map((line) => normalizeForMatch(line));
  let located = 0;
  const notFound: string[] = [];

  const findLine = (name: string): Evidence | null => {
    const needle = normalizeForMatch(name);
    if (needle.length < 2) return null;
    for (let i = 0; i < normalizedLines.length; i++) {
      if (normalizedLines[i].includes(needle)) return { line: i + 1, quote: lines[i] };
    }
    return null;
  };

  for (const key of Object.keys(payload.sections)) {
    for (const item of payload.sections[key]) {
      if (item.evidence?.length) continue;
      const found = findLine(item.text);
      if (found) { item.evidence = [found]; located++; } else { notFound.push(item.text); }
    }
  }
  for (const keyword of payload.keywords) {
    if (keyword.evidence?.length) continue;
    const found = findLine(keyword.term);
    if (found) { keyword.evidence = [found]; located++; } else { notFound.push(keyword.term); }
  }
  return { payload, located, notFound };
}

/**
 * Validate a model response against the contract. Anything that fails is not written: the caller counts the issues and
 * leaves the row null, which is worth more than a guess that looks like data.
 */
/**
 * A body cut at the 4,000 cap ends mid-word, and a model that copies the last requirement line faithfully copies the
 * cut with it: the live row on 22 Dec stored "Successfully applied some Agile/XP/Scrum practices and are enthusias...".
 * Dropping the item throws away a real requirement to tidy one word; keeping it puts a broken word in front of a reader.
 *
 * So: trim the partial word and the dangling joining words, keep the requirement.
 *
 * Three rules, which are the owner's:
 * 1. Only when the row is truncated - with one exception, added 24 Dec 2026: an item over ITEM_MAX_CHARS is fitted
 *    whatever the row, because such an item fails `validateExtraction` as `out_of_range`, and a rejected row costs an
 *    attempt and leaves the posting unextracted. An item that long is not a section item; it is a paragraph the model
 *    did not break up, and cutting it to the ceiling keeps the first requirement in it. Everything else on a whole row
 *    is still stored byte-exact.
 * 2. No ellipsis, truncation marker or bracketed note ever reaches the stored text. The cut is carried by the row's
 *    provenance label, not by the prose.
 * 3. Trimmed text is never re-quoted against the source. It is a prefix of a real line. `validateExtraction` compares
 *    evidence quotes to the source and never compares an item's text to its own quote, so a trimmed prefix cannot fail
 *    as a mismatched quote. If that ever changes, the truncated case must be allowed explicitly rather than by
 *    loosening the quote match for every row.
 */
const CAP_MARKER = /(?:\.\.\.|\u2026)\s*$/;
/** Words a cut sentence leaves dangling once the partial word is gone: "practices and are" is not a requirement. */
const TRAILING_STOPWORDS = new Set([
  "and", "or", "but", "the", "a", "an", "to", "of", "in", "on", "at", "for", "with", "as", "is", "are", "be", "was",
  "were", "that", "which", "who", "whom", "whose", "your", "our", "their", "its", "it", "this", "these", "those", "by",
  "from", "into", "onto", "than", "then", "so", "if", "when", "while", "will", "can", "must", "should", "we", "you",
]);

export function trimTruncatedTail(text: string): string {
  if (!CAP_MARKER.test(text)) return text;
  const withoutMarker = text.replace(CAP_MARKER, "").replace(/[\s,;:.\-\u2013\u2014]+$/, "").trim();
  const tokens = withoutMarker ? withoutMarker.split(/\s+/) : [];
  // The token before the marker was cut mid-word, so it goes whatever it looks like.
  if (tokens.length) tokens.pop();
  const bare = (t: string) => t.toLowerCase().replace(/[^\p{L}']/gu, "");
  while (tokens.length && TRAILING_STOPWORDS.has(bare(tokens[tokens.length - 1]))) tokens.pop();
  return tokens.join(" ");
}

/**
 * Repairs section items before the gate. Two repairs, and both keep the requirement instead of dropping the item:
 *
 * - `trimmed` counts a truncated row's items that ended in a cut marker and lost their partial word and dangling
 *   joining words (rule 1).
 * - `fitted` counts items that were over ITEM_MAX_CHARS and were cut to the ceiling at a sentence end, or at the last
 *   word boundary when no sentence end keeps enough of the item, never mid-word. This one runs on a whole row too,
 *   and it is the single exception to rule 1: an over-length item is rejected by `validateExtraction` as
 *   `out_of_range`, so repairing it is the difference between a row written and an attempt spent. Measured on the
 *   live pilot before this repair: an over-length item left `trimmed_items` at 0 and the row failed the gate.
 *
 * The payload it was given comes back unchanged when no item needed either repair, so a caller cannot accidentally
 * reword a complete posting.
 */
export function trimTruncatedItems(payload: unknown, truncated: boolean): { payload: unknown; trimmed: number; fitted: number } {
  if (typeof payload !== "object" || payload === null) return { payload, trimmed: 0, fitted: 0 };
  const root = payload as Record<string, unknown>;
  const sections = root.sections;
  if (typeof sections !== "object" || sections === null || Array.isArray(sections)) return { payload, trimmed: 0, fitted: 0 };
  let trimmed = 0;
  let fitted = 0;
  const nextSections: Record<string, unknown> = { ...(sections as Record<string, unknown>) };
  for (const key of Object.keys(nextSections)) {
    const items = nextSections[key];
    if (!Array.isArray(items)) continue;
    nextSections[key] = items.map((item) => {
      if (typeof item !== "object" || item === null) return item;
      const it = item as Record<string, unknown>;
      if (typeof it.text !== "string") return item;
      const tail = truncated ? trimTruncatedTail(it.text) : it.text;
      const tailChanged = tail !== it.text;
      const text = tail.length > ITEM_MAX_CHARS ? trimToCeiling(tail, ITEM_MAX_CHARS) : tail;
      const fittedHere = text !== tail;
      if (!tailChanged && !fittedHere) return item;
      if (tailChanged) trimmed++;
      if (fittedHere) fitted++;
      return { ...it, text };
    });
  }
  if (trimmed === 0 && fitted === 0) return { payload, trimmed: 0, fitted: 0 };
  return { payload: { ...root, sections: nextSections }, trimmed, fitted };
}

export function validateExtraction(payload: unknown, sourceText: string): ValidationResult {
  const issues: Issue[] = [];
  const add = (path: string, code: Issue["code"], detail: string) => issues.push({ path, code, detail });
  const normalizedSource = normalizeForMatch(sourceText);
  const lines = sourceLines(sourceText);

  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return { ok: false, issues: [{ path: "", code: "bad_shape", detail: "payload is not an object" }] };
  }
  const root = payload as Record<string, unknown>;

  for (const key of Object.keys(root)) {
    if (!["contract_version", "sections", "keywords", "summary", "facts"].includes(key)) add(key, "unknown_key", `unexpected top-level key ${key}`);
  }
  if (root.contract_version !== EXTRACTION_CONTRACT_VERSION) {
    add("contract_version", "bad_shape", `expected ${EXTRACTION_CONTRACT_VERSION}, got ${String(root.contract_version)}`);
  }

  // Sections: every item needs a quote that is in the posting.
  const sectionsRaw = root.sections;
  if (typeof sectionsRaw !== "object" || sectionsRaw === null || Array.isArray(sectionsRaw)) {
    add("sections", "missing", "sections must be an object");
  } else {
    const sections = sectionsRaw as Record<string, unknown>;
    for (const key of Object.keys(sections)) {
      if (!(SECTION_KEYS as readonly string[]).includes(key)) add(`sections.${key}`, "unknown_key", `unknown section ${key}`);
    }
    for (const key of SECTION_KEYS) {
      const items = sections[key];
      if (items === undefined) { add(`sections.${key}`, "missing", "section missing; an unsupported section is an empty array, never absent"); continue; }
      if (!Array.isArray(items)) { add(`sections.${key}`, "wrong_type", "section must be an array"); continue; }
      items.forEach((item, index) => {
        const path = `sections.${key}[${index}]`;
        if (typeof item !== "object" || item === null) { add(path, "bad_shape", "item must be an object"); return; }
        const it = item as Record<string, unknown>;
        if (typeof it.text !== "string" || !it.text.trim()) { add(`${path}.text`, "missing", "item text is required"); return; }
        if (it.text.length > ITEM_MAX_CHARS) add(`${path}.text`, "out_of_range", `item longer than ${ITEM_MAX_CHARS} chars`);
        if (!Array.isArray(it.evidence) || !it.evidence.length) { add(`${path}.evidence`, "confidence_requires_evidence", "an item without evidence is not writable"); return; }
        (it.evidence as unknown[]).forEach((ev, i) => checkEvidence(ev, `${path}.evidence[${i}]`, add, normalizedSource, lines));
      });
    }
  }

  // Keywords: 6-11, 1-4 Title Case words, singular, each quoted from the posting.
  const keywords = root.keywords;
  if (!Array.isArray(keywords)) {
    add("keywords", "missing", "keywords must be an array");
  } else {
    if (keywords.length < KEYWORDS_MIN || keywords.length > KEYWORDS_MAX) {
      add("keywords", "out_of_range", `expected ${KEYWORDS_MIN}-${KEYWORDS_MAX} keywords, got ${keywords.length}`);
    }
    const seen = new Set<string>();
    keywords.forEach((kw, index) => {
      const path = `keywords[${index}]`;
      if (typeof kw !== "object" || kw === null) { add(path, "bad_shape", "keyword must be an object"); return; }
      const k = kw as Record<string, unknown>;
      if (typeof k.term !== "string" || !k.term.trim()) { add(`${path}.term`, "missing", "term is required"); return; }
      const term = k.term.trim();
      if (!isTitleCaseKeyword(term)) add(`${path}.term`, "bad_shape", `"${term}" is not 1-${KEYWORD_MAX_WORDS} Title Case words`);
      const dedupe = term.toLowerCase();
      if (seen.has(dedupe)) add(`${path}.term`, "duplicate", `"${term}" repeated`);
      seen.add(dedupe);
      if (!Array.isArray(k.evidence) || !k.evidence.length) { add(`${path}.evidence`, "confidence_requires_evidence", "a keyword without evidence is not writable"); return; }
      (k.evidence as unknown[]).forEach((ev, i) => checkEvidence(ev, `${path}.evidence[${i}]`, add, normalizedSource, lines));
    });
  }

  // Summary length is a product requirement, not a suggestion.
  if (typeof root.summary !== "string") {
    add("summary", "missing", "summary is required");
  } else {
    const length = root.summary.trim().length;
    if (length < SUMMARY_MIN_CHARS || length > SUMMARY_MAX_CHARS) add("summary", "out_of_range", `summary is ${length} chars, expected ${SUMMARY_MIN_CHARS}-${SUMMARY_MAX_CHARS}`);
  }

  // Facts: stated needs a quote, inferred needs a basis and a field we are allowed to reason about, unknown is null.
  const facts = root.facts;
  if (typeof facts !== "object" || facts === null || Array.isArray(facts)) {
    add("facts", "missing", "facts must be an object");
  } else {
    const grid = facts as Record<string, unknown>;
    const expected = ["location", "employment_type", "work_model", "seniority_band", "salary", "years_experience", "travel_percent"];
    for (const key of Object.keys(grid)) if (!expected.includes(key)) add(`facts.${key}`, "unknown_key", `unknown fact ${key}`);
    for (const key of expected) {
      const field = grid[key] as Record<string, unknown> | undefined;
      const path = `facts.${key}`;
      if (field === undefined) { add(path, "missing", "fact missing; a silent posting is confidence unknown with a null value"); continue; }
      if (typeof field !== "object" || field === null) { add(path, "bad_shape", "fact must be an object"); continue; }
      const confidence = field.confidence;
      if (confidence !== "stated" && confidence !== "inferred" && confidence !== "unknown") {
        add(`${path}.confidence`, "bad_shape", `confidence must be stated|inferred|unknown, got ${String(confidence)}`);
        continue;
      }
      checkFactValue(key, field.value, `${path}.value`, add);
      if (confidence === "unknown" && field.value !== null) add(`${path}.value`, "unknown_requires_null", "confidence unknown requires a null value");
      if (confidence === "stated") {
        if (!Array.isArray(field.evidence) || !field.evidence.length) add(`${path}.evidence`, "confidence_requires_evidence", "stated requires the quote that says it");
        else (field.evidence as unknown[]).forEach((ev, i) => checkEvidence(ev, `${path}.evidence[${i}]`, add, normalizedSource, lines));
      }
      if (confidence === "inferred") {
        if (!INFERABLE_FIELDS.has(key as keyof FactGrid)) add(path, "inferred_not_allowed", `${key} may not be inferred; state it or leave it unknown`);
        if (typeof field.basis !== "string" || !field.basis.trim()) add(`${path}.basis`, "confidence_requires_basis", "inferred requires a basis");
      }
    }
  }

  return issues.length ? { ok: false, issues } : { ok: true, value: root as unknown as Extraction };
}

function checkEvidence(ev: unknown, path: string, add: (p: string, c: Issue["code"], d: string) => void, normalizedSource: string, lines: string[]): void {
  if (typeof ev !== "object" || ev === null) { add(path, "bad_shape", "evidence must be an object"); return; }
  const e = ev as Record<string, unknown>;
  if (typeof e.line !== "number" || !Number.isFinite(e.line) || e.line < 1) add(`${path}.line`, "bad_shape", "line must be a 1-based number");
  if (typeof e.quote !== "string" || !e.quote.trim()) { add(`${path}.quote`, "missing", "quote is required"); return; }
  if (!quoteInSource(e.quote, normalizedSource, lines, typeof e.line === "number" ? e.line : 0)) {
    add(`${path}.quote`, "not_in_source", `quote not found in the posting: "${e.quote.slice(0, 80)}"`);
  }
}

function checkFactValue(key: string, value: unknown, path: string, add: (p: string, c: Issue["code"], d: string) => void): void {
  if (value === null) return;
  switch (key) {
    case "location":
      if (typeof value !== "string" || !value.trim()) add(path, "wrong_type", "location must be a non-empty string");
      return;
    case "employment_type":
      if (!EMPLOYMENT_TYPES.includes(value as EmploymentType)) add(path, "wrong_type", `employment_type must be one of ${EMPLOYMENT_TYPES.join(", ")}`);
      return;
    case "work_model":
      if (!WORK_MODELS.includes(value as WorkModel)) add(path, "wrong_type", `work_model must be one of ${WORK_MODELS.join(", ")}`);
      return;
    case "seniority_band":
      if (!SENIORITY_BANDS.includes(value as SeniorityBand)) add(path, "wrong_type", `seniority_band must be one of ${SENIORITY_BANDS.join(", ")}`);
      return;
    case "salary": {
      const s = value as Record<string, unknown>;
      if (typeof s !== "object" || s === null) { add(path, "bad_shape", "salary must be an object"); return; }
      for (const side of ["min", "max"] as const) {
        const v = s[side];
        if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) add(`${path}.${side}`, "wrong_type", `salary ${side} must be a non-negative number or null`);
      }
      if (typeof s.min === "number" && typeof s.max === "number" && s.min > s.max) add(path, "bad_shape", "salary min greater than max");
      if (typeof s.currency !== "string" || !/^[A-Z]{3}$/.test(s.currency)) add(`${path}.currency`, "wrong_type", "currency must be an ISO 4217 code");
      if (!SALARY_PERIODS.includes(s.period as SalaryPeriod)) add(`${path}.period`, "wrong_type", `period must be one of ${SALARY_PERIODS.join(", ")}`);
      return;
    }
    case "years_experience": {
      const y = value as Record<string, unknown>;
      if (typeof y !== "object" || y === null) { add(path, "bad_shape", "years_experience must be an object"); return; }
      for (const side of ["min", "max"] as const) {
        const v = y[side];
        if (v !== null && (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 60)) add(`${path}.${side}`, "out_of_range", `years ${side} must be 0-60 or null`);
      }
      if (typeof y.min === "number" && typeof y.max === "number" && y.min > y.max) add(path, "bad_shape", "years min greater than max");
      return;
    }
    case "travel_percent":
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100) add(path, "out_of_range", "travel_percent must be 0-100");
      return;
    default:
      add(path, "unknown_key", `unknown fact ${key}`);
  }
}
