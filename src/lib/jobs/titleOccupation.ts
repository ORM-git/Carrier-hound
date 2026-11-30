/**
 * Offline title / occupation evidence contract (checklist #24, first slice). Pure and unwired: nothing in
 * ingestion, serving, scoring, matching, the API or the UI reads it.
 *
 * Contract (each output separate, each with its evidence):
 * - `normalizedTitle`: `cleanTitle` (NFKC, case-fold, whitespace) plus punctuation to spaces, keeping `+ # . -`
 *   inside tokens (c++, c#, .net, back-end) and dropping a trailing dot ("Sr." -> "sr"). Seniority and years words
 *   stay as words; nothing is removed, reordered or extracted. `rawTitle` is kept as given.
 * - `sourceOccupationCodes`: only from the structured `sourceOccupationCodes` field or text that explicitly labels
 *   one (O*NET-SOC, O*NET, SOC, ISCO(-08), NOC, ANZSCO, "occupation code"). `labeledSystem` is what the source
 *   called it, and `validated` is always false: no external taxonomy is loaded or checked. Industry codes (NAICS,
 *   "industry code"), employer industry, company category, country and seniority are never read as occupation.
 * - `internalCategoryCandidate`: only when the title contains an exact slug or alias of `CANONICAL_CATEGORIES`
 *   (src/lib/taxonomy.ts) as whole tokens. Several slugs -> `ambiguous`, never one picked.
 * - `conflicts`: different codes under the same labeled system. Different systems are not compared.
 * - `unknown`: what could not be stated, with the fields searched. Unknown never means "none".
 *   shortcut: exact token matching only; a real classifier or taxonomy choice is an owner decision, not this slice.
 */
import { CANONICAL_CATEGORIES } from "../taxonomy";
import { cleanTitle } from "./highVolumeEnrichment";

export const extractorVersion = "title-occupation-v1";

export type SourceField = "title" | "description" | "sourceOccupationCodes";

export interface Evidence {
  sourceField: SourceField;
  /** The whole value or line it came from, as written. */
  raw: string;
  matched?: string;
}

export interface OccupationCode {
  code: string;
  /** The system name exactly as the source labeled it, or null. Not verified. */
  labeledSystem: string | null;
  validated: false;
  evidence: Evidence[];
}

export interface CategoryCandidate {
  slug: string;
  /** Title phrases that matched the slug or an alias, in title order. */
  matched: string[];
  evidence: Evidence;
}

export interface TitleOccupation {
  extractorVersion: string;
  rawTitle: string | null;
  normalizedTitle: string | null;
  titleTokens: string[];
  sourceOccupationCodes: OccupationCode[];
  internalCategoryCandidate: CategoryCandidate | null;
  ambiguous: { reason: "multiple_categories"; candidates: { slug: string; matched: string[] }[]; evidence: Evidence }[];
  conflicts: { domain: "occupation_code"; labeledSystem: string | null; codes: string[] }[];
  unknown: { field: "title" | "internal_category" | "occupation_code"; searched: SourceField[]; evidence?: Evidence }[];
}

/** A job-like record; only title, description and sourceOccupationCodes are read. */
export type TitleOccupationInput = { title?: string | null; description?: string | null; sourceOccupationCodes?: unknown } & Record<string, unknown>;

