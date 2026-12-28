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
  // The explicit no-window value (main, 28 Dec 2026). It is a value the controls write, so it needs a label like every
  // other one: without this entry a control that had been cleared read "Date posted filter: all" to a screen reader.
  // The label lives here rather than in the control, so the control's copy is untouched.
  all: "Any time",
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
/**
 * Currencies whose salary figures are read in lakhs and crores rather than thousands. A rupee figure shown as
 * "₹5000k" is not wrong so much as unreadable to the reader it is for.
 */
const LAKH_CURRENCIES = new Set(["INR"]);

/** 2500000 -> "25L", 100000 -> "1L", 50000 -> "50k", 10000000 -> "1Cr". */
function indianShort(amount: number): string {
  const trim = (n: number) => String(Math.round(n * 100) / 100);
  if (amount >= 1_00_00_000) return `${trim(amount / 1_00_00_000)}Cr`;
  if (amount >= 1_00_000) return `${trim(amount / 1_00_000)}L`;
  return `${Math.round(amount / 1000)}k`;
}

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
  if (LAKH_CURRENCIES.has(code)) return `${symbol}${indianShort(amount)}+/year`;
  return `${symbol}${Math.round(amount / 1000)}k+/year`;
}

export type SalaryFloorLadder = { min: number; max: number; step: number; topLabel: string };

/**
 * The slider's own range, in the reader's currency.
 *
 * Owner-reported, 18 Dec 2026: an INR profile got a USD slider - 0 to 250,000 in steps of 10,000, reading "$250k+" -
 * so the number a reader picked was a rupee figure wearing a dollar sign, and it was sent as dollars. The range has to
 * match the currency the number is read in, or the display and the filter disagree about what the reader chose.
 */
export function salaryFloorLadder(currency?: string | null): SalaryFloorLadder {
  const code = (currency || "USD").toUpperCase();
  if (LAKH_CURRENCIES.has(code)) {
    const max = 50_00_000; // 50 lakh a year
    return { min: 0, max, step: 1_00_000, topLabel: salaryFloorLabel(max, code).replace("/year", "") };
  }
  const max = 250_000;
  return { min: 0, max, step: 10_000, topLabel: salaryFloorLabel(max, code).replace("/year", "") };
}

export type SalaryFloorBand = { val: string; label: string };

const SALARY_FLOOR_BAND_VALUES: Record<string, string[]> = {
  USD: ["50000", "80000", "100000", "120000", "150000", "200000"],
  INR: ["500000", "800000", "1200000", "1500000", "2000000", "3000000"],
};

/**
 * Per-currency quick-select salary floor bands for the mobile filter sheet.
 * Values are raw numeric strings in the same currency unit the desktop slider stores in salaryMin.
 */
export function salaryFloorBands(currency?: string | null): SalaryFloorBand[] {
  const code = (currency || "USD").trim().toUpperCase() || "USD";
  const known = Object.prototype.hasOwnProperty.call(SALARY_FLOOR_BAND_VALUES, code);
  const labelCurrency = known ? code : "USD";
  return SALARY_FLOOR_BAND_VALUES[labelCurrency].map((val) => ({
    val,
    label: salaryFloorLabel(val, labelCurrency).replace("/year", ""),
  }));
}

