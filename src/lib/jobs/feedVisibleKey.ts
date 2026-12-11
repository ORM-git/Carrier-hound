/**
 * The key that decides whether a feed re-attempt may take the rows off screen.
 *
 * A re-attempt happens for the same visible query whenever a preferences or candidate version lands late
 * (the query key carries those versions on purpose, so the feed refires). The rows may only be cleared when
 * what the reader is looking at has actually changed. That means this key must be built from the fields that
 * decide which rows come back, not from every field the page happens to hold.
 *
 * The bug this exists to prevent (11 Dec): the key carried salaryCurrency, which puts nothing in the request
 * unless a salary filter is set. The Pro test account carries USD with no salary filter, so a preferences
 * landing moved the key, cleared the rows and showed skeletons for a query that had not changed.
 *
 * Anything not listed here cannot clear the rows. Adding a filter means adding it here; a field that only
 * decorates the request (a version marker, a billing answer, a retry counter) must stay out.
 */
export type FeedKeyFields = {
  tab?: unknown;
  category?: unknown;
  search?: unknown;
  remoteOnly?: unknown;
  location?: unknown;
  level?: unknown;
  jobType?: unknown;
  countryCode?: unknown;
  workModel?: unknown;
  datePosted?: unknown;
  experience?: unknown;
  salaryMin?: unknown;
  salaryCurrency?: unknown;
  sourceType?: unknown;
  company?: unknown;
  excludedTitles?: unknown;
  includedCompanies?: unknown;
  excludedCompanies?: unknown;
  requiredYears?: unknown;
  sortBy?: unknown;
  /** Saved values the reader cleared on this visit: clearing a chip changes which rows come back. */
  clearedSaved?: unknown;
  savedFeedScope?: unknown;
  [key: string]: unknown;
};

/** The fields that can change which rows the feed returns, in a fixed order. */
export const FEED_MEMBERSHIP_FIELDS = [
  "tab",
  "category",
  "search",
  "remoteOnly",
  "location",
  "level",
  "jobType",
  "countryCode",
  "workModel",
  "datePosted",
  "experience",
  "salaryMin",
  "salaryCurrency",
  "sourceType",
  "company",
  "excludedTitles",
  "includedCompanies",
  "excludedCompanies",
  "requiredYears",
  "sortBy",
  "clearedSaved",
  "savedFeedScope",
] as const;

export function visibleFeedKey(fields: FeedKeyFields): string {
  const key: Record<string, unknown> = {};
  for (const name of FEED_MEMBERSHIP_FIELDS) {
    key[name] = fields[name] ?? null;
  }
  // A currency on its own selects nothing: the server reads the threshold in it. Without a threshold it is
  // a preference the reader cannot see in the feed, so it must not be able to clear the rows.
  if (!String(fields.salaryMin ?? "").trim()) key.salaryCurrency = null;
  return JSON.stringify(key);
}
