/**
 * Saved searches: one named filter set a signed-in reader can re-apply in one click.
 *
 * The filter set is the SAME shape the filter UI and the feed query already use (`JobFilterValues` from
 * JobFilterBar), plus the keyword and the currency the salary floor was typed in. Nothing here invents a
 * second filter vocabulary: `recordFromState` writes every key of that shape, `readSavedSearch` reads it
 * back, and the page hands the result to the same `handleApplyAllFilters` a manual Apply uses.
 *
 * Forward compatibility rule (owner ask, 13 Dec): a stored record may carry a filter key this build does
 * not read - an older record from a build that had one more filter, or a newer record written by a build
 * that added one. Those keys are never dropped silently:
 *   - `readSavedSearch` returns them by name in `unsupportedKeys` and keeps their values verbatim in
 *     `unsupportedFilters`, so the page can tell the reader which part of the search it could not apply
 *     and a re-save of that record keeps them;
 *   - `recordFromState(state, unsupportedFilters)` writes them back unchanged.
 * The same rule applies to a KNOWN key whose stored value has the wrong type (a `level` that became an
 * array, a `requiredYears` that is not a years object): the value is kept and reported rather than read
 * as its default, because reading it as the default is exactly the silent drop this rule forbids.
 */
import type { JobFilterValues } from "@/components/jobs/JobFilterBar";
import { INHERIT_YEARS, normalizeExplicitYears, type ExplicitYears } from "@/lib/jobs/requiredYears";

/** Bumped only when the stored document's own shape changes, not when a filter is added. */
export const SAVED_SEARCH_VERSION = 1;

export const SAVED_SEARCH_NAME_MAX = 60;

/** Per-account cap. Enforced in the UI and in `createSavedSearch`; the table itself has no counter. */
export const SAVED_SEARCH_MAX_PER_USER = 20;

export interface SavedSearchState {
  /** The keyword, exactly as typed (the feed query's `search`). */
  search: string;
  /**
   * The currency the salary floor was typed in (the profile's salary currency at save time). The floor is
   * a bare number, so re-applying it under a different profile currency would read the same number as a
   * different amount; the page checks this before it applies `salaryMin`.
   */
  salaryCurrency: string | null;
  filters: JobFilterValues;
}

/** What a caller may hand in: the same shape, with a filter set that is allowed to be partial. */
export interface SavedSearchInput {
  search: string;
  salaryCurrency: string | null;
  filters: Partial<JobFilterValues>;
}

export interface SavedSearchRecord {
  version: number;
  search: string;
  salaryCurrency: string | null;
  /** `filters` of JobFilterValues, plus any stored key this build does not read. */
  filters: Record<string, unknown>;
}

export interface ParsedSavedSearch {
  state: SavedSearchState;
  /** Stored filter keys this build does not read, in stored order. */
  unsupportedKeys: string[];
  /** Those keys' stored values, verbatim, so a re-save keeps them. */
  unsupportedFilters: Record<string, unknown>;
}

const STRING_KEYS = [
  "countryCode",
  "location",
  "category",
  "level",
  "jobType",
  "workModel",
  "datePosted",
  "experience",
  "salaryMin",
  "sourceType",
  "company",
] as const;

const LIST_KEYS = ["excludedTitles", "includedCompanies", "excludedCompanies"] as const;

/** Every filter key this build reads. Anything else in a stored record is reported, not dropped. */
export const KNOWN_FILTER_KEYS: readonly string[] = [
  ...STRING_KEYS,
  ...LIST_KEYS,
  "requiredYears",
  "hidden",
  "sort",
];

const isStringArray = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((item) => typeof item === "string");

function readString(v: unknown): { ok: true; value: string } | { ok: false } {
  if (typeof v === "string") return { ok: true, value: v };
  // The drawer's salary box can hand a number through JobFilterValues["salaryMin"].
  if (typeof v === "number" && Number.isFinite(v)) return { ok: true, value: String(v) };
  return { ok: false };
}

