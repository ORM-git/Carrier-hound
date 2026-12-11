/**
 * The onboarding answers a recommended request is served with, from the request's own params plus the saved row.
 *
 * Extracted from the route so the rule that matters can be tested on its own: a saved value the reader cleared on
 * this visit ("clear" on a filter chip) must not come back from the saved row. The route reads the profile itself, so
 * without this a cleared floor or level would be re-applied and the chip would be a lie.
 */
import type { OnboardingAnswers } from "@/lib/jobs/recommendations";
import { afterCleared } from "@/lib/preferences/clearedSaved";

export interface RecommendedAnswerInputs {
  queryRoles: string;
  queryExperience: string;
  queryRemote: string;
  queryLocations: string;
  queryEmployment: string;
  queryMinSalary: string;
  querySalaryCurrency: string;
  queryCountry: string;
  queryCountryCode: string;
  clearedSaved: Set<string>;
  dbAnswers: OnboardingAnswers;
}

export function buildRecommendedAnswers(i: RecommendedAnswerInputs): OnboardingAnswers {
  const { clearedSaved, dbAnswers } = i;
  return {
    roles: i.queryRoles ? i.queryRoles.split(",").map((s) => s.trim()).filter(Boolean) : (dbAnswers.roles || []),
    experienceLevel: i.queryExperience ? i.queryExperience.trim() : afterCleared(dbAnswers.experienceLevel, clearedSaved, "level"),
    remotePreference: i.queryRemote ? i.queryRemote.trim() : (dbAnswers.remotePreference || null),
    locations: i.queryLocations ? i.queryLocations.split(",").map((s) => s.trim()).filter(Boolean) : (dbAnswers.locations || []),
    employmentTypes: i.queryEmployment ? i.queryEmployment.split(",").map((s) => s.trim()).filter(Boolean) : (dbAnswers.employmentTypes || []),
    categories: dbAnswers.categories || [],
    minSalary: i.queryMinSalary ? Number(i.queryMinSalary) : afterCleared(dbAnswers.minSalary, clearedSaved, "minSalary"),
    salaryCurrency: i.querySalaryCurrency || dbAnswers.salaryCurrency || "USD",
    country: i.queryCountry || dbAnswers.country || null,
    countryCode: i.queryCountryCode || afterCleared(dbAnswers.countryCode, clearedSaved, "countryCode"),
    resumeProfile: dbAnswers.resumeProfile ?? null,
    preferredSkills: dbAnswers.preferredSkills ?? [],
  };
}
