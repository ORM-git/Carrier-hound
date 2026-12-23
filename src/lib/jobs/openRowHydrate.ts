/**
 * The columns the recommended route reads for the rows it has already decided to open.
 *
 * A signed-in Free reader's page opens the first five rows of the category they asked for and masks the rest. The open
 * branch reads a row's employer, place and pay back from the row the pool query already holds; two fields are not in
 * the pool's own select list (`poolSelect.ts`), so they ride in this one primary-key read: the company mark and the
 * apply destination. The read is issued only when the page has an open row, and only for those ids - so a masked row
 * is never enriched, and no row that was not already open can gain identity from it.
 *
 * `apply_url` is still selected and no longer published (owner, 23 Dec 2026: a signed-in Free reader's Apply goes to
 * /pricing on every card, so the route blanks the field on every row it formats). It stays in the select because the
 * same one-row read carries the company mark, and narrowing the select to prove a field is unused would cost the read
 * that is actually needed. The card field it maps to is still `applyUrl`; what changed is who may receive it.
 *
 * `openRowHydrate.test.ts` pins this list to the fields the card reads from the row, and to the route's use of it.
 */
export const OPEN_ROW_HYDRATE_COLUMNS = "id, apply_url, companies(logo_url)";

/**
 * The card field each selected column feeds, for the row the page opened.
 *
 * Written as a mapping rather than a list so a column that is renamed here without the card's field being renamed
 * (or the other way round) fails the test instead of quietly serving an empty field.
 */
export const OPEN_ROW_CARD_FIELDS: Record<string, string> = {
  applyUrl: "apply_url",
  companyLogoUrl: "companies(logo_url)",
};
