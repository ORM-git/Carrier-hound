/**
 * What the Jobs filter controls show as pre-selected from the saved (onboarding) preferences.
 *
 * Display only. The Recommended feed already uses the saved row to RANK (and, for country, widen to
 * remote/worldwide); these values are never sent as hard filters, never counted as active filters and never
 * listed as removable filter pills. Only controls whose saved value has the same vocabulary are covered:
 * job type, work model (multi-value kept in full), country, and date posted.
 *
 * Date posted is here because it is NOT display-only: service.ts:753 sends the STRICTER of the bar's choice and
 * the saved window, so a saved "Past 3 days" filters the feed while the bar's control reads "Any time" and the
 * saved note named nothing. A filter the reader cannot see is the row-120 shape; naming it in the note and the
 * panel removes the lie without changing what the feed does. Whether the bar's "Any time" should also be able to
 * clear it is a separate product question and is not decided here.
 */
import type { UserPreferences } from "@/lib/auth/types";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import { normalizeWorkModels, parseDatePosted, workModelsFromLegacy } from "./feedConstraints";

export interface SavedControlDisplay {
  countryCode?: string;
  jobType?: string;
  workModel?: string;
  /** The canonical window ("24h" | "3d" | "7d" | "30d") the saved row applies to the request. */
  datePosted?: string;
}

export type SavedControlKey = keyof SavedControlDisplay;
export const SAVED_CONTROL_KEYS: SavedControlKey[] = ["countryCode", "jobType", "workModel", "datePosted"];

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
  // Only a window the request would actually apply: parseDatePosted returns null for "any"/"all"/unknown, which is
  // exactly the case where the saved row adds no filter and the note must stay silent.
  const window = parseDatePosted(prefs.datePosted);
  if (window) out.datePosted = window;
  return out;
}

const MODEL_LABEL: Record<string, string> = { remote: "Remote", hybrid: "Hybrid", onsite: "On-site", "on-site": "On-site" };
const DATE_LABEL: Record<string, string> = { "24h": "Past 24 hours", "3d": "Past 3 days", "7d": "Past week", "30d": "Past month" };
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
    d.datePosted ? `Date posted ${DATE_LABEL[d.datePosted] || d.datePosted}` : "",
  ].filter(Boolean).join(", ");
}
