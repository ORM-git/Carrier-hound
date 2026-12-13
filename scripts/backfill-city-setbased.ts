/**
 * Backfill `jobs.city` set-based: decide once per distinct location, write every row that shares it.
 *
 * The extractor in waves 1 and 2 is a pure function of the location string - text sources are off - so two rows with
 * the same location must get the same city. That turns 672,548 row decisions into 92,301 pattern decisions, and lets
 * one statement write every row of a pattern instead of a page of ids. A failure then leaves whole patterns done
 * rather than a prefix of the id order, which is a watermark that can be reasoned about.
 *
 * Idempotent by construction: every statement only touches rows whose `city_status` is still null, so a re-run resumes
 * where the last one stopped and never rewrites a row.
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
const buckets = Number(arg("buckets", "10"));
const only = arg("only");
const dryRun = process.argv.includes("--dry-run");
const CHUNK = Number(arg("chunk", "3000"));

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
            count(*) filter (where city_status = 'resolved') as resolved from jobs where is_active`
  );
  console.log("before:", JSON.stringify(before[0]));

  const bucketList = only === undefined ? [...Array(buckets).keys()] : [Number(only)];
  let written = 0;
  let patterns = 0;
  const totals = new Map<string, number>();

  for (const b of bucketList) {
    const rows: Array<{ tokens: Record<string, number> }> = await sql(
      `select jsonb_object_agg(location, 1) as tokens from (
         select distinct location from jobs
          where is_active and city_status is null and abs(hashtext(location)) % ${buckets} = ${b}
       ) t`
    );
    const locations = Object.keys(rows[0]?.tokens ?? {});
    if (locations.length === 0) {
      console.log(`bucket ${b}: nothing left`);
      continue;
    }
    patterns += locations.length;

    for (let i = 0; i < locations.length; i += CHUNK) {
      const slice = locations.slice(i, i + CHUNK);
      const values = slice.map((location) => {
        const result = extractCity({ location });
        const status = schemaStatus(result);
        totals.set(status, (totals.get(status) ?? 0) + 1);
        return `(${quote(location)}, ${quote(result.cityName)}, ${quote(result.cityId ? result.source : null)}, ${quote(status)})`;
      });
      if (dryRun) continue;
      // A hash join, forced. Left to itself the planner runs a nested loop of one index scan per pattern, which measured
      // 1m45s for 9,261 patterns and had not finished; the same statement as a hash join against one scan of the table
      // is what makes this shape worth doing at all.
      const updated = await sql(
        `begin;
         set local enable_nestloop = off;
         with v(location, city, source, status) as (values ${values.join(",")})
         update jobs j
            set city = v.city, city_source = v.source, city_status = v.status
           from v
          where j.location = v.location and j.is_active and j.city_status is null
          returning j.id;
         commit;`
      );
      written += updated.length;
      console.log(`bucket ${b}: patterns ${i + slice.length}/${locations.length}, rows written so far ${written}`);
    }
  }

  console.log(`patterns decided: ${patterns}`);
  console.log("pattern statuses:", [...totals.entries()].map(([k, n]) => `${k} ${n}`).join(" | "));
  if (dryRun) {
    console.log("dry run: nothing written");
    return;
  }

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
