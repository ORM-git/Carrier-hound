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

export const contractVersion = "description-section-persistence-v1";
export const SECTION_ORDER = ["responsibilities", "requirements", "preferred", "benefits", "education", "languages", "unassigned"] as const;
export type SectionKey = (typeof SECTION_ORDER)[number];

export type Evidence =
  | { origin: "heading_list"; line: number; lineText: string; heading: string; headingLine: number }
  | { origin: "structured_list"; field: string; index: number }
  | { origin: "unassigned"; line: number; lineText: string; reason: "paragraph" | "loose_bullet" }
  | { origin: "unassigned"; line: number; lineText: string; reason: "prose_under_heading"; heading: string; headingLine: number };

export interface SectionItem {
  text: string;
  evidence: Evidence[];
}

export interface PersistedSection {
  key: SectionKey;
  status: "extracted" | "conflicting" | "unassigned" | "unknown";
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
}

export type DescriptionSectionInput = {
  description?: string | null;
  structuredLists?: Record<string, unknown> | null;
  source?: string | null;
  sourceRowId?: string | number | null;
  parserVersion?: string | null;
} & Record<string, unknown>;

const STRUCTURED_FIELDS: [string, Section][] = [
  ["responsibilities", "responsibilities"], ["requirements", "requirements"], ["preferred", "preferred"],
  ["preferred_qualifications", "preferred"], ["benefits", "benefits"], ["education", "education"], ["languages", "languages"],
];

export function buildDescriptionSectionModel(input: DescriptionSectionInput): DescriptionSectionModel {
  const rawDescription = typeof input.description === "string" ? input.description : null;
  const normalizedText = jobDescriptionText(rawDescription, true);
  // Each source (the headed list, or one structured field) contributes its own ordered texts and evidence.
  const sources = new Map<SectionKey, { texts: string[]; evidence: Evidence[] }[]>(SECTION_ORDER.map((k) => [k, []]));
  const headed = new Map<Section, { texts: string[]; evidence: Evidence[] }>();
  const unassigned = { texts: [] as string[], evidence: [] as Evidence[] };

  // Same walk as extendedDescriptionSections: a recognised heading opens a list, a bullet joins it, anything else closes it.
  let open: { section: Section; heading: string; headingLine: number; items: number } | null = null;
  const lines = normalizedText.split(/\r?\n/);
  for (let line = 0; line < lines.length; line++) {
    const lineText = lines[line].trim();
    if (!lineText) continue;
    const heading = lineText.replace(/^#{1,6}\s*/, "").replace(/^\*\*|\*\*$/g, "").replace(/:$/, "").trim();
    const found = (Object.keys(headings) as Section[]).find((key) => headings[key].test(heading));
    if (found) {
      open = { section: found, heading: lineText, headingLine: line, items: 0 };
      continue;
    }
    const item = lineText.match(bullet)?.[1]?.trim();
    if (open && item) {
      open.items++;
      const list = headed.get(open.section) ?? { texts: [], evidence: [] };
      headed.set(open.section, list);
      list.texts.push(item);
      list.evidence.push({ origin: "heading_list", line, lineText, heading: open.heading, headingLine: open.headingLine });
      continue;
    }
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
    const status = !items.length ? "unknown" : key === "unassigned" ? "unassigned" : new Set(sets).size > 1 ? "conflicting" : "extracted";
    return { key, status, items };
  });

  const source = input.source != null || input.sourceRowId != null ? { source: input.source ?? null, sourceRowId: input.sourceRowId ?? null } : null;
  return { contractVersion, parserVersion: input.parserVersion ?? null, source, rawDescription, normalizedText, sections };
}
