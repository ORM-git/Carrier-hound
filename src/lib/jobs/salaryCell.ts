/**
 * The salary string the card's three-column cell can actually hold.
 *
 * Owner, 14 Dec: six facts on the card, two rows of three. The salary cell is about 79px of text at 390 and 70px at
 * 360, and the printed salary the feed carries is the full one ("\u20b92,40,000 - \u20b93,60,000 /yr" measures 171px),
 * so the cell drew "\u20b92,40,000 - \u20b9\u2026" on every card. Main, 14 Dec: shorten the value, do not widen the cell.
 *
 * Display only, and card only: the detail keeps jobFacts().salary in full (it wraps and has the room), and the cell
 * carries the full string in its title. Same number, same currency, same period, fewer characters.
 *
 * - The currency prints once for a range: "\u20b92.4-3.6L", never "\u20b92.4L-\u20b93.6L".
 * - Each number takes the largest unit that keeps one decimal: 240000 -> 2.4L, 120000 -> 120k, 1550000 -> 1.6M.
 * - A yearly suffix is dropped (a salary range on a job card reads per year); every other period stays, because
 *   "/mo" and "/hr" change what the number means.
 * - Anything this cannot read - a source's own text like "Rs40L - Rs60L", "Competitive", "Unlisted" - comes back
 *   untouched. The card must never garble or invent a salary to make it fit.
 */

const CURRENCY = String.raw`(?:CA\$|AU\$|SG\$|CHF\s?|[\u20b9$\u20ac\u00a3\u00a5]|[A-Z]{3}\s?)`;
const NUMBER = String.raw`(?:\d{1,3}(?:[.,]\d{2,3})+(?:\.\d+)?|\d+(?:\.\d+)?)`;
const UNIT = String.raw`(k|lakhs?|lacs?|l|cr(?:ores?)?|m)?`;
const PERIOD = String.raw`(?:\s*\/\s*(yr|year|annum|pa|mo|month|hr|hour|day|wk|week))?`;

const SALARY_RE = new RegExp(
  `^(~)?\\s*(${CURRENCY})?\\s*(${NUMBER})\\s*${UNIT}\\s*(?:[-\u2013\u2014]\\s*(${CURRENCY})?\\s*(${NUMBER})\\s*${UNIT})?${PERIOD}$`,
  "i",
);

const PERIOD_LABEL: Record<string, string> = {
  mo: "/mo",
  month: "/mo",
  hr: "/hr",
  hour: "/hr",
  day: "/day",
  wk: "/wk",
  week: "/wk",
};

/** 240000 -> { value: 2.4, unit: "L" } for INR; 120000 -> { value: 120, unit: "k" } elsewhere. */
function compact(value: number, currency: string): { value: number; unit: string } {
  const inr = currency === "\u20b9" || /^INR\b/i.test(currency);
  const steps: Array<[number, string]> = inr
    ? [[1e7, "Cr"], [1e5, "L"], [1e3, "k"]]
    : [[1e6, "M"], [1e3, "k"]];
  for (const [size, unit] of steps) {
    if (value >= size) return { value: value / size, unit };
  }
  return { value, unit: "" };
}

function printValue(value: number): string {
  const decimals = value >= 100 ? 0 : 1;
  return value.toFixed(decimals).replace(/\.0+$/, "");
}

function toNumber(raw: string, unit: string | undefined): number {
  const base = Number(raw.replace(/,/g, ""));
  const u = (unit || "").toLowerCase();
  const scale = u === "k" ? 1e3 : u === "m" ? 1e6 : u === "cr" || u === "crore" || u === "crores" ? 1e7 : u ? 1e5 : 1;
  return base * scale;
}

export function salaryCellLabel(salary: string | null | undefined): string {
  const raw = (salary || "").trim();
  if (!raw) return raw;
  const m = SALARY_RE.exec(raw);
  if (!m) return raw;

  const [, approx, prefixA, numA, unitA, prefixB, numB, unitB, period] = m;
  const prefix = prefixA || prefixB || "";
  const currency = (prefixA || prefixB || "").trim();

  const a = compact(toNumber(numA, unitA), currency);
  const suffix = PERIOD_LABEL[(period || "").toLowerCase()] || "";

  if (numB === undefined) {
    return `${approx || ""}${prefix}${printValue(a.value)}${a.unit}${suffix}`;
  }
  const b = compact(toNumber(numB, unitB), currency);
  const range = a.unit === b.unit
    ? `${printValue(a.value)}-${printValue(b.value)}${a.unit}`
    : `${printValue(a.value)}${a.unit}-${printValue(b.value)}${b.unit}`;
  return `${approx || ""}${prefix}${range}${suffix}`;
}
