/**
 * Offline, persistence-ready description section model (checklist #26, next slice). Pure and unwired: no schema,
 * no writer, no API/UI reads it, and nothing is persisted yet. The display-only `descriptionSections` contract is
 * unchanged; this module reuses its exact heading and bullet rules (`headings`, `bullet`).
 *
 * Contract:
 * - `rawDescription` is the input string, byte-for-byte; it stays authoritative. `normalizedText` is
 *   `jobDescriptionText(raw, true)` (the same text the section parser reads); every line number indexes it.
 * - Seven sections in a fixed order (`SECTION_ORDER`). A content item comes only from (a) a bullet under an
 *   explicit recognised heading, exactly as `extendedDescriptionSections` lifts it, or (b) a supplied structured
 *   source list (`requirements`, `responsibilities`, `benefits`, `preferred`, `preferred_qualifications`,
 *   `education`, `languages`), cleaned with `structuredDescriptionList`.
 * - Every other non-blank line is kept in `unassigned` with a reason: `paragraph`, `loose_bullet` (a bullet with no
 *   open heading) or `prose_under_heading` (prose directly under a recognised heading; the heading is cited but the
 *   text is not assigned). Prose keywords, title, employer, category and skills never assign anything.
 * - Duplicate headings: items stay in source order; the same text under two headings is one item with two pieces
 *   of evidence. Sources that disagree for a section (the headed list and/or structured fields) make the section
 *   `conflicting` with every side's items and provenance kept; agreeing sources are one item with all evidence.
 * - Status per section: `extracted`, `conflicting`, `unassigned` (the unassigned bucket when it has lines) or
 *   `unknown` (nothing stated, including a missing/blank description). Unknown never means "none".
 *   shortcut: line-based, same as the display parser; fixture tests do not prove coverage of real postings.
 */
import { bullet, headings, structuredDescriptionList, type Section } from "./descriptionSections";
import { jobDescriptionText } from "./descriptionText";

export const contractVersion = "description-section-persistence-v2";
export const SECTION_ORDER = ["responsibilities", "requirements", "preferred", "benefits", "education", "languages", "unassigned"] as const;
export type SectionKey = (typeof SECTION_ORDER)[number];

export type Evidence =
  | { origin: "heading_list"; line: number; lineText: string; heading: string; headingLine: number }
  | { origin: "structured_list"; field: string; index: number }
  | { origin: "unassigned"; line: number; lineText: string; reason: "paragraph" | "loose_bullet" }
  | { origin: "unassigned"; line: number; lineText: string; reason: "prose_under_heading"; heading: string; headingLine: number }
  /**
   * A verbatim bullet placed in a section by the positional rules because the posting carries no recognised
   * heading at all. It is material for skill and keyword matching, never a displayed section: `displayableItems`
   * is the only sanctioned reader and it drops these. Measured on 500 postings, roughly one in eight of these
   * placements is in the wrong section, which is why the tag - not a comment - is what keeps them off screen.
   */
  | { origin: "positional"; line: number; lineText: string; block: number; rule: "first_block" | "requirement_cue" | "benefit_cue" };

export interface SectionItem {
  text: string;
  evidence: Evidence[];
}

export interface PersistedSection {
  key: SectionKey;
  status: "extracted" | "conflicting" | "unassigned" | "positional" | "unknown";
  items: SectionItem[];
  /** Storage form only: how many unassigned items were omitted (their text is the raw description itself). */
  itemsOmitted?: number;
}

/**
 * Storage form of the model's sections (QA, 6 Dec): measured on 60 real postings the full model is 3.0x
 * the description, and essentially all of it is the unassigned bucket quoting the prose back. The stored
 * form drops unassigned item text (the raw description already holds it) and keeps the section's status
 * plus itemsOmitted, bringing the stored model to ~0.07x of the description. Extracted/conflicting
 * sections are kept complete.
 */
export function persistedSectionsForStorage(model: DescriptionSectionModel): PersistedSection[] {
  return model.sections.map((s) =>
    s.key === "unassigned" ? { ...s, items: [], itemsOmitted: s.items.length } : s
  );
}

export interface DescriptionSectionModel {
  contractVersion: string;
  parserVersion: string | null;
  source: { source: string | null; sourceRowId: string | number | null } | null;
  rawDescription: string | null;
  normalizedText: string;
  sections: PersistedSection[];
  /** Which text the model was built from: the stored body, or the untruncated adapter text when the caller passed it. */
  parsedFrom?: "stored" | "full";
}

