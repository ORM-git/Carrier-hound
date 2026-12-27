/**
 * src/lib/jobs/demoSampleResume.ts
 *
 * The guest demo's sample resume profiles.
 *
 * Owner, 14 Dec: the demo's first step is the match score, and a guest has no resume, so the demo scores the jobs on screen
 * against a fixed sample profile instead. The document is never shown to the guest - not the file, not its name, not its
 * contents - and nothing is written to the visitor's account: these are constants beside the scorer, not seed rows and not a
 * table.
 *
 * One profile per field, because the demo's first step is the guest picking a category: a single marketing profile would show
 * an honest but discouraging low score to a guest who picked Engineering. Each profile is a realistic mid-level person in its
 * own field, so its score against its own field is the honest score of a real profile. What these must never become is one
 * widened profile that matches everything - that would be tuning the demo number instead of showing a real one.
 *
 * Two rules make it safe:
 *  1. It goes through the same scoreJobRecommendation the signed-in path uses, so a demo number is the same kind of number as
 *     a real one rather than a second formula that could drift.
 *  2. It is only ever passed in by the guest demo route (POST /api/jobs/demo/session). The signed-in feed never reads it, so
 *     it cannot become a way to get a score without a resume.
 */

import type { OnboardingAnswers, ResumeRankingSignals } from "./recommendations";

/** A profile with a field's own titles and tools, at a mid level. No name, no contact details, no employer names. */
export interface DemoSampleProfile {
  /** The category families this profile answers for, in the ingestion's own vocabulary. */
  categories: readonly string[];
  profile: ResumeRankingSignals;
}

export const DEMO_SAMPLE_PROFILES: readonly DemoSampleProfile[] = [
  {
    categories: ["engineering", "software", "devops", "qa-testing", "mobile-dev", "cyber-security"],
    profile: {
      jobTitles: ["Software Engineer", "Backend Developer"],
      preferredRoles: ["Software Engineer"],
      skills: ["JavaScript", "TypeScript", "Node.js", "Python", "React", "SQL", "Git", "REST APIs", "Docker", "AWS"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["data", "ai", "data-analytics", "ai-ml"],
    profile: {
      jobTitles: ["Data Analyst", "Data Scientist"],
      preferredRoles: ["Data Analyst"],
      skills: ["SQL", "Python", "Pandas", "Tableau", "Excel", "Statistics", "Data Visualization", "Machine Learning", "ETL"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["marketing", "writing"],
    profile: {
      jobTitles: ["Marketing Executive", "Digital Marketing Specialist"],
      preferredRoles: ["Marketing Executive"],
      skills: ["SEO", "Google Analytics", "Content Marketing", "Email Marketing", "Social Media Marketing", "Paid Ads", "Copywriting", "HubSpot", "Campaign Management"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["sales", "retail"],
    profile: {
      jobTitles: ["Account Executive", "Sales Executive"],
      preferredRoles: ["Account Executive"],
      skills: ["B2B Sales", "CRM", "Salesforce", "Lead Generation", "Negotiation", "Account Management", "Cold Calling", "Pipeline Management"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["design"],
    profile: {
      jobTitles: ["Product Designer", "UI Designer"],
      preferredRoles: ["Product Designer"],
      skills: ["Figma", "User Research", "Wireframing", "Prototyping", "Interaction Design", "Design Systems", "Adobe Creative Suite", "Usability Testing"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["product", "program-management"],
    profile: {
      jobTitles: ["Product Manager", "Associate Product Manager"],
      preferredRoles: ["Product Manager"],
      skills: ["Roadmapping", "User Stories", "Agile", "Jira", "Stakeholder Management", "Product Analytics", "A/B Testing", "Prioritization"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["finance"],
    profile: {
      jobTitles: ["Financial Analyst", "Accounts Executive"],
      preferredRoles: ["Financial Analyst"],
      skills: ["Financial Modelling", "Excel", "Budgeting", "Forecasting", "Variance Analysis", "Accounting", "Power BI", "SAP"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["hr"],
    profile: {
      jobTitles: ["HR Executive", "Recruiter"],
      preferredRoles: ["HR Executive"],
      skills: ["Recruitment", "Onboarding", "HRIS", "Employee Relations", "Payroll", "Performance Management", "Interviewing"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["operations", "logistics", "construction-trades"],
    profile: {
      jobTitles: ["Operations Executive", "Operations Manager"],
      preferredRoles: ["Operations Executive"],
      skills: ["Process Improvement", "Supply Chain", "Inventory Management", "Vendor Management", "Excel", "SOPs", "Logistics"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["healthcare"],
    profile: {
      jobTitles: ["Healthcare Administrator", "Clinical Coordinator"],
      preferredRoles: ["Healthcare Administrator"],
      skills: ["Patient Care", "Medical Records", "Scheduling", "HIPAA", "Clinical Documentation", "Healthcare Administration"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["customer-support", "hospitality"],
    profile: {
      jobTitles: ["Customer Support Executive", "Customer Success Associate"],
      preferredRoles: ["Customer Support Executive"],
      skills: ["Customer Service", "Ticketing Systems", "Zendesk", "CRM", "Conflict Resolution", "Communication"],
      yearsOfExperience: 4,
    },
  },
  {
    categories: ["legal", "education", "construction-trades", "other"],
    profile: {
      jobTitles: ["Coordinator", "Executive"],
      preferredRoles: ["Coordinator"],
      skills: ["Communication", "Excel", "Documentation", "Scheduling", "Reporting", "Stakeholder Management"],
      yearsOfExperience: 4,
    },
  },
];

const BY_CATEGORY = new Map<string, ResumeRankingSignals>();
for (const entry of DEMO_SAMPLE_PROFILES) {
  for (const category of entry.categories) BY_CATEGORY.set(category, entry.profile);
}

/**
 * The last-resort profile: the general one, used for a category no fixture names.
 *
 * Keys are the values ingestion writes into jobs.category AND the canonical taxonomy slugs the UI uses (software,
 * mobile-dev, cyber-security, data-analytics, ai-ml, writing), so a caller may pass either without normalising first.
 */
export const DEMO_SAMPLE_RESUME: ResumeRankingSignals = DEMO_SAMPLE_PROFILES[DEMO_SAMPLE_PROFILES.length - 1].profile;

/** The sample profile for a category value, falling back to the general one rather than to nothing. */
export function sampleResumeForCategory(category?: string | null): ResumeRankingSignals {
  const key = (category || "").trim().toLowerCase();
  return BY_CATEGORY.get(key) ?? DEMO_SAMPLE_RESUME;
}

/**
 * The answers the demo route scores with: the sample profile for the category and nothing else. The preferences are empty
 * on purpose - the score no longer reads them, and filling them in would suggest to a future reader that the demo number
 * depended on them.
 */
export function demoSampleAnswers(category?: string | null): OnboardingAnswers {
  return { resumeProfile: sampleResumeForCategory(category) };
}

/** True when these answers came from a demo fixture rather than from a real reader. */
export function isDemoSampleAnswers(answers: OnboardingAnswers | null | undefined): boolean {
  if (!answers || !answers.resumeProfile) return false;
  return DEMO_SAMPLE_PROFILES.some((entry) => entry.profile === answers.resumeProfile);
}
