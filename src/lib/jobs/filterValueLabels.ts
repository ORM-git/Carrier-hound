/**
 * Display labels for stored filter values (filter bar buttons, Active chips, drawer chips,
 * side-panel summary). Display-only: stored ids and URL params stay the lowercase canonical
 * values; only what the user reads changes. Keep in sync with the option lists in
 * JobFilterBar / AllFiltersDrawer.
 */
export const JOB_TYPE_FILTER_LABELS: Record<string, string> = {
  "full-time": "Full-time",
  contract: "Contract",
  "part-time": "Part-time",
  internship: "Internship",
};

export const WORK_MODEL_FILTER_LABELS: Record<string, string> = {
  remote: "Remote anywhere",
  hybrid: "Hybrid",
  onsite: "Onsite",
};

export const DATE_POSTED_FILTER_LABELS: Record<string, string> = {
  "24h": "Past 24 hours",
  "3d": "Past 3 days",
  "7d": "Past week",
  "30d": "Past month",
};

export const SOURCE_TYPE_FILTER_LABELS: Record<string, string> = {
  ats: "Direct Portals",
  direct: "Employer Career Pages",
  aggregator: "Aggregated Feeds",
};

/** Label for one stored value; falls back to the raw value when no label is known. */
export function filterValueLabel(labels: Record<string, string>, raw: string): string {
  return labels[raw] ?? raw;
}

/** Labels for a comma-separated stored multi-value, joined for display. */
export function filterValuesLabel(labels: Record<string, string>, csv: string): string {
  return csv
    .split(",")
    .map((s) => filterValueLabel(labels, s.trim()))
    .filter(Boolean)
    .join(", ");
}
