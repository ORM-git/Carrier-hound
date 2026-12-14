/**
 * Saved feed constraints: the part of UserPreferences the Preferences sheet adds beyond the
 * original contract, and the ONE place that turns them into query predicates.
 *
 * Semantics (shared by /api/jobs/recommended, /api/jobs/search and the client that sends them):
 * - Each dimension is AND-ed with every other active filter.
 * - excludedTitles: a job is hidden when its title contains ANY entry (case-insensitive, literal).
 * - includedCompanies: OR inside the list; a job's company must equal one entry (case-insensitive, literal).
 * - excludedCompanies: a job is hidden when its company equals ANY entry. Include and exclude are both
 *   applied (AND), so a name in both lists is excluded and the inclusion list still limits the feed:
 *   include {Acme} + exclude {Acme} is an empty result, never "all employers".
 * - All matching is literal: every user character (quote, comma, %, _, parentheses, backslash, ...)
 *   means itself. Values travel as escaped case-insensitive regexes in plain PostgREST filters
 *   (`imatch`), never inside an `or=(...)` logic tree, so no value can change the filter structure.
 * - datePosted: posted_at >= now - window. A job without a source posting date (posted_at NULL,
 *   see #761) never matches an active window: unknown is not "new".
 * Policy gate: applying SAVED constraints to the feed is an owner decision (existing saved preferences
 * only rank). Until NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS=true, the client sends none of them;
 * they are stored and shown as "not applied". When enabled, they go only with the personalized feed
 * (Recommended tab / match sort). Browsing filters stay separate.
 */

/** Whether saved title/company/date constraints are applied to the feed (owner decision; default off). */
export function savedFeedConstraintsEnforced(
  env: Record<string, string | undefined> = { NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS: process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS }
): boolean {
  return env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS === "true";
}

/**
 * Owner gate as the SERVER sees it: a Cloudflare binding wins over process.env (same precedence as getRuntimeEnv).
 * The feed routes, the loaders and the capability endpoint all use this one reading.
 */
export function savedFeedConstraintsEnforcedFor(cfEnv?: Record<string, any> | null): boolean {
  const key = "NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS";
  const bound = cfEnv && typeof cfEnv[key] === "string" && cfEnv[key].trim() ? cfEnv[key].trim() : undefined;
  return savedFeedConstraintsEnforced({ [key]: bound ?? (typeof process !== "undefined" ? process.env[key] : undefined) });
}

export const DATE_POSTED_WINDOWS = ["24h", "3d", "7d", "30d"] as const;
export type DatePostedWindow = (typeof DATE_POSTED_WINDOWS)[number];

const WINDOW_MS: Record<DatePostedWindow, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "3d": 3 * 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

/** Canonical window for a stored or URL value (also the older "past week" style labels), else null. */
export function parseDatePosted(value?: string | null): DatePostedWindow | null {
  const v = (value || "").trim().toLowerCase();
  if (!v || v === "all" || v === "any") return null;
  if ((DATE_POSTED_WINDOWS as readonly string[]).includes(v)) return v as DatePostedWindow;
  if (v.includes("24")) return "24h";
  if (v.includes("3")) return v.includes("30") ? "30d" : "3d";
  if (v.includes("7") || v.includes("week")) return "7d";
  if (v.includes("month")) return "30d";
  return null;
}

/** ISO cutoff for posted_at >= cutoff, or null when no window applies. */
export function datePostedCutoff(value?: string | null, now: number = Date.now()): string | null {
  const w = parseDatePosted(value);
  return w ? new Date(now - WINDOW_MS[w]).toISOString() : null;
}

/** The narrower of two windows (a saved preference and a browsing filter both apply: AND). */
export function stricterDatePosted(a?: string | null, b?: string | null): DatePostedWindow | null {
  const wa = parseDatePosted(a);
  const wb = parseDatePosted(b);
  if (!wa || !wb) return wa || wb;
  return WINDOW_MS[wa] <= WINDOW_MS[wb] ? wa : wb;
}