function readYears(v: unknown): { ok: true; value: ExplicitYears } | { ok: false } {
  if (!v || typeof v !== "object") return { ok: false };
  const mode = (v as { mode?: unknown }).mode;
  if (mode !== "inherit" && mode !== "any" && mode !== "range") return { ok: false };
  return { ok: true, value: normalizeExplicitYears(v) };
}

/** Trim, collapse runs of whitespace, cap the length. Returns "" for input that is not a usable name. */
export function sanitizeSavedSearchName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, SAVED_SEARCH_NAME_MAX);
}

/**
 * The state as it will be stored: every known filter key present with a value of its own type. Absent
 * optional fields become their neutral value ("" / [] / inherit / false / "match"), which is what the feed
 * already does with them, so storing the neutral value is not a change of meaning.
 */
export function normalizeSavedSearchState(state: SavedSearchInput): SavedSearchState {
  const f = (state.filters ?? {}) as Partial<JobFilterValues>;
  const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : "");
  const list = (v: unknown) => (isStringArray(v) ? [...v] : []);
  return {
    search: typeof state.search === "string" ? state.search : "",
    salaryCurrency:
      typeof state.salaryCurrency === "string" && state.salaryCurrency.trim()
        ? state.salaryCurrency.trim().toUpperCase()
        : null,
    filters: {
      countryCode: str(f.countryCode),
      location: str(f.location),
      category: str(f.category),
      level: str(f.level),
      jobType: str(f.jobType),
      workModel: str(f.workModel),
      datePosted: str(f.datePosted),
      experience: str(f.experience),
      salaryMin: str(f.salaryMin),
      sourceType: str(f.sourceType),
      company: str(f.company),
      excludedTitles: list(f.excludedTitles),
      includedCompanies: list(f.includedCompanies),
      excludedCompanies: list(f.excludedCompanies),
      requiredYears: normalizeExplicitYears(f.requiredYears ?? INHERIT_YEARS),
      hidden: f.hidden === true,
      sort: f.sort === "newest" ? "newest" : "match",
    },
  };
}

/**
 * The stored document. `unsupportedFilters` are keys a previous record carried that this build does not
 * read: they are written back under their own names, and a known key always wins over a stored duplicate.
 */
export function recordFromState(
  state: SavedSearchInput,
  unsupportedFilters: Record<string, unknown> = {}
): SavedSearchRecord {
  const normalized = normalizeSavedSearchState(state);
  return {
    version: SAVED_SEARCH_VERSION,
    search: normalized.search,
    salaryCurrency: normalized.salaryCurrency,
    filters: { ...unsupportedFilters, ...(normalized.filters as unknown as Record<string, unknown>) },
  };
}

/**
 * Read a stored document. Never throws: a document that is not an object at all reads as the neutral
 * state, and every key it cannot read is reported in `unsupportedKeys`.
 */
export function readSavedSearch(raw: unknown): ParsedSavedSearch {
  const empty = normalizeSavedSearchState({ search: "", salaryCurrency: null, filters: {} });
  if (!raw || typeof raw !== "object") {
    return { state: empty, unsupportedKeys: [], unsupportedFilters: {} };
  }
  const doc = raw as { search?: unknown; salaryCurrency?: unknown; filters?: unknown };
  const stored = doc.filters && typeof doc.filters === "object" ? (doc.filters as Record<string, unknown>) : {};

  const filters: Record<string, unknown> = {};
  const unsupportedKeys: string[] = [];
  const unsupportedFilters: Record<string, unknown> = {};
  // A document whose `filters` is present but not an object would otherwise read as "no filters at all" and
  // re-apply as everything, which is the silent widening this module exists to prevent.
  if (doc.filters !== undefined && (doc.filters === null || typeof doc.filters !== "object")) {
    unsupportedKeys.push("filters");
    unsupportedFilters.filters = doc.filters;
  }

  for (const [key, value] of Object.entries(stored)) {
    let parsed: { ok: true; value: unknown } | { ok: false } = { ok: false };
    if ((STRING_KEYS as readonly string[]).includes(key)) parsed = readString(value);
    else if ((LIST_KEYS as readonly string[]).includes(key)) {
      parsed = isStringArray(value) ? { ok: true, value: [...value] } : { ok: false };
    } else if (key === "requiredYears") parsed = readYears(value);
    else if (key === "hidden") parsed = typeof value === "boolean" ? { ok: true, value } : { ok: false };
    else if (key === "sort") parsed = value === "match" || value === "newest" ? { ok: true, value } : { ok: false };
    else parsed = { ok: false };

    if (parsed.ok) filters[key] = parsed.value;
    else {
      unsupportedKeys.push(key);
      unsupportedFilters[key] = value;
    }
  }

  const state = normalizeSavedSearchState({
    search: typeof doc.search === "string" ? doc.search : "",
    salaryCurrency: typeof doc.salaryCurrency === "string" ? doc.salaryCurrency : null,
    filters: filters as unknown as Partial<JobFilterValues>,
  });
  return { state, unsupportedKeys, unsupportedFilters };
}

