/**
 * Company classification repair for the ingest (row 44).
 *
 * Row 44: "about 26,000 jobs are unreachable by an Industry include." Two different gaps produce that number and
 * this module only touches the one it can honestly fix:
 *
 *   1. a job with no company_id at all - the classifier never sees it, and no amount of classification brings it
 *      back. That gap is counted and reported, never papered over.
 *   2. a job whose company row exists but carries no industry (or no category) - because the ingest never wrote
 *      one. scripts/ingest.ts used to write `category` only when it INSERTED a company, and never wrote industry
 *      at all: that column is filled by scripts/backfill-company-industry.ts, a pass somebody has to run. Every
 *      company discovered since the last pass, and every company the other writers created, stayed uncategorised.
 *      The Industry include can never match those rows (documented rule: a company with no known industry never
 *      matches an include and is always kept by an exclude), so they are invisible to the filter.
 *
 * The repair is a fill, not a reclassification: it writes a field only when the stored value is null, so it can
 * never overwrite a curated answer or fight row 43's reclassify pass. It writes only confident answers - the same
 * honesty rule the industry backfill keeps - and a company the classifier cannot answer stays null.
 *
 * Pure planning lives here so it can be tested without a database; scripts/ingest.ts owns the reads and writes.
 */

import { classifyCompanyIndustry } from "./industryClassifier";
import { detectCompanyCategory } from "@/lib/jobs/highVolumeEnrichment";

export interface CompanyClassificationFacts {
  id: string;
  name: string | null;
  slug?: string | null;
  domain?: string | null;
  category?: string | null;
  industry?: string | null;
}

export interface CompanyClassificationPatch {
  id: string;
  /** Only present when the stored category is null and the classifier names one. */
  category?: string;
  /** Only present when the stored industry is null and the classifier is confident. */
  industry?: string;
  industry_source?: "rules";
  industry_confidence?: "high" | "medium";
  industry_matched_term?: string | null;
}

/**
 * What to write for one company, or null when there is nothing to write.
 *
 * `industryColumns` is false until the ingest's probe has confirmed the industry columns exist in this database:
 * the column was created in production outside the migrations, so selecting or writing it on an older database
 * must be skipped rather than fail the run.
 */
export function planCompanyClassification(
  row: CompanyClassificationFacts,
  opts: { industryColumns: boolean }
): CompanyClassificationPatch | null {
  if (!row?.id) return null;
  const patch: CompanyClassificationPatch = { id: row.id };

  if (!row.category) {
    const category = detectCompanyCategory(row.name, row.slug ?? null, row.domain ?? null, null);
    if (category) patch.category = category;
  }

  if (opts.industryColumns && !row.industry) {
    const answer = classifyCompanyIndustry({ name: row.name, domain: row.domain ?? null });
    if (answer.industry && answer.confidence) {
      patch.industry = answer.industry;
      patch.industry_source = "rules";
      patch.industry_confidence = answer.confidence;
      patch.industry_matched_term = answer.matchedTerm;
    }
  }

  return Object.keys(patch).length > 1 ? patch : null;
}

/** A row counts as needing the repair when either classified field is missing. */
export function companyNeedsClassification(row: CompanyClassificationFacts): boolean {
  return Boolean(row?.id) && (!row.category || !row.industry);
}
