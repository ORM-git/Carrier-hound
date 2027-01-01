/**
 * The reader's own sort, and which order it puts the feed in (26 Dec 2026).
 *
 * One thing puts a request on the DB-ordered path: the reader's sort. `newest` promises the corpus
 * order, posted_at DESC and id DESC, which is the order that path already walks. The ranked pool cannot keep that
 * promise - it is a relevance window re-ordered inside itself - and until this existed the API never read `sort` at
 * all: `sort=newest`, `sort=match` and no sort returned the same 50 ids in the same order (measured live on build
 * 852d1cca870f, sha1 832ea0a2c1d2 on all three). "Most recent" re-ordered the twenty-five rows already in the
 * browser, so a reader could be shown a card as the newest while the corpus held newer ones the pool never reached.
 *
 * `match` and no sort keep the ranked pool, whose order is verified correct and stable and is untouched here.
 */
export function feedDbPaging(sort: string | null): boolean {
  // The corpus order cannot depend on a filter being set: a reader who asked for newest asked for the newest rows, not
  // for the newest of a relevance window.
  return sort === "newest";
}
