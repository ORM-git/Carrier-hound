/**
 * The years control's explicit choice, and the value that means "no explicit choice" (30 Dec 2026).
 *
 * This module exists so the constant and the type can be imported by code that runs outside the app's resolver: it
 * imports nothing itself, uses no path alias, and has no dependencies. `requiredYears.ts` re-exports both, so every
 * existing import keeps working, and there is exactly one `INHERIT_YEARS` in the codebase rather than a copy per file.
 */
export type ExplicitYears =
  | { mode: "inherit" }
  | { mode: "any" }
  | { mode: "range"; min: number | null; max: number | null };

/** No explicit choice: the saved range (if any) applies. */
export const INHERIT_YEARS: ExplicitYears = { mode: "inherit" };
