import { JOB_FUNCTION_LIST_SEPARATOR, parseJobFunctionNames } from "@/lib/jobs/jobFunctionFilterV3";

type JobFunctionPick = { jobFunctionPill?: string | null; jobFunctionSection?: string | null; jobFunctionCategory?: string | null };
type JobFunctionPatch = { jobFunctionPill: string; jobFunctionSection?: string; jobFunctionCategory?: string };

/**
 * The active-filter chips for a job-function pick (26 Dec 2026): one per picked role, named by the role, never the
 * packed URL value. A pick with no role (a section or a category alone) is one chip named by the most specific level,
 * as before. Each chip's `remove` is the change its x makes: drop that role and keep the others, or clear the pick at
 * every level when it is the last one.
 */
export function jobFunctionChips(pick: JobFunctionPick): Array<{ label: string; remove: JobFunctionPatch }> {
  const clearAll: JobFunctionPatch = { jobFunctionCategory: "", jobFunctionSection: "", jobFunctionPill: "" };
  const pills = parseJobFunctionNames(pick.jobFunctionPill ?? "");
  if (pills.length > 0) {
    return pills.map((label, index) => {
      const rest = pills.filter((_, i) => i !== index);
      return { label, remove: rest.length > 0 ? { jobFunctionPill: rest.join(JOB_FUNCTION_LIST_SEPARATOR) } : clearAll };
    });
  }
  const label = (pick.jobFunctionSection || pick.jobFunctionCategory || "").trim();
  return label ? [{ label, remove: clearAll }] : [];
}
