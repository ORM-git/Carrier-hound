/**
 * A degraded answer to a filtered feed request is a "no matches" answer, not a broken page.
 *
 * The feed turns any answer it reads as degraded into the "Couldn't load jobs" block with a Retry that cannot
 * recover, because the condition is not transient: the server answered, it just could not honour the filter. A
 * company filter on a non-Pro session did exactly that (reported 10 Dec). The block is right for a request that
 * failed with no filters; with filters it tells the reader the directory is down when what happened is that nothing
 * matched.
 *
 * Rows we already hold always render: a degraded answer that still carries rows is a real list.
 */
const FILTER_KEYS = [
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
  "sourceType",
  "company",
  "includedCompanies",
  "excludedCompanies",
  "excludedTitles",
  "requiredYears",
  "yearsBands",
  "skills",
  "industries",
] as const;

function isSet(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  const s = String(value).trim().toLowerCase();
  return s !== "" && s !== "all" && s !== "any" && s !== "false";
}

/** Whether any filter in this request narrowed the feed at all. */
export function filterNarrowsFeed(params?: Record<string, unknown> | null): boolean {
  if (!params) return false;
  return FILTER_KEYS.some((key) => isSet(params[key]));
}

export function degradedAnswerBecomesEmpty(input: {
  isDegraded: boolean;
  rowCount: number;
  params?: Record<string, unknown> | null;
}): boolean {
  if (!input.isDegraded) return false;
  if (input.rowCount > 0) return false;
  return filterNarrowsFeed(input.params);
}
