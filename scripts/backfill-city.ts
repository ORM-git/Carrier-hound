/**
 * Backfill `jobs.city` in waves.
 *
 * The rule the waves follow: select the rows that have not been processed (`city_status is null`), write a batch, and
 * resume - because written rows drop out of the selection. Nothing here reads the whole table, nothing here rewrites a
 * row twice, and every batch prints its own counts.
 *
 * Location only. Title and description are not read in waves 1 and 2: they contributed 0.6% of extractions and one in
 * eleven of those was visibly wrong on a 3,000-row sample, and a wrong city is worse than a null because a null is
 * counted while a wrong city looks like data.
 *
 * Usage:
 *   npx tsx scripts/backfill-city.ts --limit 2000 --dry-run
 *   npx tsx scripts/backfill-city.ts --limit 2000
 */
import { readFileSync } from "node:fs";
import { extractCity } from "../src/lib/geo/extractCity";

const PROJECT_REF = "szakevhxhwpeskidvtfs";
const TOKEN_PATH =
  process.env.SUPABASE_ACCESS_TOKEN_PATH ||
  "/home/sandbox/.vault/supabase-personal-access-token-sbp-from-account-access-token-e8dc9b/password";

const arg = (name: string, fallback?: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
};
const limit = Number(arg("limit", "2000"));
const dryRun = process.argv.includes("--dry-run");

const token = readFileSync(TOKEN_PATH, "utf8").trim();

async function sql(query: string): Promise<any[]> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`SQL failed (${res.status}): ${body.slice(0, 500)}`);
  return JSON.parse(body);
}

const quote = (value: string | null) => (value === null ? "null" : `'${value.replace(/'/g, "''")}'`);

/**
 * The column's own vocabulary, read from the table's check constraint rather than invented here:
 * `city_status in ('resolved','unresolved','remote','multi')` and `city_source in ('location','title','description')`.
 * The extractor's internal statuses map onto it, so the data speaks the schema's language and nothing needs a
 * translation table later.
 */
type SchemaStatus = "resolved" | "unresolved" | "remote" | "multi";

function schemaStatus(result: { cityId: string | null; reason: string }): SchemaStatus {
  if (result.cityId) return "resolved";
  if (result.reason === "remote_only") return "remote";
  if (result.reason.startsWith("multi_city") || result.reason.startsWith("several_places_in")) return "multi";
  return "unresolved";
}

async function main() {
  const before = await sql(
    `select count(*) filter (where city_status is null) as unprocessed,
            count(*) filter (where city_status = 'extracted') as extracted,
            count(*) as active
     from jobs where is_active`
  );
  console.log("before:", JSON.stringify(before[0]));

  const rows: Array<{ id: string; location: string | null }> = await sql(
    `select id, location from jobs where is_active and city_status is null order by id limit ${limit}`
  );
  if (rows.length === 0) {
    console.log("nothing left to process");
    return;
  }

  const counts = new Map<string, number>();
  const reasons = new Map<string, number>();
  const values: string[] = [];
  for (const row of rows) {
    const result = extractCity({ location: row.location });
    const key = `${result.status}${result.source ? `:${result.source}` : ""}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    if (!result.cityId) reasons.set(result.reason, (reasons.get(result.reason) ?? 0) + 1);
    const status = schemaStatus(result);
    values.push(`(${quote(row.id)}::uuid, ${quote(result.cityName)}, ${quote(result.cityId ? result.source : null)}, ${quote(status)})`);
  }

  console.log(`batch: ${rows.length} rows`);
  console.log("  status:", [...counts.entries()].map(([k, n]) => `${k} ${n}`).join(" | "));
  console.log("  null reasons:", [...reasons.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(" | "));

  if (dryRun) {
    console.log("dry run: nothing written");
    return;
  }

  const updated = await sql(
    `update jobs j
        set city = v.city, city_source = v.source, city_status = v.status
       from (values ${values.join(",")}) as v(id, city, source, status)
      where j.id = v.id
      returning j.id, j.city, j.city_source, j.city_status`
  );
  console.log(`written: ${updated.length} rows`);

  const after = await sql(
    `select count(*) filter (where city_status is null) as unprocessed,
            count(*) filter (where city_status = 'resolved') as resolved,
            count(*) filter (where city_status = 'unresolved') as unresolved,
            count(*) filter (where city_status = 'remote') as remote,
            count(*) filter (where city_status = 'multi') as multi,
            count(distinct city) as distinct_cities
     from jobs where is_active`
  );
  console.log("after:", JSON.stringify(after[0]));

  // Spot-read, not an audit: a handful of rows per batch, looking for a class we have not seen.
  const spot = await sql(
    `select location, city, city_source, city_status from jobs
      where is_active and city_status is not null order by random() limit 8`
  );
  console.log("spot-read:");
  for (const row of spot) console.log("  ", JSON.stringify(row));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
