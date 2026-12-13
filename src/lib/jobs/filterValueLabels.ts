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
  // The two chips, plus the three values they replaced so a saved filter or an old URL still reads as a label rather
  // than as a raw code.
  employer: "Employer",
  aggregators: "Aggregators",
  ats: "Employer",
  direct: "Employer",
  aggregator: "Aggregators",
};

/** Label for one stored value; falls back to the raw value when no label is known. */
export function filterValueLabel(labels: Record<string, string>, raw: string): string {
  // The value comes from a URL param or a stored row, so it is data, not a promise that it is a plain string. A
  // prototype key ("__proto__", "constructor") resolves through the prototype chain to an object, and a non-string
  // resolves to itself; either one rendered as a chip is a React child of the wrong type, which throws and takes the
  // page to its error boundary. Own keys only, and only a string ever comes back.
  if (typeof raw !== "string" || !raw) return "";
  return Object.prototype.hasOwnProperty.call(labels, raw) ? labels[raw] : raw;
}

/** Labels for a comma-separated stored multi-value, joined for display. */
export function filterValuesLabel(labels: Record<string, string>, csv: string): string {
  return csv
    .split(",")
    .map((s) => filterValueLabel(labels, s.trim()))
    .filter(Boolean)
    .join(", ");
}

/**
 * The salary floor as one label, so the filter bar and the Current filters panel cannot drift.
 * The stored floor carries the currency the user entered it in, so the symbol comes from that
 * currency rather than from a hardcoded dollar sign.
 */
export function salaryFloorLabel(value?: string | number | null, currency?: string | null): string {
  const amount = Number(value);
  if (!value || !Number.isFinite(amount) || amount <= 0) return "";
  const code = (currency || "USD").toUpperCase();
  let symbol = "$";
  try {
    const part = new Intl.NumberFormat("en-US", { style: "currency", currency: code })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    if (part) symbol = part.value;
  } catch {
    symbol = `${code} `;
  }
  return `${symbol}${Math.round(amount / 1000)}k+/year`;
}
