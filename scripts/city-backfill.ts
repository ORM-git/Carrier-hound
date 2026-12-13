/**
 * scripts/city-backfill.ts
 *
 * Fills jobs.city for India, from the resolver the app itself uses (src/lib/jobs/cityResolve.ts). One source of
 * truth for the alias map: nothing here re-implements it.
 *
 * It writes ONE column. The resolver also produces a source, a metro and a status, and those are reported and put in
 * the backup CSV, but they are not written: jobs.city_source, jobs.city_metro and jobs.city_status do not exist in the
 * schema yet. Writing them would make every update fail, and a run that fails every update while logging each one and
 * continuing is a total failure that reads like a quiet run. Adding the columns is a schema decision, not this script's.
 *
 * Safety, in the same shape as scripts/backfill-country-code.ts:
 * 1. DRY RUN BY DEFAULT. Nothing is written unless --apply is passed.
 * 2. NULL-ONLY. A row that already has a city keeps it, and every update is guarded with .is('city', null).
 * 3. WAVES, NOT ONE BULK UPDATE. Writes go in batches with counts printed between them, so a wrong extractor is
 *    visible after the first wave instead of after the table.
 * 4. BACKUP BEFORE WRITE. --apply writes a CSV of id, old city, new city, status before the first update.
 * 5. INDIA ONLY. Any other country comes back unresolved from the resolver and is skipped here as well.
 *
 * Usage:
 *   npx tsx scripts/city-backfill.ts                 # dry run, prints the coverage report
 *   npx tsx scripts/city-backfill.ts --sample 50     # dry run plus N rows of description-only / conflict samples
 *   npx tsx scripts/city-backfill.ts --apply --wave 500
 */
import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import { resolveCity, writeOutcome, type CityResolution } from "../src/lib/jobs/cityResolve";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envLocalPath = path.resolve(__dirname, "../.env.local");
if (fs.existsSync(envLocalPath)) dotenv.config({ path: envLocalPath, override: true });
dotenv.config();

const args = process.argv.slice(2);
const has = (f: string) => args.includes(f);
const val = (f: string, d: number) => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] ? Number(args[i + 1]) : d;
};

const APPLY = has("--apply");
const WAVE = val("--wave", 500);
const SAMPLE = val("--sample", 0);
const PAGE = 500;
const VISIBLE = "source_type.is.null,source_type.neq.jobspy";

interface Row {
  id: string;
  location: string | null;
  title: string | null;
  description: string | null;
  country_code: string | null;
  remote: boolean | null;
  city: string | null;
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required");
  const db = createClient(url, key, { auth: { persistSession: false } });

  const totals = { scanned: 0, already: 0, resolved: 0, unresolved: 0, remote: 0, multi: 0 };
  const bySource: Record<string, number> = { location: 0, title: 0, description: 0 };
  const byCity: Record<string, number> = {};
  const descOnly: Row[] = [];
  const conflicts: Array<Row & { res: CityResolution }> = [];

  const backupPath = path.resolve(__dirname, `../tmp/city-backfill-${new Date().toISOString().replace(/[:.]/g, "-")}.csv`);
  const backup: string[] = ["id,old_city,new_city,city_status,city_source"];
  const pending: Array<{ id: string; res: CityResolution }> = [];
  let written = 0;
  writeCounters.attempted = 0;
  writeCounters.failed = 0;

