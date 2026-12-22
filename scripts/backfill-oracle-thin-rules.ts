/**
 * The decisions the oracle thin pass makes, in one place with no database and no network, so they can be asserted
 * without spawning anything.
 *
 * Two of them matter enough to be separate from the loop that uses them:
 *   * which rows are in the pass at all - stored text of 1-59 characters, the class the census counts and the drain
 *     skips because it only fills empty rows;
 *   * what may be written - a real body over that junk, and nothing else. This is the one place in the corpus where
 *     existing text is replaced, so the rule is a function rather than a condition inside a write site.
 */
import { DESCRIPTION_STUB_FLOOR, isStubDescription } from './adapters/descriptionFetch';

/** The upper bound of the thin class: the census's own `< 60` on the best of the two stored columns. */
export const THIN_MAX = 59;

const textLength = (text: string | null | undefined) => (text || '').trim().length;

/** True when the best stored text is 1-59 characters: counted as missing by the census, never selected by the drain. */
export function isThinRow(bestText: string | null | undefined): boolean {
  const length = textLength(bestText);
  return length >= 1 && length <= THIN_MAX;
}

/**
 * The only write this pass may make: a real body over thin text.
 *
 * A body under the floor is not a body. A row that already holds 60 characters or more is not this pass's business,
 * whatever the source returns - someone else's longer text is never replaced by ours. A row with no text at all
 * belongs to the drain, not here, and is refused so the two paths cannot both claim it.
 */
export function shouldReplace(storedText: string | null | undefined, body: string | null | undefined): boolean {
  const stored = textLength(storedText);
  const incoming = (body || '').trim();
  if (!isThinRow(storedText)) return false;
  if (incoming.length < DESCRIPTION_STUB_FLOOR) return false;
  if (isStubDescription(incoming)) return false;
  return stored >= 1 && stored <= THIN_MAX;
}

/**
 * Which class rows the fetch actually reached.
 *
 * A row the per-board detail cap never reached was not attempted, and that is a different fact from a row that came
 * back unchanged. On eofd-cx_1001 the difference is thousands of rows, so the two counts are kept apart everywhere
 * they are reported.
 */
export function classifyReach(thinIds: string[], returnedIds: string[]): { attempted: string[]; beyondCap: string[] } {
  const returned = new Set(returnedIds);
  const attempted: string[] = [];
  const beyondCap: string[] = [];
  for (const id of thinIds) {
    const suffix = id.slice(id.lastIndexOf('-') + 1);
    if (returned.has(id) || returned.has(suffix)) attempted.push(id);
    else beyondCap.push(id);
  }
  return { attempted, beyondCap };
}

/**
 * A board's prefix, from the source's own config.
 *
 * Oracle publishes `host.site.oraclecloud.com:SITE`, and its rows are keyed `<host>-<site>-<id>`. Every other source
 * keys its rows by the board name itself. Getting this wrong is silent: the DB read is a prefix match, so a wrong
 * prefix reads no rows and the pass reports a board with nothing in it.
 */
export function boardPrefixFor(type: string, target: string): string {
  const t = String(target || '');
  if (type.toLowerCase() === 'oracle') {
    const [host, site] = t.split(':');
    return `${(host || '').split('.')[0].toLowerCase()}-${(site || '').toLowerCase()}`;
  }
  // Case preserved on purpose. The DB read is a `like` on a 750k-row table, which needs the stored casing to use an
  // index; an `ilike` there is a full scan and Supabase cancels it with "statement timeout" (seen on the first
  // stratified dispatch, 22 Dec). smartrecruiters stores `BoschGroup:...`, so the config's own casing is the one
  // that matches.
  return t.trim();
}

/** Board ids compare case-insensitively, so a dispatch can use either casing. */
export function sameBoard(a: string, b: string): boolean {
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
}

/**
 * The board a stored source_job_id belongs to, for sources that use two separators.
 *
 * smartrecruiters has both `accorhotel-744000164016360` and `BoschGroup:744000167098589` in the corpus. Splitting on
 * a dash alone turns the second into the whole host name and matches nothing; a sample drawn with the wrong split is
 * a sample of one id format, not of the source. Returns null when the id carries neither separator, so a caller
 * refuses rather than guessing.
 */
export function boardOfJobId(sourceJobId: string): string | null {
  const id = String(sourceJobId || '');
  const cut = Math.max(id.lastIndexOf('-'), id.lastIndexOf(':'));
  if (cut <= 0) return null;
  return id.slice(0, cut).toLowerCase();
}
