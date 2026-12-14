/**
 * The Industry part of the match panel: does the employer's sector match the industries this reader chose?
 *
 * Named "Industry match", not "Industry Experience". The input is the reader's SELECTED industries (the same list
 * the Industry filter saves), not their employment history, so calling it experience would put a real number under
 * a name that describes something else - the failure this codebase keeps producing (the four-bucket company type
 * was printed as "Industry" for months). JobRight's third bar is "Industry Experience" because they read the
 * reader's past employers; we do not hold that yet, so the label says what the number actually measures.
 *
 * The evidence is binary and the number is therefore 100 or 0, never a percentage between them:
 *   100 - the company's industry is one the reader targets
 *     0 - the company has a known industry and it is not one of them
 *  null - unknown, never 0: either the company has no industry (most rows today) or the reader chose none. A 0
 *         would claim the sector is wrong when the truth is that nobody recorded it.
 *
 * Shown beside the score, not folded into it: renormalising the total over the parts that exist would move every
 * number on the site, which is the owner's decision rather than a side effect of adding a part.
 */

import { INDUSTRY_LABELS, isIndustryId, normalizeIndustryIds, type IndustryId } from "@/lib/companies/industryTaxonomy";

export type IndustryVerdict = "match" | "different" | "unknown";

export interface IndustryFit {
  verdict: IndustryVerdict;
  /** The company's industry as the row carries it, or null when the row has none. */
  industry: IndustryId | null;
  /** The reader-facing label for that sector, or null. */
  label: string | null;
  /** 100 for a match, 0 for a different sector, null when unknown. Never a number without evidence. */
  score: number | null;
  /** What the number was measured against, for the bar's own sentence. Never a guess. */
  basis: "selected-industries" | "none";
}

export function industryFit(
  companyIndustry: string | null | undefined,
  selectedIndustries: readonly string[] | null | undefined
): IndustryFit {
  const industry = isIndustryId(companyIndustry) ? (companyIndustry as IndustryId) : null;
  const label = industry ? INDUSTRY_LABELS[industry] : null;
  const targets = normalizeIndustryIds(selectedIndustries ?? []);
  if (!industry || targets.length === 0) {
    return { verdict: "unknown", industry, label, score: null, basis: targets.length ? "selected-industries" : "none" };
  }
  const match = targets.includes(industry);
  return { verdict: match ? "match" : "different", industry, label, score: match ? 100 : 0, basis: "selected-industries" };
}