export type DescriptionSectionInput = {
  description?: string | null;
  /**
   * Untruncated posting text from the adapter (`descriptionFull`), when the caller has it. Sections are a pure
   * function of text, so parsing the full text costs no storage; `rawDescription` stays the stored body.
   */
  descriptionFull?: string | null;
  structuredLists?: Record<string, unknown> | null;
  source?: string | null;
  sourceRowId?: string | number | null;
  parserVersion?: string | null;
} & Record<string, unknown>;

const STRUCTURED_FIELDS: [string, Section][] = [
  ["responsibilities", "responsibilities"], ["requirements", "requirements"], ["preferred", "preferred"],
  ["preferred_qualifications", "preferred"], ["benefits", "benefits"], ["education", "education"], ["languages", "languages"],
];

/**
 * Widened heading vocabulary for the stored model only. `headings` in descriptionSections.ts is shared with the
 * display parser, so it is not touched: every heading the narrow rules already claim is claimed first, and these
 * phrases only pick up lists the narrow rules miss. Measured on 500 stored postings: rows with any extracted item
 * 21.8% -> 30.2% from this table alone, 1.58x items, 45 rows newly filled, 0 rows lost.
 */
const HEADINGS_WIDE: Record<Section, readonly string[]> = {
  responsibilities: [
    "responsibilities", "responsibility", "duties", "key responsibilities", "key duties", "your responsibilities",
    "main responsibilities", "primary responsibilities", "essential duties", "essential duties and responsibilities",
    "essential functions", "essential job functions", "job duties", "job responsibilities", "position responsibilities",
    "core responsibilities", "general responsibilities", "major responsibilities", "principal duties", "primary duties",
    "specific duties", "responsibilities include", "responsibilities and duties", "duties and responsibilities",
    "areas of responsibility", "key accountabilities", "accountabilities", "role and responsibilities",
    "what you'll do", "what you will do", "what youll do", "what you'll be doing", "what you will be doing",
    "what you'll be working on", "day to day responsibilities", "in this role", "in this role you will",
    "you will be responsible for", "the role", "about the role", "role overview", "role description", "your role",
    "position summary", "job summary", "position overview", "the opportunity", "about the position",
    "what the job involves", "scope of work", "job description",
  ],
  requirements: [
    "qualifications", "requirements", "required qualifications", "minimum qualifications", "basic qualifications",
    "required skills", "minimum requirements", "minimum skills", "minimum experience", "must have", "must haves",
    "what we're looking for", "what were looking for", "who we are looking for", "what you'll need", "what you will need",
    "what you need", "what you'll bring", "what you bring", "what it takes", "who you are", "about you", "you have",
    "you will need", "required experience", "experience required", "required education", "required knowledge",
    "education and experience", "knowledge skills and abilities", "skills and experience", "skills",
    "technical skills", "competencies", "qualifications and skills", "requirements and qualifications",
    "qualifications required", "requirements include", "the requirements", "candidate requirements",
    "position requirements", "job requirements", "basic requirements", "skill requirements", "required", "essential",
    "essential qualifications", "experience and qualifications", "what we need", "who we want", "the ideal candidate",
    "ideal candidate",
  ],
  preferred: [
    "preferred", "preferred qualifications", "preferred skills", "preferred experience", "preferred requirements",
    "preferred knowledge", "preferred education", "desired", "desired qualifications", "desired skills",
    "nice to have", "nice to have skills", "nice to have qualifications", "nice to have experience", "nice to haves",
    "bonus", "bonus points", "bonus qualifications", "bonus skills", "bonus if you have", "plus", "pluses", "a plus",
    "extra credit", "great to have", "good to have", "desirable", "highly desirable", "even better",
    "what sets you apart", "stand out", "additional qualifications", "additional preferred", "it would be great if",
  ],
  benefits: [
    "benefits", "perks", "our benefits", "our benefits include", "our benefits package", "employee benefits",
    "employee perks", "the benefits", "benefits include", "benefits and perks", "perks and benefits",
    "perks and benefits include", "benefits and compensation", "benefits package", "benefits of working here",
    "what we offer", "what we offer you", "we offer", "we offer benefits", "we also offer", "what we provide",
    "we provide", "what you get", "what you'll get", "whats in it for you", "what's in it for you", "total rewards",
    "compensation and benefits", "compensation package", "why join us", "why work with us", "why work here",
    "why you should join", "our perks",
  ],
  education: [
    "education", "education requirements", "educational qualifications", "education and certifications",
    "education and training", "education level", "degree requirements", "minimum education", "required education level",
  ],
  languages: ["languages", "language", "language requirements", "language skills", "language proficiency"],
};

