/**
 * Set city, city_source, city_metro and city_status on each live job, with the function that the ingest uses (row 296).
 *
 *   npx tsx scripts/backfill-job-city.ts                         # dry run: counts, writes nothing
 *   npx tsx scripts/backfill-job-city.ts --apply --limit 5000    # stops after 5,000 rows are written
 *   npx tsx scripts/backfill-job-city.ts --apply --after <id>    # goes on after the last id that a run printed
 *
 * It fills the rows that the TypeScript ingest does not: the rows from before the writer, and each row from the Python
 * ingest. A row is written only when its answer changed, so a second pass writes nothing, and a stopped run can start
 * again from the top.
 *
 * Before --apply, verify the paid view migration in preview, apply it, then verify live that a signed-out
 * reader gets none of the four values and a Pro reader gets them on the same populated job.
 *
 * Cost: one updated row was measured at 48-94 KB of WAL (20261220b), so 5,000 rows are about 240-470 MB. Use --limit.
 * Each statement writes 100 rows at most and commits on its own, and the run pauses between statements.
 */
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { deriveJobCity, JOB_CITY_COLUMNS, sameJobCity, type JobCity } from "../src/lib/jobs/jobCity";

const PAGE = 1000;
const IDS = 100;
const PAUSE_MS = 250;

type Client = { from: (table: string) => any };
type Row = { id: string; title: string | null; location: string | null; remote: boolean | null; country_code: string | null; city: string | null; city_source: string | null; city_metro: string | null; city_status: string | null };
type Options = { apply?: boolean; limit?: number; after?: string; pauseMs?: number };

async function rowsOf<T>(query: any): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

function chunks<T>(items: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += IDS) out.push(items.slice(i, i + IDS));
  return out;
}

export async function run(client: Client, { apply = false, limit = Infinity, after = "", pauseMs = PAUSE_MS }: Options = {}) {
  const result = { live: 0, change: 0, written: 0, after, status: {} as Record<string, number>, source: {} as Record<string, number>, city: {} as Record<string, number> };
  const add = (counts: Record<string, number>, key: string | null) => { if (key) counts[key] = (counts[key] ?? 0) + 1; };

  while (result.change < limit) {
    let query = client.from("jobs").select(`id, title, location, remote, country_code, ${JOB_CITY_COLUMNS.join(", ")}`).eq("is_active", true);
    if (result.after) query = query.gt("id", result.after);
    const page = await rowsOf<Row>(query.order("id").limit(PAGE));
    if (!page.length) break;

    // The body is in its own table, and it can only change the answer of a row that has no city from its own columns.
    const answers = new Map(page.map((row) => [row.id, deriveJobCity(row)]));
    const needBody = page.filter((row) => answers.get(row.id)!.city_status === "unresolved" && /^(unspecified)?$/i.test((row.location ?? "").trim()));
    for (const part of chunks(needBody)) {
      const bodies = new Map((await rowsOf<{ job_id: string; description_text: string | null }>(client.from("job_descriptions").select("job_id, description_text").in("job_id", part.map((row) => row.id)))).map((b) => [b.job_id, b.description_text]));
      for (const row of part) answers.set(row.id, deriveJobCity({ ...row, description: bodies.get(row.id) }));
    }

    const groups = new Map<string, { values: JobCity; ids: string[] }>();
    let last = result.after;
    for (const row of page) {
      if (result.change >= limit) break;
      last = row.id;
      const answer = answers.get(row.id)!;
      result.live += 1;
      add(result.status, answer.city_status);
      add(result.source, answer.city_source);
      add(result.city, answer.city);
      if (sameJobCity(row, answer)) continue;
      result.change += 1;
      const key = JSON.stringify(answer);
      groups.set(key, groups.get(key) ?? { values: answer, ids: [] }).get(key)!.ids.push(row.id);
    }
    if (apply) {
      for (const { values, ids } of groups.values()) {
        for (const part of chunks(ids)) {
          await rowsOf(client.from("jobs").update(values).in("id", part));
          result.written += part.length;
          await new Promise((resolve) => setTimeout(resolve, pauseMs));
        }
      }
      console.log(`  written ${result.written}, --after ${last}`);
    }
    result.after = last;
  }
  return result;
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
  const argv = process.argv.slice(2);
  const value = (name: string) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
  const limit = argv.includes("--limit") ? Number(value("--limit")) : Infinity;
  if (!(limit > 0)) throw new Error("--limit needs a number above 0");
  const after = value("--after") ?? "";
  if (argv.includes("--after") && !/^[0-9a-f-]{36}$/i.test(after)) throw new Error("--after needs a job id");
  const apply = argv.includes("--apply");
  const result = await run(createClient(url, key, { auth: { persistSession: false } }), { apply, limit, after });
  console.log(JSON.stringify(result, null, 2));
  if (!apply) console.log(`dry run, nothing written. ${result.change} of ${result.live} rows would change.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err?.message || err); process.exit(1); });
}
