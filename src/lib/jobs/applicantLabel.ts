/**
 * Applicant count, in the reference's wording (owner, 14 Dec): "50 applicants", and "25+ applicants" when the
 * source only gives a floor.
 *
 * The number is never estimated. jobs.applicant_count is written at ingest ONLY when the source itself supplied an
 * integer (src/lib/jobs/applicantCountIngest.ts); on 14 Dec none of the 689,500 active rows carried one, because the
 * boards we ingest (Greenhouse, Ashby, Lever, Workday, the regional ATS set) do not publish applicant counts.
 * Jobright's "25+ applicants" is LinkedIn's own band, and LinkedIn ingest is blocked. So this label renders where a
 * source does supply a count and prints nothing otherwise - the slot stays empty rather than inventing a number.
 */
export function applicantLabel(count: number | null | undefined, opts?: { atLeast?: boolean }): string | null {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) return null;
  const n = Math.floor(count);
  const noun = n === 1 ? "applicant" : "applicants";
  return opts?.atLeast ? `${n}+ ${noun}` : `${n} ${noun}`;
}
