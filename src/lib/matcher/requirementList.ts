// The requirement checklist: which of a posting's stated requirements the reader meets, item by item.
//
// Why it exists (owner, 12 Dec): a score the reader cannot check feels invented, however correct it is. Jobright's
// advantage is not their number, it is that a reader can see the requirements met and missed. This module is the one
// place that list is built, so the detail view and any future surface cannot disagree about what a tick means.
//
// Two honesty rules, both deliberate:
// - It describes THIS POSTING's requirements against the reader's resume. It never claims to explain why the row was
//   shown. A reader can currently land on a row outside the category they filtered by (a filter defect elsewhere), and
//   a checklist that implied "these are why we picked it" would be wrong on exactly those rows.
// - Absence is stated, never faked. No resume, no list. Free, no list and a line that says why. A posting with no
//   stated skills says so instead of showing an empty box.

export type RequirementState = "ready" | "locked" | "no-resume" | "no-requirements";

export interface RequirementItem {
  /** The requirement as the posting words it. */
  label: string;
  met: boolean;
}

export interface RequirementChecklist {
  state: RequirementState;
  items: RequirementItem[];
  met: number;
  total: number;
  /** One sentence for the reader, always true for the state above. */
  line: string;
}

/** How many requirements a reader can scan without the panel becoming a wall. */
export const REQUIREMENT_LIST_MAX = 8;

const norm = (s: string) => s.trim().toLowerCase();

export function requirementChecklist(input: {
  /** The posting's stated requirements (computeFitDiagnostics.jobRequiredSkills). */
  requiredSkills?: string[] | null;
  matchedSkills?: string[] | null;
  missingSkills?: string[] | null;
  hasConfirmedResume: boolean;
  isPro: boolean;
}): RequirementChecklist {
  const { requiredSkills, matchedSkills, missingSkills, hasConfirmedResume, isPro } = input;
  const required = (requiredSkills ?? []).map((s) => (typeof s === "string" ? s.trim() : "")).filter(Boolean);

  if (!isPro) {
    return { state: "locked", items: [], met: 0, total: required.length, line: "Requirement checklist is part of Pro." };
  }
  if (!hasConfirmedResume) {
    return { state: "no-resume", items: [], met: 0, total: required.length, line: "Add a resume to see which requirements you meet." };
  }
  if (required.length === 0) {
    return { state: "no-requirements", items: [], met: 0, total: 0, line: "This posting does not list specific skills." };
  }

  const met = new Set((matchedSkills ?? []).map(norm));
  const missing = new Set((missingSkills ?? []).map(norm));
  const seen = new Set<string>();
  const items: RequirementItem[] = [];
  for (const label of required) {
    const key = norm(label);
    if (seen.has(key)) continue;
    seen.add(key);
    // A requirement the diagnostics did not classify is not assumed met: it reads as one to check.
    items.push({ label, met: met.has(key) && !missing.has(key) });
    if (items.length >= REQUIREMENT_LIST_MAX) break;
  }
  const metCount = items.filter((i) => i.met).length;
  return {
    state: "ready",
    items,
    met: metCount,
    total: items.length,
    line: `${metCount} of ${items.length} listed requirements met`,
  };
}
