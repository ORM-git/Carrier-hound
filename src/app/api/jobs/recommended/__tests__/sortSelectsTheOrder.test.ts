import { describe, expect, it } from "vitest";
import { feedDbPaging } from "@/lib/jobs/feedSort";

/**
 * The reader's own sort decides which order the feed is built in (26 Dec 2026).
 *
 * The menu offers "Most recent - Chronological date posted" and the API never read `sort`: `sort=newest`, `sort=match`
 * and no sort at all returned the same 50 ids in the same order (measured live on build 852d1cca870f, sha1
 * 832ea0a2c1d2 on all three). So "Most recent" re-ordered the page already in the browser, in front of a server that
 * answered one fixed order - a reader could be shown a card as the newest while the corpus held newer ones that the
 * ranked pool never reached.
 *
 * `newest` is the corpus order: posted_at DESC, id DESC, which is exactly the order the db-paged path already walks.
 * `match` keeps the ranked pool, whose order is verified correct and stable and is not touched by this change.
 */
describe("sort picks the order the feed is built in", () => {
  it("sends sort=newest to the DB-ordered path even with no filters and the flag off", () => {
    // The promise is the corpus order, so it cannot depend on a filter being set or on the paging flag being on:
    // a reader with no filters who asks for newest gets the newest rows in the corpus, not the newest of a pool.
    expect(feedDbPaging(false, false, "newest")).toBe(true);
    expect(feedDbPaging(true, false, "newest")).toBe(true);
  });

  it("leaves sort=match and no sort on the ranked pool when nothing else puts it on the DB path", () => {
    expect(feedDbPaging(false, false, "match")).toBe(false);
    expect(feedDbPaging(false, false, null)).toBe(false);
    // An unrecognised value is not a sort request; it must not silently move the reader to another order.
    expect(feedDbPaging(false, false, "newest-ish")).toBe(false);
  });

  it("keeps the existing rule for explicit filters, unchanged", () => {
    expect(feedDbPaging(true, true, null)).toBe(true);
    expect(feedDbPaging(false, true, null)).toBe(false);
  });
});
