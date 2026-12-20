/**
 * src/lib/jobs/salaryWithhold.ts
 *
 * One rule for "does this row's salary reach this reader", because it was written four times in
 * src/app/api/jobs/search/route.ts and only one of the copies had a cell that could notice it changing.
 *
 * The rule itself: an expired/closed row carries no salary to anyone, and a guest carries no salary at all. A
 * signed-in Free reader keeps it - the guest is the tier that loses the pay, not the unpaid account.
 *
 * Why it is a function and not an inlined predicate: the single-job branch writes three fields from one condition
 * (salary, salary_display, salary_original), and the list's guest/Free preview writes the same three from a second
 * copy of it. A drift between the copies is invisible on screen until one of the fields disagrees with the others, so
 * the condition is derived once and every field reads it.
 */
export interface SalaryWithholdInput {
  /** The row is expired or closed: no reader gets its pay. */
  isInactive?: boolean;
  isPro: boolean;
  userId?: string | null;
}

export function withholdsSalary({ isInactive, isPro, userId }: SalaryWithholdInput): boolean {
  if (isInactive) return true;
  return !isPro && !userId;
}
