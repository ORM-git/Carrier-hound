/**
 * scripts/backfill-city.ts
 *
 * One-off backfill: write public.jobs.city / city_source / city_metro / city_status over the existing corpus with the
 * same resolveCity the read paths call. Nothing else is touched - not descriptions, not eligibility, not any surface.
 *
 * Why a script and not an ingest hook: the ingest write path is driven from .github/workflows/ingest.yml and there is
 * no `from("jobs").upsert` in this tree to point at, so a card that said "at ingest" would have no file set. The
 * ingest-time write is its own card, once this has proved the resolver against the real corpus.
 *
 * Coverage is India by construction. resolveCity returns 'unresolved' immediately for any country code other than IN
 * (src/lib/jobs/cityResolve.ts:198-199), so a US row is written as city_status = 'unresolved' - not a city, and not
 * 'remote'. That is the owner's rule ("classified to a verified city or explicitly marked unresolved, remote or
 * multi-location"), and the run's summary says it out loud, so nobody later reads India-only coverage as a bug.
 *
 * Safe by construction:
 *  - keyset paging by id, one UPDATE per row, so an interrupted run resumes where it stopped and a re-run is a no-op;
 *  - a row is written only when its four columns would actually change, so a second run writes nothing;
 *  - every changed row is appended to a CSV BEFORE the write that changes it, so the run can be audited;
 *  - a resolver that throws on one row lands that row as 'unresolved' with a reason and the run continues.
 *
 * Usage:
 *   npx tsx scripts/backfill-city.ts                                        # dry run: counts only, writes nothing
 *   npx tsx scripts/backfill-city.ts --apply --csv /tmp/city-backfill.csv
 *   npx tsx scripts/backfill-city.ts --apply --csv /tmp/wave1.csv --limit 40000
 *   npx tsx scripts/backfill-city.ts --apply --csv /tmp/wave2.csv --start-after <id printed by wave 1>
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as dotenv from "dotenv";
import { resolveCity, type CityResolution } from "../src/lib/jobs/cityResolve";

dotenv.config({ path: ".env.local" });

const BATCH = 500;

/** The columns the resolver reads, plus the four it writes. */
const COLUMNS = "id, title, location, description, country_code, remote, city, city_source, city_metro, city_status";

export interface CityBackfillRow {
  id: string;
  title: string | null;
  location: string | null;
  description: string | null;
  country_code: string | null;
  remote: boolean | null;
  city: string | null;
  city_source: string | null;
  city_metro: string | null;
  city_status: string | null;
}

export interface CityColumns {
  city: string | null;
  city_source: string | null;
  city_metro: string | null;
  city_status: string;
}

/** A resolution, plus the reason a row was written 'unresolved' by the guard rather than by the resolver. */
export type RowResolution = CityResolution & { reason?: string };

export interface CityBackfillSummary {
  scanned: number;
  written: number;
  unchanged: number;
  failed: number;
  byStatus: Record<string, number>;
  nonIndia: number;
  /** Pages read. A run that pages forever is the failure this and `stalled` exist to make visible. */
  pages: number;
  /** The cursor stopped advancing, or the page cap was reached. The run stopped itself rather than looping. */
  stalled: boolean;
  reasons: Array<{ id: string; reason: string }>;
}

export function emptySummary(): CityBackfillSummary {
  return {
    scanned: 0,
    written: 0,
    unchanged: 0,
    failed: 0,
    byStatus: { resolved: 0, unresolved: 0, remote: 0, multi: 0 },
    nonIndia: 0,
    pages: 0,
    stalled: false,
    reasons: [],
  };
}

/** The resolver call for one row, in the shape it expects. */
export function resolveRow(row: CityBackfillRow): RowResolution {
  return resolveCity({
    title: row.title,
    location: row.location,
    description: row.description,
    countryCode: row.country_code,
    remote: row.remote,
  });
}

/**
 * The four columns this row should carry, or null when it already carries them. The city_source CHECK accepts only
 * location/title/description, so a row with no city writes a null source - never the field it was read from.
 */
export function patchFor(row: CityBackfillRow, resolution: CityResolution): CityColumns | null {
  const next: CityColumns = {
    city: resolution.city,
    city_source: resolution.city ? resolution.source : null,
    city_metro: resolution.metro,
    city_status: resolution.status,
  };
  const same =
    row.city === next.city &&
    row.city_source === next.city_source &&
    row.city_metro === next.city_metro &&
    row.city_status === next.city_status;
  return same ? null : next;
}

