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
    (on(values.category) ? 1 : 0) +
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
