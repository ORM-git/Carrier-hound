/**
 * What a jobs read is, read off its select list rather than off the builder method that follows it.
 *
 * These fakes used to tell the reads apart by the method: `.eq("id", ...)` was the one open card's own mark read, and
 * anything else was the pool or the page's by-id read. Owner, 19 Dec 2026: the open rows became five, so the mark read
 * is issued as `.in("id", [...])` - the same method the page's by-id read uses - and four files' pinned query sequences
 * went red over a read that had not changed in number or purpose.
 *
 * The select list is the read's identity. Only the company-mark read asks for that list and nothing else, so it is the
 * thing to key on: changing how that read is issued (eq, in, or a single builder) leaves it labelled the same, and a
 * different read cannot borrow its name by accident.
 *
 * 21 Dec 2026: the read gained `apply_url` (an open row's card offered to apply and then answered with the paywall), so
 * the list is imported from its own module rather than copied here. Copying it is what went red in five files over a
 * read that had not changed in number, purpose or cost - only in the columns it asks for.
 */
import { OPEN_ROW_HYDRATE_COLUMNS } from "@/lib/jobs/openRowHydrate";

export const COMPANY_MARK_SELECT = OPEN_ROW_HYDRATE_COLUMNS;

export function isCompanyMarkRead(select: unknown): boolean {
  return typeof select === "string" && select.replace(/\s+/g, " ").trim() === COMPANY_MARK_SELECT;
}
