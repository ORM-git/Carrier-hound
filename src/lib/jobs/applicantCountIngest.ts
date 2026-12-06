/**
 * Row 86: applicant count written at ingest. A count is written ONLY when the source itself supplied a
 * non-negative integer; it is never estimated, defaulted or derived. Columns: 20261206o.
 * Active from start (owner decision 6 Dec); with no source value the row gets no applicant_* keys at all,
 * so an existing stored count is not overwritten by a later scrape that lacks one.
 */
export const APPLICANT_COUNT_KEYS = ["applicantCount", "applicant_count", "applicantsCount", "applicants_count", "applicants"] as const;

function parseCount(v: unknown): number | null {
  if (typeof v === "number") return Number.isInteger(v) && v >= 0 && v <= 10_000_000 ? v : null;
  if (typeof v === "string") {
    const s = v.trim().replace(/,/g, "");
    if (!/^\d{1,8}$/.test(s)) return null;
    return Number(s);
  }
  return null;
}

export function applicantCountIngestColumns(
  job: Record<string, unknown>,
  source: string,
  now: Date = new Date(),
): Record<string, unknown> {
  for (const k of APPLICANT_COUNT_KEYS) {
    const n = parseCount(job[k]);
    if (n !== null) {
      return { applicant_count: n, applicant_count_source: source, applicant_count_at: now.toISOString() };
    }
  }
  return {};
}

/**
 * A bulk upsert sends one column set for the batch, so rows without a count would write NULL over a stored count
 * (supabase-js defaultToNull). Bulk upsert is safe only when every row, or none, carries the applicant keys;
 * mixed batches take the identity-lookup path, where each update sends only that row's own keys.
 */
export function applicantKeysUniform(rows: Array<Record<string, unknown>>): boolean {
  let withKey = 0;
  for (const r of rows) if ("applicant_count" in r) withKey++;
  return withKey === 0 || withKey === rows.length;
}