export const WORK_MODELS = ["onsite", "hybrid", "remote"] as const;
export type WorkModel = (typeof WORK_MODELS)[number];

/** Valid, de-duplicated work models in canonical order. */
export function normalizeWorkModels(values: unknown): WorkModel[] {
  const set = new Set(Array.isArray(values) ? values.map((v) => String(v).trim().toLowerCase()) : []);
  return WORK_MODELS.filter((m) => set.has(m));
}

/** Reading a legacy row: the single remote_preference becomes a one-item set; "any"/empty is none. */
export function workModelsFromLegacy(remotePreference?: string | null): WorkModel[] {
  return normalizeWorkModels([remotePreference]);
}

/** The legacy single value written alongside work_models: the one selection, otherwise "any" (never remote-only). */
export function legacyRemotePreference(models: readonly WorkModel[]): WorkModel | "any" {
  return models.length === 1 ? models[0] : "any";
}

export const MAX_LIST_ITEMS = 50;
const MAX_ITEM_LENGTH = 100;

/** Trimmed, whitespace-collapsed, case-insensitively de-duplicated (first spelling kept), capped list. */
export function normalizeTextList(values: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(values) ? values : []) {
    if (typeof raw !== "string") continue;
    const v = raw.replace(/\s+/g, " ").trim().slice(0, MAX_ITEM_LENGTH);
    const key = v.toLowerCase();
    if (!v || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= MAX_LIST_ITEMS) break;
  }
  return out;
}

export interface SavedFeedConstraints {
  excludedTitles: string[];
  includedCompanies: string[];
  excludedCompanies: string[];
  datePosted: DatePostedWindow | null;
}

/** Normalized constraints. Conflicts are kept: the query applies include AND exclude (exclusion wins). */
export function normalizeFeedConstraints(input: {
  excludedTitles?: unknown;
  includedCompanies?: unknown;
  excludedCompanies?: unknown;
  datePosted?: string | null;
} | null | undefined): SavedFeedConstraints {
  return {
    excludedTitles: normalizeTextList(input?.excludedTitles),
    includedCompanies: normalizeTextList(input?.includedCompanies),
    excludedCompanies: normalizeTextList(input?.excludedCompanies),
    datePosted: parseDatePosted(input?.datePosted),
  };
}

export function hasFeedConstraints(c: SavedFeedConstraints): boolean {
  return Boolean(c.excludedTitles.length || c.includedCompanies.length || c.excludedCompanies.length || c.datePosted);
}

export function companyConstraintsActive(c: SavedFeedConstraints): boolean {
  return Boolean(c.includedCompanies.length || c.excludedCompanies.length);
}

const PARAM = { excludeTitle: "excludeTitle", includeCompany: "includeCompany", excludeCompany: "excludeCompany" };

/** Adds the list constraints to request params (repeated keys, so names with commas survive). */
export function appendFeedConstraintParams(params: URLSearchParams, c: SavedFeedConstraints): void {
  c.excludedTitles.forEach((t) => params.append(PARAM.excludeTitle, t));
  c.includedCompanies.forEach((t) => params.append(PARAM.includeCompany, t));
  c.excludedCompanies.forEach((t) => params.append(PARAM.excludeCompany, t));
}

/** Server side: the list constraints from a request (date posted travels in the existing datePosted param). */
export function feedConstraintsFromParams(params: URLSearchParams): SavedFeedConstraints {
  return normalizeFeedConstraints({
    excludedTitles: params.getAll(PARAM.excludeTitle),
    includedCompanies: params.getAll(PARAM.includeCompany),
    excludedCompanies: params.getAll(PARAM.excludeCompany),
  });
}

