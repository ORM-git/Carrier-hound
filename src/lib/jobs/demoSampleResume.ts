/**
 * src/lib/jobs/demoSampleResume.ts
 *
 * The guest demo's sample resume profile.
 *
 * Owner, 14 Dec: the demo's first step is the match score, and a guest has no resume, so the demo scores the jobs against a
 * fixed sample profile instead. The document is never shown to the guest - not the file, not its name, not its contents -
 * and nothing is written to the visitor's account: this is a constant beside the scorer, not a seed row and not a table.
 *
 * Two rules make it safe:
 *  1. It goes through the same scoreJobRecommendation the signed-in path uses, so a demo number is the same kind of number
 *     as a real one rather than a second formula that could drift.
 *  2. It is only ever passed in by the guest demo route (POST /api/jobs/demo/session). The signed-in feed never reads it, so
 *     it cannot become a way to get a score without a resume.
 *
 * The number a visitor sees is the honest score of THIS sample against the jobs on screen - not a tuned showcase. If the
 * minted category is far from the sample's field the scores will be low, which is the real answer for that pairing; pick a
 * category the sample fits, or add a second fixture here, rather than widening the sample until it matches everything.
 */

import type { OnboardingAnswers, ResumeRankingSignals } from "./recommendations";

/** A mid-level marketing generalist with digital and analytics skills. No name, no contact details, no employer names. */
export const DEMO_SAMPLE_RESUME: ResumeRankingSignals = {
  jobTitles: ["Marketing Executive", "Digital Marketing Specialist"],
  preferredRoles: ["Marketing Executive"],
  skills: [
    "SEO",
    "Google Analytics",
    "Content Marketing",
    "Email Marketing",
    "Social Media Marketing",
    "Paid Ads",
    "Copywriting",
    "HubSpot",
    "Excel",
    "Campaign Management",
  ],
  yearsOfExperience: 4,
};

/**
 * The answers the demo route scores with: the sample profile and nothing else. The preferences are empty on purpose - the
 * score no longer reads them, and filling them in would suggest to a future reader that the demo number depended on them.
 */
export function demoSampleAnswers(): OnboardingAnswers {
  return { resumeProfile: DEMO_SAMPLE_RESUME };
}

/** True when these answers came from the demo fixture rather than from a real reader. */
export function isDemoSampleAnswers(answers: OnboardingAnswers | null | undefined): boolean {
  return Boolean(answers && answers.resumeProfile === DEMO_SAMPLE_RESUME);
}
