/**
 * Offline, persistence-ready normalization of `extractSkillRequirements` output (checklist #27, next slice). Pure
 * and unwired: no schema, writer, scoring, ranking, matching, API or UI reads it. The extractor is not changed; its
 * `extractorVersion` is kept beside this `contractVersion`.
 *
 * Contract:
 * - One item per (bucket, canonical skill, grade), in a fixed bucket order: required, preferred, alternative,
 *   negated, unspecified, conflict. Each evidence entry keeps the extractor's raw text, source text and provenance,
 *   plus its own grade.
 * - Grades: `explicit` (the only cue in the bullet is this bucket's), `scoped_cue` (the bullet carries several cue
 *   kinds and the extractor scoped them), `section_default` (no cue for this bucket in the bullet; the section
 *   heading decided), `ambiguous` (the extractor flagged the clause, or a required/preferred conflict) and
 *   `unknown` (structured skills field: says nothing about level). "without X" negation and "optional" are explicit.
 * - Alternatives: every option is an `alternative` item sharing a stable `groupId` (`<bucket>:<sorted options>`);
 *   never a required or preferred fact.
 * - A skill both required and preferred is one `conflict` item with both evidence sets; no winner is picked and it
 *   is not repeated under required/preferred.
 * - Unrecognized structured skills stay in `unrecognizedStructuredEvidence`, never items.
 * - `status`: `no_data` when there is no description text and no structured skills; `not_stated` when input exists
 *   but yields no items; else `extracted`. `unknown` lists each missing input. Empty never means "no requirements".
 *   shortcut: grades read cue words per bullet, not per clause; upgrade when the extractor exposes per-clause cues.
 */
import { getCanonicalSkillId } from "../matcher/scoring";
import { CUES, type SkillEvidence, type SkillRequirements } from "./skillRequirements";

export const contractVersion = "skill-requirement-normalization-v1";

export type Bucket = "required" | "preferred" | "unspecified" | "alternative" | "negated" | "conflict";
export type EvidenceGrade = "explicit" | "scoped_cue" | "section_default" | "ambiguous" | "unknown";
export type GradedEvidence = SkillEvidence & { grade: EvidenceGrade };

export interface NormalizedSkillItem {
  /** Stable within a result: `<bucket>:<skill>:<grade>` (alternatives add their group). */
  id: string;
  skill: string;
  bucket: Bucket;
  grade: EvidenceGrade;
  groupId: string | null;
  evidence: GradedEvidence[];
  conflict?: { required: GradedEvidence[]; preferred: GradedEvidence[] };
}

export interface NormalizedSkillRequirements {
  contractVersion: string;
  extractorVersion: string;
  source: { source: string | null; sourceRowId: string | number | null } | null;
  descriptionRef: string | null;
  status: "extracted" | "not_stated" | "no_data";
  items: NormalizedSkillItem[];
  alternativeGroups: { groupId: string; bucket: "required" | "preferred"; options: string[]; grade: EvidenceGrade }[];
  ambiguousClauses: SkillEvidence[];
  unrecognizedStructuredEvidence: string[];
  unknown: { field: "description" | "structured_skills"; reason: "no_data" }[];
}

export type SkillNormalizationInput = {
  extraction: SkillRequirements;
  /** The raw description the extraction read; only checked for presence, never re-parsed. */
  description?: string | null;
  descriptionRef?: string | null;
  source?: string | null;
  sourceRowId?: string | number | null;
} & Record<string, unknown>;

const BUCKET_ORDER: Bucket[] = ["required", "preferred", "alternative", "negated", "unspecified", "conflict"];

function gradeFor(levelCue: "required" | "preferred" | "negated", e: SkillEvidence): EvidenceGrade {
  const kinds = CUES.filter(([, re]) => re.test(e.sourceText)).map(([kind]) => kind);
  if (!kinds.includes(levelCue)) return levelCue === "negated" ? "explicit" : "section_default"; // negated without a cue word = "without X"
  return kinds.length === 1 ? "explicit" : "scoped_cue";
}

