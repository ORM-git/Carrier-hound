/**
 * Row 84 offline supplemental job fields contract. Pure and UNWIRED: nothing imports it, and it writes, serves and
 * offers nothing. It reports SOURCED evidence for four optional facts (benefits, why_join, recruiter, easy_apply),
 * each kept separate. Anything not supplied by the source stays unknown; differing source values are conflicting.
 *
 * - benefits: caller-mapped structured fields, or the existing explicit headed-bullet extraction (descriptionSections).
 * - why_join: caller-mapped structured fields, or an explicit "Why join us"-style heading followed by bullets.
 * - recruiter, easy_apply: caller-mapped structured fields ONLY. Title, employer, apply URL/host and prose never count.
 *
 * Which ATS field means which fact is the caller's explicit mapping (StructuredField.field); there is no built-in
 * field-name list. Source identity is (source, source_job_id): jobs_source_source_job_id_unique.
 */
import { descriptionSections } from "@/lib/jobs/descriptionSections";
import { jobDescriptionText } from "@/lib/jobs/descriptionText";

export const CONTRACT_VERSION = "row84-supplemental-fields-v1";

export type SupplementalField = "benefits" | "why_join" | "recruiter" | "easy_apply";
export const FIELDS: SupplementalField[] = ["benefits", "why_join", "recruiter", "easy_apply"];

/** One structured ATS value, mapped by the caller to a field. name and value are kept unchanged. */
export interface StructuredField {
  field: SupplementalField;
  name: string;
  value: unknown;
}

export interface SupplementalInput {
  source: string;
  sourceJobId: string;
  sourceRowId: string;
  parserVersion: string;
  description?: string | null;
  structured?: StructuredField[] | null;
  /** Accepted so callers can pass the whole row; never used as evidence. */
  title?: string | null;
  employer?: string | null;
  applyUrl?: string | null;
}

export type Evidence =
  | { kind: "structured"; name: string; value: unknown }
  /** extractor names the parser; heading is the exact heading text when the extractor exposes it. */
  | { kind: "headed_section"; extractor: string; heading: string | null; items: string[] };

export interface FieldResult {
  status: "present" | "unknown" | "conflicting";
  /** Set only when present: the single sourced value. */
  value?: unknown;
  evidence: Evidence[];
  reason?: string;
}

export interface SupplementalResult {
  contractVersion: string;
  status: "ok" | "invalid";
  reason?: string;
  source: string | null;
  sourceJobId: string | null;
  sourceRowId: string | null;
  parserVersion: string | null;
  fields: Record<SupplementalField, FieldResult>;
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const empty = (v: unknown) =>
  v === null || v === undefined || (typeof v === "string" && !v.trim()) || (Array.isArray(v) && v.length === 0)
  || (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const WHY_JOIN = /^why (?:join us|join our team|work with us|work for us|work here)\??$/i;
const BULLET = /^\s*(?:[-*•●▪◦]|\d+[.)])\s+(.+)$/;

/** Same headed-bullet discipline as descriptionSections: a paragraph or other heading ends the list. */
function whyJoinSections(description: string | null | undefined): Evidence[] {
  const found: Array<Evidence & { kind: "headed_section" }> = [];
  let open = false;
  for (const raw of jobDescriptionText(description, true).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const h = line.replace(/^#{1,6}\s*/, "").replace(/^\*\*|\*\*$/g, "").replace(/:$/, "").trim();
    if (WHY_JOIN.test(h)) { found.push({ kind: "headed_section", extractor: "row84.whyJoinHeading", heading: h, items: [] }); open = true; continue; }
    const item = line.match(BULLET)?.[1]?.trim();
    if (open && item) found[found.length - 1].items.push(item);
    else open = false;
  }
  return found.filter((e) => e.items.length > 0);
}

function resolve(evidence: Evidence[], valueOf: (e: Evidence) => unknown, missing: string): FieldResult {
  if (evidence.length === 0) return { status: "unknown", evidence, reason: missing };
  const values = evidence.map(valueOf);
  if (values.some((v) => !same(v, values[0])))
    return { status: "conflicting", evidence, reason: "source values differ; all evidence kept, none chosen" };
  return { status: "present", value: values[0], evidence };
}

export function extractSupplementalFields(input: SupplementalInput): SupplementalResult {
  const unknownAll = (reason: string) =>
    Object.fromEntries(FIELDS.map((f) => [f, { status: "unknown", evidence: [], reason }])) as unknown as Record<SupplementalField, FieldResult>;
  const id = (k: keyof SupplementalInput) => (str(input?.[k]) ? (input[k] as string) : null);
  const out = {
    contractVersion: CONTRACT_VERSION, source: id("source"), sourceJobId: id("sourceJobId"),
    sourceRowId: id("sourceRowId"), parserVersion: id("parserVersion"),
  };
  if (!out.source || !out.sourceJobId || !out.sourceRowId || !out.parserVersion)
    return { ...out, status: "invalid", reason: "source, sourceJobId, sourceRowId and parserVersion are required", fields: unknownAll("input is invalid") };
  if (input.structured != null && !Array.isArray(input.structured))
    return { ...out, status: "invalid", reason: "structured must be an array of caller-mapped fields", fields: unknownAll("input is invalid") };

  const structured = (field: SupplementalField): Evidence[] =>
    (input.structured ?? [])
      .filter((s) => s?.field === field && str(s.name) && !empty(s.value))
      .map((s) => ({ kind: "structured", name: s.name, value: s.value }));
  const valueOf = (e: Evidence) => (e.kind === "structured" ? e.value : e.items);

  const benefitItems = descriptionSections(input.description).benefits;
  const benefits = structured("benefits");
  // descriptionSections does not expose which benefits heading matched, so heading is null.
  if (benefitItems.length) benefits.push({ kind: "headed_section", extractor: "descriptionSections.benefits", heading: null, items: benefitItems });
  const whyJoin = [...structured("why_join"), ...whyJoinSections(input.description)];

  return {
    ...out, status: "ok",
    fields: {
      benefits: resolve(benefits, valueOf, "no structured benefits field and no explicit benefits heading with bullets"),
      why_join: resolve(whyJoin, valueOf, "no structured why-join field and no explicit why-join heading with bullets"),
      recruiter: resolve(structured("recruiter"), valueOf, "no source-supplied structured recruiter field"),
      easy_apply: resolve(structured("easy_apply"), valueOf, "no source-supplied structured easy-apply field"),
    },
  };
}
