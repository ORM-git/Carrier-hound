/**
 * An absent country code must not destroy a stored one (owner, 29 Dec 2026).
 *
 * Both scheduled ingest paths rebuild every row from the fetch and write it back whole. A fetch that cannot place the
 * posting sends `country_code: null`, and the update path wrote that null over the code the row already held - so any
 * backfill was undone by the next run that re-read the posting, and a code an earlier fetch did resolve was lost the
 * first time a later fetch did not. 96,217 active rows held no code when this was measured.
 *
 * The rule, and nothing wider:
 *  - an incoming NULL, empty or whitespace-only code never replaces a stored non-blank one;
 *  - an incoming code always replaces the stored one, including a different code (a board that corrects itself);
 *  - nothing else about the row changes.
 *
 * Applied before the change comparison as well as before the write, so a row whose only difference was the missing
 * code compares as unchanged and is not written at all. The Python lane has the same rule (engine.py,
 * keep_stored_country_code); the two are pinned by the same cells.
 */
export function isAbsentCountryCode(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

export function keepStoredCountryCode<T extends Record<string, any>>(
  item: T,
  stored: Record<string, unknown> | null | undefined,
): T {
  if (!item || !stored || !('country_code' in item)) return item;
  if (!isAbsentCountryCode(item.country_code)) return item;
  const kept = stored.country_code;
  if (isAbsentCountryCode(kept)) return item;
  return { ...item, country_code: kept };
}