  for (let from = 0; ; from += PAGE) {
    const { data, error } = await db
      .from("jobs")
      .select("id,location,title,description,country_code,remote,city")
      .eq("country_code", "IN")
      .eq("is_active", true)
      .eq("status", "active")
      .or(VISIBLE)
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw new Error(`read failed: ${error.message}`);
    const rows = (data || []) as Row[];
    if (!rows.length) break;

    for (const row of rows) {
      totals.scanned += 1;
      if (row.city) {
        // Preserve whatever is already there: this pass only fills empties.
        totals.already += 1;
        continue;
      }
      const res = resolveCity(row);
      totals[res.status] += 1;
      if (res.city) {
        bySource[res.source as string] += 1;
        byCity[res.city] = (byCity[res.city] || 0) + 1;
      }
      if (res.source === "description" && descOnly.length < Math.max(SAMPLE, 5)) descOnly.push(row);
      if (res.source === "location") {
        // The location decided, but the title names a different city: worth a look, never worth overriding.
        const fromTitle = resolveCity({ ...row, location: "", description: "" });
        if (fromTitle.city && fromTitle.city !== res.city && conflicts.length < Math.max(SAMPLE, 5)) {
          conflicts.push({ ...row, res });
        }
      }
      if (APPLY && res.status !== "resolved") {
        // Unresolved, remote and multi still get their status written: the browse has to tell them apart, and a
        // null city alone cannot. No city is invented for them.
        pending.push({ id: row.id, res });
        backup.push(`${row.id},,${res.city ?? ""},${res.status},${res.source ?? ""}`);
      } else if (APPLY && res.city) {
        pending.push({ id: row.id, res });
        backup.push(`${row.id},,${res.city},${res.status},${res.source}`);
      }
    }

    if (APPLY && pending.length >= WAVE) {
      written += await flush(db, pending, backup, backupPath);
    }
    if (rows.length < PAGE) break;
  }

  if (APPLY && pending.length) written += await flush(db, pending, backup, backupPath);

  // A run where every write failed used to end with "wave done: 0 rows written" and exit 0. That reads like a quiet
  // run and it is the worst shape a backfill can fail in, so it exits non-zero instead.
  if (APPLY && writeCounters.failed > 0) {
    console.error(`warning: ${writeCounters.failed} of ${writeCounters.attempted} updates failed`);
  }
  if (writeOutcome(APPLY, writeCounters.attempted, written) === "failed") {
    console.error(
      `FATAL: every one of ${writeCounters.attempted} updates failed. Nothing was written, and this run is not a success.`,
    );
    process.exit(2);
  }

  const report = {
    mode: APPLY ? "APPLY" : "DRY RUN",
    scanned: totals.scanned,
    already_had_city: totals.already,
    resolved: totals.resolved,
    unresolved: totals.unresolved,
    remote: totals.remote,
    multi: totals.multi,
    by_source: bySource,
    top_cities: Object.entries(byCity).sort((a, b) => b[1] - a[1]).slice(0, 15),
    written: APPLY ? written : 0,
    attempted: APPLY ? writeCounters.attempted : 0,
    failed: APPLY ? writeCounters.failed : 0,
  };
  console.log(JSON.stringify(report, null, 1));

  if (SAMPLE) {
    console.log("\nDescription-only rows that would resolve:");
    for (const r of descOnly.slice(0, SAMPLE)) console.log(JSON.stringify({ id: r.id, title: r.title, location: r.location }));
    console.log("\nRows whose title names a different city than the outcome:");
    for (const r of conflicts.slice(0, SAMPLE)) console.log(JSON.stringify({ id: r.id, title: r.title, location: r.location, outcome: r.res }));
  }
}

/** Attempts and failures for the whole run, so "wrote nothing" can exit non-zero instead of looking quiet. */
const writeCounters = { attempted: 0, failed: 0 };

async function flush(
  db: any,
  pending: Array<{ id: string; res: CityResolution }>,
  backup: string[],
  backupPath: string,
): Promise<number> {
  // One backup file for the whole run, appended wave by wave, so the rows before any write are always on disk.
  fs.mkdirSync(path.dirname(backupPath), { recursive: true });
  fs.writeFileSync(backupPath, backup.join("\n"));
  console.error(`backup written: ${backupPath} (${backup.length - 1} rows so far)`);
  let done = 0;
  for (const item of pending.splice(0)) {
    writeCounters.attempted += 1;
    const { error } = await db
      .from("jobs")
      .update({
        // Only the column that exists. See the header: source, metro and status are a schema question.
        city: item.res.city,
      })
      .eq("id", item.id)
      .is("city", null); // the guard: never overwrite a value that appeared while this ran
    if (error) {
      writeCounters.failed += 1;
      console.error(`update failed for ${item.id}: ${error.message}`);
      continue;
    }
    done += 1;
  }
  console.error(`wave done: ${done} rows written`);
  return done;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