function csvCell(value: unknown): string {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function csvLine(row: CityBackfillRow, patch: CityColumns): string {
  return [row.id, patch.city, patch.city_source, patch.city_metro, patch.city_status, row.location]
    .map(csvCell)
    .join(",") + "\n";
}

/** The report, including the sentence that stops India-only coverage from being read as a defect later. */
export function summaryLines(summary: CityBackfillSummary, apply: boolean): string[] {
  const status = summary.byStatus;
  return [
    `scanned ${summary.scanned}, ${apply ? "written" : "would write"} ${summary.written}, unchanged ${summary.unchanged}, failed ${summary.failed}`,
    `statuses: resolved ${status.resolved || 0}, unresolved ${status.unresolved || 0}, remote ${status.remote || 0}, multi ${status.multi || 0}`,
    `coverage: India only - ${summary.nonIndia} non-India row(s) were marked unresolved, not guessed. That is the resolver's scope, not a bug in this run.`,
    `pages ${summary.pages}${summary.stalled ? " - STOPPED: the cursor stopped advancing (or the page cap was reached). Re-run with --start-after the last id it printed." : ""}`,
  ];
}

export async function runCityBackfill(
  supabase: any,
  opts: {
    apply?: boolean;
    limit?: number;
    startAfter?: string | null;
    csv?: string | null;
    resolve?: (row: CityBackfillRow) => RowResolution;
    /** A hard stop on pages read. The stalled-cursor guard below is the real defence; this is the belt. */
    maxPages?: number;
  } = {}
): Promise<CityBackfillSummary> {
  const apply = Boolean(opts.apply);
  const maxPages = opts.maxPages ?? 10000;
  const limit = opts.limit ?? Infinity;
  const resolve = opts.resolve ?? resolveRow;
  const summary = emptySummary();
  let lastId: string | null = opts.startAfter ?? null;

  if (opts.csv) fs.writeFileSync(opts.csv, "id,city,city_source,city_metro,city_status,location\n");

  for (;;) {
    const pageSize = Math.min(BATCH, limit - summary.scanned);
    if (pageSize <= 0) break;
    let q = supabase.from("jobs").select(COLUMNS).eq("is_active", true);
    if (lastId) q = q.gt("id", lastId);
    q = q.order("id", { ascending: true }).limit(pageSize);
    const { data, error } = await q;
    if (error) throw new Error(`read failed: ${error.message}`);
    const rows = (data || []) as CityBackfillRow[];
    if (rows.length === 0) break;
    summary.pages += 1;

    // A page that does not advance the cursor is the one failure this loop cannot survive on its own: keyset paging
    // assumes `gt("id", lastId)` moves, and a corpus (or a fake) that answers the same full page forever turns the loop
    // into a microtask storm that starves every timer in the process. Stop and say so instead - the run is resumable
    // from the id it reached, and a caller can see why it stopped rather than watching a hang.
    const pageLastId = rows[rows.length - 1].id;
    if (lastId !== null && pageLastId === lastId) {
      summary.stalled = true;
      summary.reasons.push({ id: pageLastId, reason: "the page did not advance the cursor" });
      break;
    }
    if (summary.pages > maxPages) {
      summary.stalled = true;
      summary.reasons.push({ id: lastId ?? "", reason: `page cap reached (${maxPages})` });
      break;
    }

    for (const row of rows) {
      summary.scanned += 1;
      lastId = row.id;

      let resolution: RowResolution;
      try {
        resolution = resolve(row);
      } catch (err) {
        // One bad row does not fail the batch: it is written as unresolved, with the reason kept for the report.
        const reason = `resolver threw: ${err instanceof Error ? err.message : String(err)}`;
        resolution = { city: null, source: null, metro: null, status: "unresolved", reason };
        summary.reasons.push({ id: row.id, reason });
      }

      summary.byStatus[resolution.status] = (summary.byStatus[resolution.status] || 0) + 1;
      if (String(row.country_code || "").toUpperCase().trim() !== "IN") summary.nonIndia += 1;

      const patch = patchFor(row, resolution);
      if (!patch) {
        summary.unchanged += 1;
        continue;
      }
      if (!apply) {
        summary.written += 1;
        continue;
      }
      if (opts.csv) fs.appendFileSync(opts.csv, csvLine(row, patch));
      const { error: writeError } = await supabase.from("jobs").update(patch).eq("id", row.id);
      if (writeError) {
        summary.failed += 1;
        summary.reasons.push({ id: row.id, reason: `write failed: ${writeError.message}` });
        continue;
      }
      summary.written += 1;
    }

    if (rows.length < pageSize) break;
  }

  return summary;
}

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).");
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const limitArg = args.indexOf("--limit");
  const limit = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;
  const csvArg = args.indexOf("--csv");
  const csv = csvArg >= 0 ? args[csvArg + 1] : null;
  const startArg = args.indexOf("--start-after");
  const startAfter = startArg >= 0 ? args[startArg + 1] : null;

  if (apply && !csv) {
    console.error("--apply needs --csv <path>: a production write with no record of the rows it touched cannot be audited.");
    process.exit(1);
  }

  console.log(apply ? "MODE: apply" : "MODE: dry run (nothing is written; pass --apply to write)");
  if (csv) console.log(`audit CSV: ${csv}`);

  const summary = await runCityBackfill(client(), { apply, limit, startAfter, csv });
  for (const line of summaryLines(summary, apply)) console.log(line);
  if (summary.reasons.length) {
    console.log(`rows that did not take a resolver answer (${summary.reasons.length}):`);
    for (const r of summary.reasons.slice(0, 50)) console.log(`  ${r.id}: ${r.reason}`);
  }
}

const invokedDirectly = process.argv[1] ? process.argv[1].replace(/\\/g, "/").endsWith("scripts/backfill-city.ts") : false;
if (invokedDirectly) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