/**
 * The state a saved search applies under the reader's CURRENT salary currency.
 *
 * The salary floor is a bare number, so it only means what its own currency said at save time. Re-applying
 * "2500000" saved in INR under a USD profile would ask for $2.5M a year, silently. When the currency has
 * changed, the floor is left out and `currencyLeftOut` says so, so the page can tell the reader instead of
 * applying a threshold they never set.
 */
export function savedSearchForCurrency(
  state: SavedSearchInput,
  currentCurrency: string | null
): { state: SavedSearchState; currencyLeftOut: boolean } {
  const normalized = normalizeSavedSearchState(state);
  const current = typeof currentCurrency === "string" && currentCurrency.trim()
    ? currentCurrency.trim().toUpperCase()
    : null;
  const currencyLeftOut = Boolean(normalized.filters.salaryMin) && normalized.salaryCurrency !== current;
  if (!currencyLeftOut) return { state: normalized, currencyLeftOut: false };
  return { state: { ...normalized, filters: { ...normalized.filters, salaryMin: "" } }, currencyLeftOut: true };
}

/**
 * Whether a name is already used by one of `rows`, ignoring case and surrounding or repeated spaces. The
 * table's unique index is `(user_id, lower(btrim(name)))`, so this is the same rule the database enforces;
 * checking it first only turns a 23505 into a sentence the reader can act on.
 */
export function savedSearchNameTaken(rows: ReadonlyArray<{ name: string }>, candidate: string): boolean {
  const wanted = sanitizeSavedSearchName(candidate).toLowerCase();
  if (!wanted) return false;
  return rows.some((row) => sanitizeSavedSearchName(row.name).toLowerCase() === wanted);
}

/**
 * True when the current state is exactly the saved one: same keyword, same every filter value. Used to
 * mark the applied row and to let the empty state name the search instead of blaming "your filters".
 * Compared through the stored form so it cannot disagree with what a re-apply would produce.
 */
export function isSameSavedSearchState(a: SavedSearchInput, b: SavedSearchInput): boolean {
  return JSON.stringify(recordFromState(a).filters) === JSON.stringify(recordFromState(b).filters)
    && normalizeSavedSearchState(a).search === normalizeSavedSearchState(b).search;
}

/**
 * Whether the state has anything worth saving. Sort order and the "show hidden" toggle are view state, not
 * filters: a saved search of nothing but "newest first" would re-apply as "no filters".
 */
export function hasAnySavedSearchFilter(state: SavedSearchInput): boolean {
  const n = normalizeSavedSearchState(state);
  const f = n.filters;
  return Boolean(
    n.search.trim() ||
      f.countryCode ||
      f.location ||
      f.category ||
      f.level ||
      f.jobType ||
      f.workModel ||
      f.datePosted ||
      f.experience ||
      f.salaryMin ||
      f.sourceType ||
      f.company ||
      (f.excludedTitles && f.excludedTitles.length) ||
      (f.includedCompanies && f.includedCompanies.length) ||
      (f.excludedCompanies && f.excludedCompanies.length) ||
      (f.requiredYears && f.requiredYears.mode !== "inherit")
  );
}

/** A saved record's display name for an unsupported key, e.g. "visaSponsorship" -> "visa sponsorship". */
export function unsupportedFilterLabel(key: string): string {
  return key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .trim();
}