export function normalizeSkillRequirements(input: SkillNormalizationInput): NormalizedSkillRequirements {
  const x = input.extraction;
  const items: NormalizedSkillItem[] = [];
  const push = (bucket: Bucket, skill: string, evidence: GradedEvidence[], groupId: string | null = null, grade?: EvidenceGrade) => {
    for (const g of grade ? [grade] : Array.from(new Set(evidence.map((e) => e.grade)))) {
      const ev = grade ? evidence : evidence.filter((e) => e.grade === g);
      const id = `${bucket}:${skill}:${g}${groupId ? `:${groupId}` : ""}`;
      const existing = items.find((i) => i.id === id);
      if (existing) existing.evidence.push(...ev);
      else items.push({ id, skill, bucket, grade: g, groupId, evidence: ev });
    }
  };
  const conflicted = new Set(x.conflicts.map((c) => c.skill));
  const graded = (cue: "required" | "preferred" | "negated", es: SkillEvidence[]) => es.map((e) => ({ ...e, grade: gradeFor(cue, e) }));

  for (const cue of ["required", "preferred"] as const)
    for (const { skill, evidence } of x[cue]) if (!conflicted.has(skill)) push(cue, skill, graded(cue, evidence));

  const alternativeGroups: NormalizedSkillRequirements["alternativeGroups"] = [];
  for (const g of x.alternatives) {
    const groupId = `${g.bucket}:${Array.from(g.options).sort().join("|")}`;
    const evidence = graded(g.bucket, g.evidence);
    const grade = evidence[0]?.grade ?? "unknown";
    if (!alternativeGroups.some((a) => a.groupId === groupId)) alternativeGroups.push({ groupId, bucket: g.bucket, options: g.options, grade });
    // Each option keeps only its own evidence; the group id ties them together.
    g.options.forEach((skill) => push("alternative", skill, evidence.filter((e) => getCanonicalSkillId(e.raw) === skill), groupId, grade));
  }

  for (const { skill, evidence } of x.negated) push("negated", skill, graded("negated", evidence));

  for (const { skill, evidence } of x.unspecified) {
    push("unspecified", skill, evidence.map((e) => ({
      ...e,
      grade: e.provenance === "structured_skills" ? "unknown" : x.ambiguous.some((a) => a.sourceText === e.sourceText && a.provenance === e.provenance && a.raw.includes(e.raw)) ? "ambiguous" : "explicit",
    })));
  }

  for (const c of x.conflicts) {
    const conflict = { required: graded("required", c.required), preferred: graded("preferred", c.preferred) };
    items.push({ id: `conflict:${c.skill}:ambiguous`, skill: c.skill, bucket: "conflict", grade: "ambiguous", groupId: null, evidence: [...conflict.required, ...conflict.preferred], conflict });
  }
  items.sort((a, b) => BUCKET_ORDER.indexOf(a.bucket) - BUCKET_ORDER.indexOf(b.bucket)); // stable: keeps extractor order inside a bucket

  const hasStructured = x.unrecognizedStructured.length > 0 || x.unspecified.some((u) => u.evidence.some((e) => e.provenance === "structured_skills"));
  const unknown: NormalizedSkillRequirements["unknown"] = [];
  const hasDescription = typeof input.description === "string" && input.description.trim() !== "";
  if (!hasDescription) unknown.push({ field: "description", reason: "no_data" });
  if (!hasStructured) unknown.push({ field: "structured_skills", reason: "no_data" });

  return {
    contractVersion,
    extractorVersion: x.extractorVersion,
    source: input.source != null || input.sourceRowId != null ? { source: input.source ?? null, sourceRowId: input.sourceRowId ?? null } : null,
    descriptionRef: input.descriptionRef ?? null,
    status: !hasDescription && !hasStructured ? "no_data" : items.length ? "extracted" : "not_stated",
    items,
    alternativeGroups,
    ambiguousClauses: x.ambiguous,
    unrecognizedStructuredEvidence: x.unrecognizedStructured,
    unknown,
  };
}

