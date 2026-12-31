import { isRemoteAnywhereCode } from '@/lib/countries';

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
 *
 * One amendment (owner, 29 Dec 2026): an incoming XX never replaces a stored real code either. The resolver computes XX
 * for a label that names no one place ("Multiple Locations", "Location TBD", sanitizer.ts) as well as for one that says
 * remote, and XX is not empty, so without this a repaired code went back to XX on the next re-fetch of every posting
 * whose board still sends that label. No location at all resolves to null, which the rule above already keeps. The cost
 * is accepted on purpose: a posting that really moves from a city to worldwide-remote keeps its old code. One rare wrong
 * country beats one systematic wrong country on every repaired row. A stored NULL still takes an incoming XX, and a
 * stored XX is still replaced by any real code. TS only: the Python lane never computes XX.
 */
export function isAbsentCountryCode(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

export function keepStoredCountryCode<T extends Record<string, any>>(
  item: T,
  stored: Record<string, unknown> | null | undefined,
): T {
  if (!item || !stored || !('country_code' in item)) return item;
  const kept = stored.country_code;
  if (isAbsentCountryCode(kept)) return item;
  const incoming = item.country_code;
  const keep =
    isAbsentCountryCode(incoming) ||
    // XX over a stored real code is an absence too: see the amendment above.
    (isRemoteAnywhereCode(String(incoming)) && !isRemoteAnywhereCode(String(kept)));
  return keep ? { ...item, country_code: kept } : item;
}
