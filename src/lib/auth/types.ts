import type { DatePostedWindow, WorkModel } from "@/lib/preferences/feedConstraints";

export interface UserPreferences {
  roles: string[];
  categories: string[];
  experienceLevel?: "intern" | "entry" | "mid" | "senior" | "lead" | string;
  employmentTypes: string[]; // ['full-time', 'contract', 'internship']
  locations: string[];
  remotePreference: "remote" | "hybrid" | "onsite" | "any";
  workAuth?: string;
  country?: string;
  countryCode?: string;
  minSalary?: number;
  salaryCurrency?: string; // 'USD', 'INR', 'EUR', 'GBP'
  dailyDigestOptIn: boolean;
  onboardingCompleted: boolean;
  eligibilityFilter?: boolean;
  // Saved feed constraints (migration 20261125a). undefined = not read / not touched by a save,
  // so callers that do not know these fields never erase them.
  /** Multi-select work model; remotePreference stays the legacy single value derived from it. */
  workModels?: WorkModel[];
  datePosted?: DatePostedWindow | null;
  excludedTitles?: string[];
  includedCompanies?: string[];
  excludedCompanies?: string[];
  /** false when the constraint columns are not migrated yet: those controls are shown unavailable. */
  feedConstraintsAvailable?: boolean;
  /** Advanced saved filters (migration 20261126b). undefined = not read / not touched by a save. */
  requiredYearsMin?: number | null;
  requiredYearsMax?: number | null; // null = no upper bound
  preferredSkills?: string[];
  excludedSkills?: string[];
  /** Skills a job must list at least one of. A job with no skill data cannot match (stated in the control). */
  includedSkills?: string[];
  /** The four-bucket employer type (companies.category). Labelled "Company type" in the UI. */
  preferredCompanyTypes?: string[];
  excludedCompanyTypes?: string[];
  /** The sector axis (companies.industry): the 24 ids in src/lib/companies/industryTaxonomy.ts. */
  preferredIndustries?: string[];
  excludedIndustries?: string[];
  /** Owner 9 Dec exclusions (jsonb column preference_exclusions, migration drafted separately). undefined = not read / not touched by a save. */
  preferenceExclusions?: { excludeClearance?: boolean; excludeCitizenOnly?: boolean; roleTrack?: "ic" | "manager" | null; excludeStaffingAgencies?: boolean };
  /** false when the preference_exclusions column is not migrated yet: the exclusion controls are shown unavailable. */
  preferenceExclusionsAvailable?: boolean;
  /** false when the advanced columns are not migrated yet: those controls are shown unavailable. */
  advancedPreferencesAvailable?: boolean;
  updatedAt: string;
}

/**
 * Blank preferences for an account that has saved nothing yet. New users start
 * here: no roles, no experience level, no salary, no work authorization.
 * Never persisted on read; only an explicit save writes a row.
 */
export function emptyUserPreferences(): UserPreferences {
  return {
    roles: [],
    categories: [],
    employmentTypes: [],
    locations: [],
    remotePreference: "any",
    dailyDigestOptIn: false,
    onboardingCompleted: false,
    eligibilityFilter: true,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Legacy sample preferences. Do NOT seed these into the DB or use them as a
 * fallback for real users; kept only as a negative-control fixture in tests.
 */
export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  roles: ["Software Engineer", "Frontend Developer", "Full Stack Developer"],
  categories: ["engineering", "tech"],
  experienceLevel: "mid",
  employmentTypes: ["full-time"],
  locations: ["Remote / Global"],
  remotePreference: "remote",
  workAuth: "Authorized",
  minSalary: 80000,
  salaryCurrency: "USD",
  dailyDigestOptIn: false,
  onboardingCompleted: false,
  eligibilityFilter: true,
  updatedAt: new Date().toISOString(),
};
