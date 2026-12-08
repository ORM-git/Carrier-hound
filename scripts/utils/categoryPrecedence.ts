import { detectCategory } from './sanitizer';
import { classifyOccupation, OCCUPATION_FLAG } from '../../src/lib/jobs/occupationClassifier';

/**
 * Row 15 (owner decision for #1146, 4 Dec: YES): a job's own title category wins over the employer-level
 * `source.category`. Applied once in ingestion (the shared layer) instead of in 25 adapters, four of which belong to
 * open scraper PR #997. Behind OCCUPATION_CLASSIFIER_ENABLED (strict "true"); OFF returns the adapter's value.
 * - Only when the source config sets a category AND the adapter returned exactly it (the `source.category ||` branch).
 * - The title wins when it states a category: a detectCategory branch other than its "engineering"/"other" fallbacks, or an
 *   engineering title per the occupation classifier. Otherwise the source category is kept (nothing is invented).
 * No source config in the repo sets `category` today (checked 4 Dec), so this changes no current row.
 */
export function titleWinsCategory(
  title: string | null | undefined,
  adapterCategory: string | null | undefined,
  sourceCategory: string | null | undefined,
  flag: string | undefined = process.env[OCCUPATION_FLAG],
): string | null | undefined {
  if (flag !== 'true' || !sourceCategory || adapterCategory !== sourceCategory || !title) return adapterCategory;
  const fromTitle = detectCategory(title);
  // 'other' is detectCategory's neutral fallback (v2g): like the old engineering fallback it states nothing, so the source category stays.
  if (fromTitle !== 'engineering' && fromTitle !== 'other') return fromTitle;
  return classifyOccupation({ title }).occupationCode === 'software' ? 'engineering' : sourceCategory;
}
