/**
 * One definition of "how many filters are applied", for every surface that shows the number.
 *
 * Audit, 13 Dec: the All Filters button read 1 while the drawer header read 2 for the same state. Each surface
 * counted for itself: the toolbar counted the filters set on this screen, and the drawer counted the values its
 * controls were seeded with - which include the reader's saved country. Two counts of one state is the defect;
 * the fix is one function and two callers.
 *
 * The rule: a filter group counts when the feed is actually applying it, whether the reader set it here or saved
 * it. Multi-select picks inside one group (three levels, two job types) still count once.
 */
export interface ActiveFilterValues {
  countryCode?: string;
  location?: string;
  category?: string;
  jobFunctionCategory?: string;
  level?: string;
  jobType?: string;
  workModel?: string;
  datePosted?: string;
  experience?: string;
  salaryMin?: string | number;
  sourceType?: string;
  company?: string;
  excludedTitles?: string[];
  includedCompanies?: string[];
  excludedCompanies?: string[];
  requiredYears?: { mode?: string } | null;
  hidden?: boolean;
}

/** "all" is the value both the bar and the route read as "no constraint", so it is not a filter. */
const on = (v: string | number | undefined) => Boolean(v !== undefined && v !== null && String(v).trim() && String(v).trim().toLowerCase() !== "all");
const anyOf = (v: string[] | undefined) => Boolean(v && v.length > 0);

export function activeFilterGroupCount(values: ActiveFilterValues, opts: { yearsOn?: boolean } = {}): number {
  const yearsOn = opts.yearsOn === true;
  return (
    (on(values.countryCode) ? 1 : 0) +
    (on(values.location) ? 1 : 0) +
    (on(values.category) || on(values.jobFunctionCategory) ? 1 : 0) +
    (on(values.level) ? 1 : 0) +
    (on(values.jobType) ? 1 : 0) +
    (on(values.workModel) ? 1 : 0) +
    (values.datePosted && values.datePosted !== "all" && values.datePosted !== "Any time" ? 1 : 0) +
    (values.experience && values.experience !== "all" && values.experience !== "All Experience" ? 1 : 0) +
    (on(values.salaryMin) ? 1 : 0) +
    (on(values.sourceType) ? 1 : 0) +
    (on(values.company) ? 1 : 0) +
    (anyOf(values.excludedTitles) ? 1 : 0) +
    (anyOf(values.includedCompanies) ? 1 : 0) +
    (anyOf(values.excludedCompanies) ? 1 : 0) +
    (yearsOn && values.requiredYears && values.requiredYears.mode !== "inherit" ? 1 : 0) +
    (values.hidden ? 1 : 0)
  );
}

/**
 * The filters the count above sees, named the way the empty state says them.
 *
 * Owner decision, 14 Dec: the empty state named "search keyword, work model, or level" and never salary, so a reader
 * whose list was emptied by a salary floor was told about three filters that were not the cause. This returns exactly
 * the groups activeFilterGroupCount counts, so a filter can never be named when it is not set, and cannot be set
 * without being nameable.
 */
export function activeFilterLabels(values: ActiveFilterValues, opts: { yearsOn?: boolean } = {}): string[] {
  const yearsOn = opts.yearsOn === true;
  const labels: string[] = [];
  if (on(values.category) || on(values.jobFunctionCategory)) labels.push("category");
  if (on(values.workModel)) labels.push("work model");
  if (on(values.location)) labels.push("location");
  if (on(values.countryCode)) labels.push("country");
  if (on(values.level)) labels.push("level");
  if (on(values.experience)) labels.push("experience");
  if (on(values.jobType)) labels.push("job type");
  if (on(values.salaryMin)) labels.push("minimum salary");
  if (values.datePosted && values.datePosted !== "all" && values.datePosted !== "Any time") labels.push("date posted");
  if (on(values.sourceType)) labels.push("source");
  if (on(values.company)) labels.push("company");
  if (anyOf(values.excludedTitles)) labels.push("excluded titles");
  if (anyOf(values.includedCompanies)) labels.push("included companies");
  if (anyOf(values.excludedCompanies)) labels.push("excluded companies");
  if (yearsOn && values.requiredYears && values.requiredYears.mode !== "inherit") labels.push("years of experience");
  if (values.hidden) labels.push("hidden jobs");
  return labels;
}

/**
 * The empty state's advice, naming every filter that is actually narrowing the list.
 *
 * `names` lets a group say what it was set to (17 Dec): "location" alone left a reader to work out which city had
 * emptied the list when the answer is right there in the chip. A named group reads "location (San Francisco)"; a group
 * with no name reads exactly as it did before.
 */
export function emptyStateAdvice(
  labels: readonly string[],
  opts: { names?: Record<string, string | null | undefined> } = {}
): string {
  const names = opts.names ?? {};
  const parts = labels
    .filter((label) => Boolean(label && label.trim()))
    .map((label) => {
      const name = String(names[label] ?? "").trim();
      return name ? `${label} (${name})` : label;
    });
  const tail = "to view more opportunities.";
  if (parts.length === 0) return `Try adjusting your filters ${tail}`;
  if (parts.length === 1) return `Try adjusting your ${parts[0]} filter ${tail}`;
  if (parts.length === 2) return `Try adjusting your ${parts[0]} or ${parts[1]} filters ${tail}`;
  return `Try adjusting your ${parts.slice(0, -1).join(", ")}, or ${parts[parts.length - 1]} filters ${tail}`;
}
