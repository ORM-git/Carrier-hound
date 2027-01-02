// Type definitions for Resume Parsing, Extracted Facts, and Candidate Profile

export interface WorkExperienceItem {
  id: string;
  company: string;
  role: string;
  startDate: string;
  endDate: string;
  location?: string;
  bullets: string[];
  needsReview?: boolean;
  /**
   * What to check, in the user's words, when the parser had to guess rather than read. Shown beside the review flag so
   * a wrong value is visible instead of looking confident (owner, 12 Dec).
   */
  reviewNote?: string;
  confidenceScore?: number;
}

export interface EducationItem {
  id: string;
  degree: string;
  institution: string;
  year: string;
  fieldOfStudy?: string;
  needsReview?: boolean;
}

export interface CandidateProfile {
  name: string;
  email: string;
  phone: string;
  location?: string;
  headline: string;
  summary: string;
  skills: string[];
  experience: WorkExperienceItem[];
  education: EducationItem[];
  certifications: string[];
  /**
   * The languages the resume's own Languages block names (row 183). Read from the text and nothing more: no screen
   * shows it and no column stores it, because the owner has not decided that yet.
   */
  languages?: string[];
  rawText?: string;
  confirmedAt?: string;
  updatedAt: string;
}

export interface ExtractedFact {
  id: string;
  category: "contact" | "skill" | "experience" | "education" | "certification";
  label: string;
  value: string;
  confidence: "high" | "needs_review";
  evidenceText?: string;
  details?: any;
}

export interface ParsedResumeResult {
  profile: CandidateProfile;
  facts: ExtractedFact[];
  parseStatus: "success" | "needs_review" | "error";
  unclearItemsCount: number;
}
