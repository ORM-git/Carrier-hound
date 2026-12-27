/** Formats a displayed numeric value as a whole number without changing its source value. */
export function formatWholeNumber(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "";
  if (Number.isInteger(value)) return String(value);

  const rounded = Math.floor(value + 0.5);
  return String(value > 0 && rounded === 0 ? 1 : rounded);
}