const LABELED_CODE = /\b(O\*NET-SOC|O\*NET|SOC|ISCO-08|ISCO|NOC|ANZSCO|occupation(?:al)? code)(?:\s+code)?\s*[:#]?\s*([0-9][0-9.-]{2,12}[0-9])\b/gi;
const CODE_SHAPE = /^[0-9A-Za-z][0-9A-Za-z.-]{0,15}$/;
// Slugs and aliases as token phrases ("machine-learning" -> machine learning), longest first.
const PHRASES = CANONICAL_CATEGORIES.flatMap((c) => [c.slug, ...c.aliases].map((p) => ({ slug: c.slug, words: p.split("-") }))).sort((a, b) => b.words.length - a.words.length);

export function normalizeTitle(title: string): { normalized: string | null; tokens: string[] } {
  const tokens = cleanTitle(title)
    // No `u` flag at this TS target: drop Unicode punctuation blocks, then any ASCII punctuation but + # . -
    .replace(/[ -⁯⸀-⹿　-〿]+/g, " ")
    .replace(/[^\wÀ-￿+#.\s-]+|_+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/\.+$/, "").replace(/^-+|-+$/g, ""))
    .filter(Boolean);
  return { normalized: tokens.length ? tokens.join(" ") : null, tokens };
}

function categoryMatches(tokens: string[]): { slug: string; matched: string[] }[] {
  const words = tokens.flatMap((t) => t.split("-")).filter(Boolean);
  const used = new Array<boolean>(words.length).fill(false);
  const hits: { slug: string; phrase: string; at: number }[] = [];
  for (const { slug, words: phrase } of PHRASES) {
    for (let i = 0; i + phrase.length <= words.length; i++) {
      if (phrase.every((w, k) => words[i + k] === w && !used[i + k])) {
        phrase.forEach((_, k) => (used[i + k] = true));
        hits.push({ slug, phrase: phrase.join(" "), at: i });
      }
    }
  }
  const bySlug = new Map<string, string[]>();
  for (const h of hits.sort((a, b) => a.at - b.at)) bySlug.set(h.slug, [...(bySlug.get(h.slug) ?? []), h.phrase]);
  return Array.from(bySlug, ([slug, matched]) => ({ slug, matched }));
}

export function extractTitleOccupation(input: TitleOccupationInput): TitleOccupation {
  const rawTitle = typeof input.title === "string" ? input.title : null;
  const { normalized, tokens } = normalizeTitle(rawTitle ?? "");
  const titleEvidence: Evidence = { sourceField: "title", raw: rawTitle ?? "" };
  const result: TitleOccupation = { extractorVersion, rawTitle, normalizedTitle: normalized, titleTokens: tokens, sourceOccupationCodes: [], internalCategoryCandidate: null, ambiguous: [], conflicts: [], unknown: [] };

  const addCode = (code: string, labeledSystem: string | null, evidence: Evidence) => {
    const existing = result.sourceOccupationCodes.find((c) => c.code === code && (c.labeledSystem ?? "").toLowerCase() === (labeledSystem ?? "").toLowerCase());
    if (existing) existing.evidence.push(evidence);
    else result.sourceOccupationCodes.push({ code, labeledSystem, validated: false, evidence: [evidence] });
  };
  const structured = input.sourceOccupationCodes;
  for (const entry of Array.isArray(structured) ? structured : structured == null ? [] : [structured]) {
    const code = typeof entry === "string" ? entry.trim() : entry && typeof entry === "object" && typeof (entry as { code?: unknown }).code === "string" ? (entry as { code: string }).code.trim() : "";
    const system = entry && typeof entry === "object" && typeof (entry as { system?: unknown }).system === "string" ? (entry as { system: string }).system.trim() || null : null;
    if (CODE_SHAPE.test(code)) addCode(code, system, { sourceField: "sourceOccupationCodes", raw: code, matched: code });
  }
  const texts: [SourceField, string | null | undefined][] = [["title", rawTitle], ["description", typeof input.description === "string" ? input.description : null]];
  for (const [sourceField, text] of texts) {
    for (const line of (text ?? "").split(/\r?\n/)) {
      for (const m of Array.from(line.matchAll(LABELED_CODE))) addCode(m[2], /occupation/i.test(m[1]) ? null : m[1], { sourceField, raw: line.trim(), matched: m[0] });
    }
  }

  const candidates = categoryMatches(tokens);
  if (candidates.length === 1) result.internalCategoryCandidate = { ...candidates[0], evidence: titleEvidence };
  else if (candidates.length > 1) result.ambiguous.push({ reason: "multiple_categories", candidates, evidence: titleEvidence });

  const bySystem = new Map<string, OccupationCode[]>();
  for (const c of result.sourceOccupationCodes) bySystem.set((c.labeledSystem ?? "").toLowerCase(), [...(bySystem.get((c.labeledSystem ?? "").toLowerCase()) ?? []), c]);
  for (const codes of Array.from(bySystem.values())) if (codes.length > 1) result.conflicts.push({ domain: "occupation_code", labeledSystem: codes[0].labeledSystem, codes: codes.map((c) => c.code) });

  if (!normalized) result.unknown.push({ field: "title", searched: ["title"], evidence: titleEvidence });
  if (!candidates.length) result.unknown.push({ field: "internal_category", searched: ["title"], evidence: titleEvidence });
  if (!result.sourceOccupationCodes.length) result.unknown.push({ field: "occupation_code", searched: ["sourceOccupationCodes", "title", "description"] });
  return result;
}