/** Lookup form: lowercase, curly apostrophes flattened, hyphens read as spaces, trailing period dropped. */
function headingKey(line: string): string {
  return line
    .replace(/^#{1,6}\s*/, "").replace(/^\*\*|\*\*$/g, "").replace(/:$/, "").trim()
    .toLowerCase().replace(/[\u2019]/g, "'").replace(/-/g, " ").replace(/\s+/g, " ").replace(/\.$/, "");
}

const WIDE_LOOKUP: Map<string, Section> = (() => {
  const map = new Map<string, Section>();
  for (const key of Object.keys(HEADINGS_WIDE) as Section[]) for (const phrase of HEADINGS_WIDE[key]) {
    const norm = headingKey(phrase);
    if (!map.has(norm)) map.set(norm, key);
  }
  return map;
})();

/**
 * A bullet marker, with the trailing space optional for symbol markers. Feeds that render `•Text` with no space
 * are common enough to matter; `1.Text` and `-Text` still need the space so "1.5 years" is never read as a bullet.
 */
const bulletLoose = /^\s*(?:(?:[-*]|\d+[.)])\s+|[•●▪◦·–—»✓✔▸►]\s*)(.+)$/;

/** Narrow rules first, so a widened phrase can never steal a heading the display contract already claims. */
function findSectionHeading(heading: string): Section | null {
  const exact = (Object.keys(headings) as Section[]).find((key) => headings[key].test(heading));
  return exact ?? (WIDE_LOOKUP.get(headingKey(heading)) ?? null);
}

