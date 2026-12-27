/**
 * The Pro gate for the requirement tick-cross list, in one place the page can call.
 *
 * Owner report 13 Dec, reviewer finding on #2000: the checklist computation moved out of
 * JobDetailView into the page (the page owns the candidate profile, and the detail view must never
 * read candidate.skills), but the gate's coverage did not move with it - the component test was
 * repurposed to "the prop is respected", so deleting `!proFieldsVisible` below would have handed
 * every Free reader crosses with no test failing.
 *
 * So the gate is a function, tested directly with a full profile and a requirements list, which is
 * the shape the old mutation test used. The page keeps calling it where the profile lives.
 *
 * Why Pro only: a Free job response has skills stripped server-side, so a tick list built from an
 * empty job skills array would cross every requirement - a wall of gaps that reads as "you do not
 * qualify" for a reader who simply is not being shown the data.
 */
import type { RequirementCheck } from "./requirementChecklist";
import { buildRequirementChecklist } from "./requirementChecklist";
import { extendedDescriptionSections } from "@/lib/jobs/descriptionSections";
import { structuredDescriptionList } from "@/lib/jobs/descriptionSections";

/** Only what the checklist needs, so a LiveJob (which has no index signature) is assignable as-is. */
export type RequirementChecklistJob = {
  description?: string | null;
  skills?: string[] | null;
  requirements?: unknown;
};

export function computeDetailRequirementChecks(input: {
  shown: RequirementChecklistJob | null | undefined;
  proFieldsVisible: boolean;
  candidateSkills: readonly string[] | null | undefined;
}): RequirementCheck[] | null {
  const { shown, proFieldsVisible, candidateSkills } = input;
  // The gate. Delete any clause and a test in detailRequirementChecks.test.ts goes red.
  if (!shown || !proFieldsVisible || !candidateSkills?.length) return null;
  const sections = extendedDescriptionSections(shown.description);
  const explicit = structuredDescriptionList(shown.requirements);
  const requirements = explicit.length ? explicit : sections.requirements;
  if (!requirements?.length) return null;
  return buildRequirementChecklist(requirements, shown.skills ?? [], [...candidateSkills]);
}
