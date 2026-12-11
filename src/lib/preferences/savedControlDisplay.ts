/**
 * What the Jobs filter controls show as pre-selected from the saved (onboarding) preferences.
 *
 * Display only, and one derivation for every width. The Recommended feed already uses the saved row to RANK
 * (and, for country, widen to remote/worldwide); these values are never sent as hard filters by being shown, and
 * they are not listed as removable filter pills until the reader clears one, which clears it for the visit only
 * (see the page's dismissedSaved). Only controls whose saved value has the same vocabulary are covered: job type,
 * work model (multi-value kept in full), country, level and the posting-date window. Roles and skills have no
 * matching control; they are counted in the "saved filters are narrowing this" line instead.
 */
import type { UserPreferences } from "@/lib/auth/types";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import { formatExperienceLevels, parseExperienceLevels } from "@/lib/jobs/experienceLevels";
import { parseDatePosted, normalizeWorkModels, workModelsFromLegacy } from "./feedConstraints";

export interface SavedControlDisplay {
  countryCode?: string;
  jobType?: string;
  workModel?: string;
  /** The saved Level filter. Applied to the feed as a title heuristic, so it is the one most worth showing. */
  level?: string;
  /** The saved posting-date window, AND-ed with any browsing window (the narrower one wins). */
  datePosted?: string;
  /** The saved minimum salary, sent on every signed-in feed request. Shown so it can be seen and cleared. */
  minSalary?: string;
}

export type SavedControlKey = keyof SavedControlDisplay;

export interface SavedListTerm {
  key: "excludedTitles" | "includedCompanies" | "excludedCompanies";
  value: string;
}

/**
 * The saved list terms the feed applies as NOT/ONLY title and company predicates. They are shown as dashed tags inside
 * the sheets (they are list fields, not bar controls), and clearing one is a one-off for the visit like any other.
 */
export function savedListTerms(prefs: UserPreferences | null | undefined): SavedListTerm[] {
  if (!prefs) return [];
  const out: SavedListTerm[] = [];
  const seen = new Set<string>();
  for (const key of ["excludedTitles", "includedCompanies", "excludedCompanies"] as const) {
    for (const raw of prefs[key] ?? []) {
      const value = String(raw ?? "").trim();
      if (!value) continue;
      const id = `${key}:${value.toLowerCase()}`;
      if (seen.has(id)) continue;
      seen.add(id);
      out.push({ key, value });
    }
  }
  return out;
}
export const SAVED_CONTROL_KEYS: SavedControlKey[] = [
  "countryCode",
  "jobType",
  "workModel",
  "level",
  "datePosted",
  "minSalary",
];

const JOB_TYPE_IDS = ["full-time", "contract", "part-time", "internship"];

export function savedControlDisplay(prefs: UserPreferences | null | undefined): SavedControlDisplay {
  if (!prefs) return {};
  const out: SavedControlDisplay = {};
  const types = (prefs.employmentTypes || []).map((t) => String(t).toLowerCase().trim()).filter((t, i, a) => JOB_TYPE_IDS.includes(t) && a.indexOf(t) === i);
  if (types.length) out.jobType = types.join(",");
  const models = prefs.workModels ? normalizeWorkModels(prefs.workModels) : workModelsFromLegacy(prefs.remotePreference);
  if (models.length) out.workModel = models.join(",");
  const code = (prefs.countryCode || "").toUpperCase();
  if (code && SUPPORTED_COUNTRIES.some((c: { code: string }) => c.code === code)) out.countryCode = code;
  const levels = parseExperienceLevels(prefs.experienceLevel);
  if (levels.length) out.level = formatExperienceLevels(levels);
  const window = parseDatePosted(prefs.datePosted);
  if (window) out.datePosted = window;
  const floor = Number(prefs.minSalary);
  if (Number.isFinite(floor) && floor > 0) out.minSalary = String(floor);
  return out;
}

const MODEL_LABEL: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site", "on-site": "On-site" };
const part = (csv: string | undefined, label: (v: string) => string) => {
  const items = (csv || "").split(",").filter(Boolean);
  return items.length ? `${label(items[0])}${items.length > 1 ? ` +${items.length - 1}` : ""}` : "";
};

/** One line naming the saved priorities that rank the Recommended feed ("" when none). Never a filter. */
export function savedPrioritiesSummary(d: SavedControlDisplay): string {
  return [
    d.countryCode ? `Country ${d.countryCode}` : "",
    part(d.jobType, (v) => v),
    part(d.workModel, (v) => MODEL_LABEL[v] || v),
    d.level ? `Level ${d.level}` : "",
    d.datePosted ? `Posted ${d.datePosted}` : "",
    d.minSalary ? `Min salary ${d.minSalary}` : "",
  ].filter(Boolean).join(", ");
}