/** Cues for placing a bullet when the posting carries no recognised heading at all (positional tier). */
const REQUIREMENT_CUE = /\b(\d+\+?\s*years?|years? of experience|experience (?:in|with|required)|bachelor|master'?s|degree|proficien|knowledge of|certif|licen[cs]e|ability to|familiar|expertise|graduate|diploma)\b/i;
const BENEFIT_CUE = /\b(401\s?k|health insurance|dental|vision|paid time off|pto|vacation|holiday pay|equity|stock options|tuition|retirement|life insurance|wellness|parental leave|insurance|reimbursement|mileage|sign-on bonus|referral bonus|employee assistance|eap)\b/i;
const VALUES_CUE = /\b(our values?|valeurs?|culture|mission|we believe|our promise|nous assumons|our commitment|why join)\b/i;


export function buildDescriptionSectionModel(input: DescriptionSectionInput): DescriptionSectionModel {
  const rawDescription = typeof input.description === "string" ? input.description : null;
  const fullDescription = typeof input.descriptionFull === "string" && input.descriptionFull.trim() ? input.descriptionFull : null;
  const parsedFrom: "stored" | "full" = fullDescription ? "full" : "stored";
  const normalizedText = jobDescriptionText(fullDescription ?? rawDescription, true);
  // Each source (the headed list, or one structured field) contributes its own ordered texts and evidence.
  const sources = new Map<SectionKey, { texts: string[]; evidence: Evidence[] }[]>(SECTION_ORDER.map((k) => [k, []]));
  const headed = new Map<Section, { texts: string[]; evidence: Evidence[] }>();
  const unassigned = { texts: [] as string[], evidence: [] as Evidence[] };
  /** Bullets seen with no open heading, in source order: the raw material for the positional tier. */
  const loose: { line: number; lineText: string; text: string }[] = [];

  // Same walk as extendedDescriptionSections, over the widened heading table and the loose bullet marker.
  let open: { section: Section; heading: string; headingLine: number; items: number } | null = null;
  const lines = normalizedText.split(/\r?\n/);
  for (let line = 0; line < lines.length; line++) {
    const lineText = lines[line].trim();
    if (!lineText) continue;
    const heading = lineText.replace(/^#{1,6}\s*/, "").replace(/^\*\*|\*\*$/g, "").replace(/:$/, "").trim();
    const found = findSectionHeading(heading);
    if (found) {
      open = { section: found, heading: lineText, headingLine: line, items: 0 };
      continue;
    }
    const item = lineText.match(bulletLoose)?.[1]?.trim();
    if (open && item) {
      open.items++;
      const list = headed.get(open.section) ?? { texts: [], evidence: [] };
      headed.set(open.section, list);
      list.texts.push(item);
      list.evidence.push({ origin: "heading_list", line, lineText, heading: open.heading, headingLine: open.headingLine });
      continue;
    }
    if (!open && item) loose.push({ line, lineText, text: item });
    unassigned.texts.push(lineText);
    unassigned.evidence.push(
      open && !open.items
        ? { origin: "unassigned", line, lineText, reason: "prose_under_heading", heading: open.heading, headingLine: open.headingLine }
        : { origin: "unassigned", line, lineText, reason: item ? "loose_bullet" : "paragraph" },
    );
    open = null;
  }
  headed.forEach((list, section) => sources.get(section)!.push(list));
  if (unassigned.texts.length) sources.get("unassigned")!.push(unassigned);

  const lists = input.structuredLists ?? {};
  for (const [field, section] of STRUCTURED_FIELDS) {
    if (!(field in lists)) continue;
    const texts = structuredDescriptionList(lists[field]);
    if (texts.length) sources.get(section)!.push({ texts, evidence: texts.map((_, index) => ({ origin: "structured_list" as const, field, index })) });
  }

  /**
   * Positional tier: only when the posting produced no headed or structured item anywhere. Contiguous runs of loose
   * bullets are placed by their own words - a block that is at least half benefit cues goes to benefits, at least
   * half requirement cues to requirements, a values block stays unassigned, and the first otherwise-unclaimed block
   * is responsibilities. Every item keeps its verbatim line and is tagged `positional`, which `displayableItems`
   * drops, so a misplacement can reach keyword matching but never a reader.
   */
  const positional = new Map<SectionKey, { texts: string[]; evidence: Evidence[] }>();
  const anyHeaded = SECTION_ORDER.some((key) => key !== "unassigned" && (sources.get(key)!.length > 0));
  if (!anyHeaded && loose.length) {
    const blocks: { line: number; lineText: string; text: string }[][] = [];
    let run: { line: number; lineText: string; text: string }[] = [];
    let lastLine = -2;
    for (const bullet of loose) {
      if (bullet.line !== lastLine + 1 && run.length) { blocks.push(run); run = []; }
      run.push(bullet);
      lastLine = bullet.line;
    }
    if (run.length) blocks.push(run);
    blocks.forEach((block, index) => {
      const benefitHits = block.filter((b) => BENEFIT_CUE.test(b.text)).length;
      const requirementHits = block.filter((b) => REQUIREMENT_CUE.test(b.text)).length;
      const valuesHits = block.filter((b) => VALUES_CUE.test(b.text)).length;
      let key: SectionKey | null = null;
      let rule: "first_block" | "requirement_cue" | "benefit_cue" = "first_block";
      if (valuesHits * 2 >= block.length) key = null;
      else if (benefitHits * 2 >= block.length && benefitHits > requirementHits) { key = "benefits"; rule = "benefit_cue"; }
      else if (requirementHits * 2 >= block.length) { key = "requirements"; rule = "requirement_cue"; }
      else if (!positional.has("responsibilities")) key = "responsibilities";
      if (!key) return;
      const list = positional.get(key) ?? { texts: [], evidence: [] };
      positional.set(key, list);
      for (const bullet of block) {
        list.texts.push(bullet.text);
        list.evidence.push({ origin: "positional", line: bullet.line, lineText: bullet.lineText, block: index, rule });
      }
    });
  }

  const sections = SECTION_ORDER.map((key): PersistedSection => {
    const items: SectionItem[] = [];
    for (const { texts, evidence } of sources.get(key)!) {
      texts.forEach((text, i) => {
        const existing = items.find((it) => it.text === text);
        if (existing) existing.evidence.push(evidence[i]);
        else items.push({ text, evidence: [evidence[i]] });
      });
    }
    const sets = sources.get(key)!.map((s) => Array.from(new Set(s.texts)).sort().join("\u0000"));
    let status: PersistedSection["status"] = !items.length ? "unknown" : key === "unassigned" ? "unassigned" : new Set(sets).size > 1 ? "conflicting" : "extracted";
    const placed = positional.get(key);
    if (status === "unknown" && placed?.texts.length) {
      placed.texts.forEach((text, i) => {
        const existing = items.find((it) => it.text === text);
        if (existing) existing.evidence.push(placed.evidence[i]);
        else items.push({ text, evidence: [placed.evidence[i]] });
      });
      status = "positional";
    }
    return { key, status, items };
  });

  const source = input.source != null || input.sourceRowId != null ? { source: input.source ?? null, sourceRowId: input.sourceRowId ?? null } : null;
  return { contractVersion, parserVersion: input.parserVersion ?? null, source, rawDescription, normalizedText, sections, parsedFrom };
}

/**
 * The only sanctioned way for a reader to get a section it may show. Positional items are dropped here rather
 * than at the call sites, so "never rendered as Responsibilities" is enforced by the tag and not by a comment.
 */
export function displayableItems(section: PersistedSection): SectionItem[] {
  return section.items.filter((item) => !item.evidence.some((e) => e.origin === "positional"));
}
