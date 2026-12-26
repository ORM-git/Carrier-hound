/**
 * Which currency a salary floor is expressed in, when the request did not say.
 *
 * #1477 made the number the reader typed carry its own currency: the page sends salaryCurrency with every search, and
 * the route converts the floor to USD-yearly before comparing it with the row's own currency and period. The gap it
 * left is the profile that has a minimum salary and no currency: the page sends null, salaryMinToUsdYearly reads null
 * as USD, and an Indian reader's 10,00,000 rupees becomes a ten-million-dollar floor - the exact failure #1477 was
 * written for, arriving through a different door (18 Dec).
 *
 * So the order is: what the request said, then what the profile saved, then the profile's country, then USD. USD is
 * the last resort rather than the default, and it is only reached when there is no country either - a reader with no
 * country and no currency is the one case where dollars is the honest guess, because it is what the app displayed.
 */
import { defaultSalaryCurrency } from "@/lib/preferences/currencyFromCountry";

export type FloorCurrencyInput = {
  /** salaryMinCurrency or salaryCurrency from the request, already trimmed; empty means the request did not say. */
  requested?: string | null;
  /** The reader's saved salary currency, even when it is USD; empty when unset. */
  saved?: string | null;
  /** The reader's saved country code or country name, either of which the registry understands. */
  country?: string | null;
  countryCode?: string | null;
};

/** The currency code to read the floor in, or undefined when nothing in the request or profile names one. */
export function resolveFloorCurrency(input: FloorCurrencyInput): string | undefined {
  const clean = (value?: string | null) => {
    const v = (value || "").trim().toUpperCase();
    return v.length > 0 ? v : undefined;
  };
  const requested = clean(input.requested);
  if (requested) return requested;
  const saved = clean(input.saved);
  if (saved) return saved;
  if (clean(input.countryCode) || clean(input.country)) {
    return defaultSalaryCurrency(input.country ?? null, input.countryCode ?? null);
  }
  return undefined;
}

/**
 * The floor currency for the jobs page, read from the request it arrived on.
 *
 * Row 196 (owner, 26 Dec 2026): a reader with an INR floor of 12,00,000 saw "Min Salary: $1200k+". The request
 * carried salaryMinCurrency=INR and the route read the floor as rupees, but the page resolved the currency from the
 * profile and country alone, so the chip formatted the same number in dollars - the request and the display disagreeing
 * about what the reader chose, on the surface where the number decides which jobs pass.
 *
 * The wire name is `salaryMinCurrency` (service.ts sets it); `salaryCurrency` is the older name the recommended route
 * still accepts, so both are read here.
 */
export function floorCurrencyFromRequest(
  search: string | null | undefined,
  input: Omit<FloorCurrencyInput, "requested"> = {}
): string | undefined {
  let requested: string | null = null;
  try {
    const params = new URLSearchParams(search || "");
    requested = params.get("salaryMinCurrency") || params.get("salaryCurrency");
  } catch {
    requested = null;
  }
  return resolveFloorCurrency({ ...input, requested });
}
