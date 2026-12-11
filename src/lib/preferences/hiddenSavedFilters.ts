/**
 * The saved filters that narrow the feed and have no browse control of their own.
 *
 * These are profile settings, not browse-time filters: excluded skills, preferred/excluded industries, and the
 * clearance / citizen-only / role-track / staffing exclusions. Turning them into chips would invite people to toggle a
 * setting they set deliberately, so the Jobs page names them in one line instead and opens the preferences editor.
 *
 * The list is computed with the SAME gates the feed applies (owner flag, personalized feed, advanced preferences), so
 * a filter that is stored but not being sent is never counted. A row that claims three filters when one is inactive
 * is worse than no row: it teaches the reader to distrust the number.
 */
import type { UserPreferences } from "@/lib/auth/types";
import { normalizeIndustryList } from "@/lib/preferences/advancedFilters";
import { normalizeSkillList } from "@/lib/jobs/skillKey";

export interface HiddenSavedFilter {
  /** Stable id for tests and analytics. */
  id: string;
  /** Reader-facing label, lower case so it reads inside a sentence. */
  label: string;
}

export interface HiddenSavedFilterOptions {
  /** NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS, the owner gate the feed itself reads. */
  enforced: boolean;
  /** True only on the personalized feed (Recommended tab / match sort), which is where the feed sends them. */
  personalized: boolean;
}

export function hiddenSavedFilters(
  prefs: UserPreferences | null | undefined,
  opts: HiddenSavedFilterOptions
): HiddenSavedFilter[] {
  if (!prefs || !opts.enforced || !opts.personalized) return [];
  if (prefs.advancedPreferencesAvailable === false) return [];
  const out: HiddenSavedFilter[] = [];
  // Normalised the same way the request normalises them: a value the feed would drop is not counted here either.
  if (normalizeSkillList(prefs.excludedSkills).length) out.push({ id: "excludedSkills", label: "excluded skills" });
  if (normalizeIndustryList(prefs.preferredIndustries).length) out.push({ id: "industriesInclude", label: "preferred industries" });
  if (normalizeIndustryList(prefs.excludedIndustries).length) out.push({ id: "industriesExclude", label: "excluded industries" });
  const ex = prefs.preferenceExclusions ?? {};
  if (ex.excludeClearance) out.push({ id: "clearance", label: "clearance requirements" });
  if (ex.excludeCitizenOnly) out.push({ id: "citizenOnly", label: "citizen-only roles" });
  if (ex.roleTrack === "ic" || ex.roleTrack === "manager") out.push({ id: "roleTrack", label: "role track" });
  if (ex.excludeStaffingAgencies) out.push({ id: "staffing", label: "staffing agencies" });
  return out;
}

/** One sentence naming them, for the row that opens the preferences editor. */
export function hiddenSavedSummary(filters: HiddenSavedFilter[]): string {
  if (!filters.length) return "";
  const labels = filters.map((f) => f.label);
  const list = labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
  return `${filters.length} saved ${filters.length === 1 ? "filter is" : "filters are"} narrowing this feed: ${list}`;
}
