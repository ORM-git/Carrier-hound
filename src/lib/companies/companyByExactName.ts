/**
 * Row 190: the company of a job whose source has no board row of its own, by exact name.
 *
 * The rule is narrow on purpose. A name counts when exactly one company has it, ignoring letter case and outer spaces.
 * Two companies with the name, or none, give null: a job with no company shows no logo, and a job with the wrong one
 * shows another employer's. It never guesses from a part of a name or a slug, and it never creates a company.
 *
 * Used by the ingest and by scripts/backfill-job-company-id.ts, so the two cannot disagree.
 */
export const companyNameKey = (name: string | null | undefined): string => String(name ?? "").trim().toLowerCase();

const NAMES_PER_READ = 50;
const ROW_LIMIT = 1000;

/** A quoted PostgREST value for an ilike that matches the name and nothing wider. */
function literalIlike(name: string): string {
  const like = name.replace(/[\\%_]/g, "\\$&");
  return `name.ilike."${like.replace(/[\\"]/g, "\\$&")}"`;
}

/**
 * Fills `known` with one answer for each name: the company id, or null. A name that is in `known` is not read again.
 * Returns the error message of a failed read. Names that were not answered stay out of `known`, so a failed read is
 * never stored as "no company".
 */
export async function resolveCompaniesByExactName(
  client: { from: (table: string) => any },
  names: Iterable<string | null | undefined>,
  known: Map<string, string | null>,
): Promise<string | null> {
  const wanted = new Map<string, string>();
  for (const name of names) {
    const key = companyNameKey(name);
    if (!key || known.has(key)) continue;
    // PostgREST reads * as a wildcard inside ilike and has no way to escape it.
    if (key.includes("*")) known.set(key, null);
    else wanted.set(key, String(name).trim());
  }
  const keys = [...wanted.keys()];
  for (let i = 0; i < keys.length; i += NAMES_PER_READ) {
    const chunk = keys.slice(i, i + NAMES_PER_READ);
    const { data, error } = await client
      .from("companies")
      .select("id, name")
      .or(chunk.map((key) => literalIlike(wanted.get(key)!)).join(","))
      .limit(ROW_LIMIT);
    if (error) return String(error.message || error);
    const rows = (data ?? []) as Array<{ id: string; name: string | null }>;
    // A full page may hide a second company with one of these names.
    if (rows.length >= ROW_LIMIT) return `more than ${ROW_LIMIT} companies matched ${chunk.length} names`;
    const ids = new Map<string, Set<string>>();
    for (const row of rows) {
      const key = companyNameKey(row.name);
      ids.set(key, (ids.get(key) ?? new Set()).add(row.id));
    }
    for (const key of chunk) {
      const found = ids.get(key);
      known.set(key, found?.size === 1 ? [...found][0] : null);
    }
  }
  return null;
}
