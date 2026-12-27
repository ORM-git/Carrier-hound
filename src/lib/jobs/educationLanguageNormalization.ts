/**
 * Offline, persistence-ready normalization of `extractEducationLanguageRequirements` output (checklist #28,
 * next slice). Pure and unwired except the ingest writer (scripts/ingest.ts, probe-gated columns): no scoring,
 * ranking, matching, API or UI reads it. The extractor is not changed; its `extractorVersion` is kept beside
 * this `contractVersion`.
 *
 * Contract:
 * - The extractor's output is already conservative (headed bullets only, nothing inferred from prose), so the
 *   stored model is its output plus envelope: contractVersion, source, descriptionRef, status and unknown.
 * - `status`: `no_data` when there is no description text; `not_stated` when a description exists but both
 *   educationStatus and languageStatus are "not_stated" and no ambiguous items were found; else `extracted`.
 *   Empty never means "no requirement".
 * - `unknown` lists each missing input (description). Ambiguous items and conflicts are stored verbatim,
 *   never resolved.
 *   shortcut: same keyword-rule limits as the extractor; upgrade together when the extractor gains clause parsing.
 */
import {
  extractEducationLanguageRequirements,
  type EducationLanguageRequirements,
} from "./educationLanguageRequirements";

export const contractVersion = "education-language-normalization-v1";

export interface NormalizedEducationLanguageRequirements {
  contractVersion: string;
  extractorVersion: string;
  source: { source: string | null; sourceRowId: string | number | null } | null;
  descriptionRef: string | null;
  status: "extracted" | "not_stated" | "no_data";
  education: EducationLanguageRequirements["education"];
  languages: EducationLanguageRequirements["languages"];
  ambiguous: EducationLanguageRequirements["ambiguous"];
  conflicts: EducationLanguageRequirements["conflicts"];
  unknown: { field: "description"; reason: "no_data" }[];
}

export type EducationLanguageNormalizationInput = {
  /** The raw description the extraction reads. */
  description?: string | null;
  descriptionRef?: string | null;
  source?: string | null;
  sourceRowId?: string | number | null;
} & Record<string, unknown>;

export function normalizeEducationLanguageRequirements(
  input: EducationLanguageNormalizationInput
): NormalizedEducationLanguageRequirements {
  const hasDescription = typeof input.description === "string" && input.description.trim() !== "";
  const x = extractEducationLanguageRequirements(hasDescription ? input.description : null);
  const stated =
    x.educationStatus === "stated" ||
    x.languageStatus === "stated" ||
    x.education.length > 0 ||
    x.languages.length > 0 ||
    x.ambiguous.length > 0;
  return {
    contractVersion,
    extractorVersion: x.extractorVersion,
    source:
      input.source != null || input.sourceRowId != null
        ? { source: input.source ?? null, sourceRowId: input.sourceRowId ?? null }
        : null,
    descriptionRef: input.descriptionRef ?? null,
    status: !hasDescription ? "no_data" : stated ? "extracted" : "not_stated",
    education: x.education,
    languages: x.languages,
    ambiguous: x.ambiguous,
    conflicts: x.conflicts,
    unknown: hasDescription ? [] : [{ field: "description", reason: "no_data" }],
  };
}