// Postgres ARE: a backslash before a non-alphanumeric character makes it literal. Only ASCII
// punctuation/space is escaped (a backslash before a letter or digit would start an escape class);
// other characters, including non-ASCII letters, are not regex syntax and match themselves.
const literal = (s: string) => s.replace(/[\x20-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]/g, (c) => `\\${c}`);
const anyOf = (values: string[]) => `(${values.map(literal).join("|")})`;

interface FilterableQuery<Q> {
  not(column: string, operator: string, value: unknown): Q;
  filter(column: string, operator: string, value: unknown): Q;
}

/** Applies the list constraints to a jobs query (before ordering/pagination). Requires the `company` column. */
export function applyFeedConstraints<Q extends FilterableQuery<Q>>(query: Q, c: SavedFeedConstraints): Q {
  let q = query;
  if (c.excludedTitles.length) q = q.not("title", "imatch", anyOf(c.excludedTitles));
  if (c.includedCompanies.length) q = q.filter("company", "imatch", `^${anyOf(c.includedCompanies)}$`);
  if (c.excludedCompanies.length) q = q.not("company", "imatch", `^${anyOf(c.excludedCompanies)}$`);
  return q;
}

/** Client mirror of applyFeedConstraints + the date window, for tests and local predicates. */
export function matchesFeedConstraints(
  job: { title?: string | null; company?: string | null; postedAt?: string | null },
  c: SavedFeedConstraints,
  now: number = Date.now()
): boolean {
  const title = (job.title || "").toLowerCase();
  const company = (job.company || "").toLowerCase();
  if (c.excludedTitles.some((t) => title.includes(t.toLowerCase()))) return false;
  if (c.excludedCompanies.some((n) => company === n.toLowerCase())) return false;
  if (c.includedCompanies.length && !c.includedCompanies.some((n) => company === n.toLowerCase())) return false;
  const cutoff = datePostedCutoff(c.datePosted, now);
  if (cutoff) {
    if (!job.postedAt) return false;
    if (new Date(job.postedAt).getTime() < new Date(cutoff).getTime()) return false;
  }
  return true;
}

// --- Exclude companies by id ---------------------------------------------------------------------------------
// A name is what a reader types, but a name is not stable: "Acme, Inc." becomes "Acme Technologies" and the saved
// exclusion silently stops matching. The API therefore also accepts ids, which is what a saved list should carry.
// Names and ids are AND-ed like every other constraint; unknown is kept - a job with no company_id never matches an
// exclusion, so it stays visible (a NOT IN against NULL would otherwise drop every row without a company).
export const EXCLUDED_COMPANY_IDS_PARAM = "excludeCompanyIds";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ExcludedCompanyIdsParse = { ok: true; ids: string[] } | { ok: false };

/** ABSENT = no filter. PRESENT must be a strict JSON array of 0..50 UUIDs; anything else is a 400, never a widening. */
export function parseExcludedCompanyIds(params: URLSearchParams): ExcludedCompanyIdsParse {
  const raw = params.get(EXCLUDED_COMPANY_IDS_PARAM);
  if (raw === null) return { ok: true, ids: [] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ok: false };
  }
  if (!Array.isArray(parsed) || parsed.length > MAX_LIST_ITEMS) return { ok: false };
  const ids: string[] = [];
  for (const v of parsed) {
    if (typeof v !== "string" || !UUID.test(v)) return { ok: false };
    const id = v.toLowerCase();
    if (!ids.includes(id)) ids.push(id);
  }
  return { ok: true, ids };
}

/** The PostgREST or-expression: rows with no company, or a company that is not in the list. Exported for tests. */
export function excludedCompanyIdsExpression(ids: readonly string[]): string | null {
  const clean = ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase());
  if (!clean.length) return null;
  return `company_id.is.null,company_id.not.in.(${clean.join(",")})`;
}

export function applyExcludedCompanyIds<Q extends { or(expression: string): Q }>(query: Q, ids: readonly string[]): Q {
  const expr = excludedCompanyIdsExpression(ids);
  return expr ? query.or(expr) : query;
}
