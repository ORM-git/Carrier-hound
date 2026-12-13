/**
 * Backfill `jobs.city` most-common-location first.
 *
 * Order matters more than batch shape here. Walking by id spends the first hours on whichever rows happen to have low
 * ids; walking by location frequency spends them on the places readers actually filter by. The top 8,000 distinct
 * locations cover 483,245 active rows, so the head of this list is most of the corpus and the biggest cities are done
 * in the first few batches.
 *
 * Resume is the selection itself: a row stops being selected once its `city_status` is set, so the next call takes the
 * next most common location still unprocessed. No watermark to keep in sync, and nothing to reset if a run dies.
 *
 * Each statement writes about --rows rows (default 3,000) across however many distinct locations that takes, which
 * measured ~55s - the fastest shape this table allows. See backfill-city-setbased.ts for why deciding per location and
 * writing them in one hash-join statement does not work here.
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
const rowsTarget = Number(arg("rows", "3000"));
const dryRun = process.argv.includes("--dry-run");

const token = readFileSync(TOKEN_PATH, "utf8").trim();

async function sql(query: string): Promise<any[]> {
  const res = await fetch(`https://api.supabase.com/v1/projects/${PROJECT_REF}/database/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`SQL failed (${res.status}): ${body.slice(0, 400)}`);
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
  // The most common locations still unprocessed, decided before anything is written so the order can favour the ones
  // that produce a city. "Unspecified" is the single most common location in the corpus (11,518 rows) and resolves to
  // nothing, so a plain frequency order would spend the first batches marking nulls; resolved locations go first, and
  // the ones that resolve to nothing follow in the same run.
  const head: Array<{ location: string; n: number }> = await sql(
    `select location, count(*) as n from jobs
      where is_active and city_status is null
      group by 1 order by 2 desc limit 400`
  );
  const decided = head.map((row) => {
    const result = extractCity({ location: row.location });
    return { location: row.location, n: Number(row.n), status: schemaStatus(result), result };
  });
  const ordered = [
    ...decided.filter((d) => d.status === "resolved").sort((a, b) => b.n - a.n),
    ...decided.filter((d) => d.status !== "resolved").sort((a, b) => b.n - a.n),
  ];

  const picked: typeof ordered = [];
  let covered = 0;
  for (const item of ordered) {
    if (covered >= rowsTarget) break;
    picked.push(item);
    covered += item.n;
  }
  if (picked.length === 0) {
    console.log("nothing left to process");
    return;
  }

  const list = picked.map((p) => quote(p.location)).join(",");
  const rows: Array<{ id: string; location: string | null }> = await sql(
    `select id, location from jobs
      where is_active and city_status is null and location in (${list})
      order by id limit ${rowsTarget}`
  );

  const byLocation = new Map(picked.map((p) => [p.location, p]));
  const counts = new Map<string, number>();
  const values = rows.map((row) => {
    const item = byLocation.get(String(row.location));
    const result = item ? item.result : extractCity({ location: row.location });
    const status = item ? item.status : schemaStatus(result);
    counts.set(status, (counts.get(status) ?? 0) + 1);
    return `(${quote(row.id)}::uuid, ${quote(result.cityName)}, ${quote(result.cityId ? result.source : null)}, ${quote(status)})`;
  });

  console.log(`locations: ${picked.length} (resolving ones first), rows: ${rows.length}`);
  console.log("rows by status:", [...counts.entries()].map(([k, n]) => `${k} ${n}`).join(" | "));
  console.log("top locations:", picked.slice(0, 5).map((p) => `${p.location} (${p.n})`).join(" | "));

  if (dryRun) {
    console.log("dry run: nothing written");
    return;
  }

  const updated = await sql(
    `update jobs j
        set city = v.city, city_source = v.source, city_status = v.status
       from (values ${values.join(",")}) as v(id, city, source, status)
      where j.id = v.id and j.city_status is null
      returning j.id`
  );
  console.log(`written: ${updated.length} rows`);

  const after = await sql(
    `select count(*) filter (where city_status is null) as unprocessed,
            count(*) filter (where city_status = 'resolved') as resolved,
            count(*) filter (where city_status = 'unresolved') as unresolved,
            count(*) filter (where city_status = 'remote') as remote,
            count(*) filter (where city_status = 'multi') as multi,
            (select count(distinct location) from jobs where is_active and city_status is not null) as locations_done,
            count(distinct city) as distinct_cities
       from jobs where is_active`
  );
  console.log("after:", JSON.stringify(after[0]));

  const spot = await sql(
    `select location, city, city_source, city_status from jobs
      where is_active and city_status is not null order by random() limit 6`
  );
  console.log("spot-read:");
  for (const row of spot) console.log("  ", JSON.stringify(row));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
