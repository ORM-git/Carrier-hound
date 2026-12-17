/**
 * The salary floors the filter sheet offers, per currency.
 *
 * The sheet offered six dollar amounts to every reader. For an Indian reader that is not a filter, it is a wipe-out:
 * $50k+ is about 42 lakh rupees, so the moment they used it every Indian listing left the page. A floor has to be a
 * number the reader recognises in their own money.
 *
 * STARTING POINT, not a market study: round bands, the same six buttons in the same grid, one row per currency. A
 * currency with no row here keeps the dollar amounts under its own symbol, which is exactly what the sheet showed
 * before this table existed.
 */
import { defaultSalaryCurrency } from "@/lib/preferences/currencyFromCountry";

export const SALARY_FLOOR_BANDS: Record<string, readonly number[]> = {
  USD: [50000, 80000, 100000, 120000, 150000, 200000],
  // Lakh scale, the way Indian salaries are quoted: 5L, 8L, 12L, 15L, 20L, 30L a year.
  INR: [500000, 800000, 1200000, 1500000, 2000000, 3000000],
};

/** The six floors this reader's sheet offers, and the currency they are in. */
export function salaryFloorBands(currency?: string | null): { currency: string; amounts: readonly number[] } {
  const code = (currency || "").trim().toUpperCase() || "USD";
  return { currency: code, amounts: SALARY_FLOOR_BANDS[code] ?? SALARY_FLOOR_BANDS.USD };
}

/**
 * The currency a reader's salary floor is kept in: the currency they saved, else the default their country gives (the
 * same map the settings form starts from), else USD. The amount and this code always travel together, because the
 * server converts the floor to USD using the code it is handed.
 */
export function readerSalaryCurrency(
  preferences?: { salaryCurrency?: string | null; countryCode?: string | null } | null
): string {
  const saved = (preferences?.salaryCurrency || "").trim().toUpperCase();
  if (saved) return saved;
  return defaultSalaryCurrency(null, preferences?.countryCode ?? null);
}

/** The symbol a currency is written with; a lettered code keeps a space before the number ("CHF 50k+"). */
export function currencySymbol(currency?: string | null): string {
  const code = (currency || "").trim().toUpperCase() || "USD";
  try {
    const part = new Intl.NumberFormat("en-US", { style: "currency", currency: code })
      .formatToParts(0)
      .find((p) => p.type === "currency");
    if (part?.value) return /^[A-Za-z]/.test(part.value) ? `${part.value} ` : part.value;
  } catch {
    // Not an ISO currency code: the code itself is the honest label.
  }
  return `${code} `;
}

/** An amount in the currency's own shorthand: lakhs for INR, thousands for everything else. */
export function salaryFloorAmountLabel(amount: number, currency?: string | null): string {
  const code = (currency || "").trim().toUpperCase() || "USD";
  const value = Number(amount);
  if (!Number.isFinite(value) || value <= 0) return "";
  if (code === "INR" && value >= 100000 && value % 100000 === 0) return `${value / 100000}L`;
  return `${Math.round(value / 1000)}k`;
}

/** One floor as the button reads it: "₹5L+", "$50k+", "CHF 50k+". */
export function salaryFloorOptionLabel(amount: number, currency?: string | null): string {
  return `${currencySymbol(currency)}${salaryFloorAmountLabel(amount, currency)}+`;
}
