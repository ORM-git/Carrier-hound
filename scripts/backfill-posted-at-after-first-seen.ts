/**
 * Repair live jobs whose posting date is later than the day we first saw them (row 281).
 *
 * The true date is lost: a later crawl wrote over it. The new value is first_seen_at, because the job was posted on that
 * day or before it. Both ingest lanes already use the same rule for a date that is too late. A job with no posting date is
 * left alone, and so is a date that is only some hours late on the same day.
 *
 *   npx tsx scripts/backfill-posted-at-after-first-seen.ts                                  # dry run: counts by source
 *   npx tsx scripts/backfill-posted-at-after-first-seen.ts --apply --limit 1000 --log f.jsonl  # stops after 1,000 rows
 *   npx tsx scripts/backfill-posted-at-after-first-seen.ts --undo f.jsonl                   # puts back each date in the log
 *
 * The log is the way back, so --apply needs it. Each row's old date goes into it before the row is written.
 *
 * Cost: one updated row was measured at 48-94 KB of WAL (20261220b), so 1,000 rows are about 48-94 MB. Use --limit.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

const PAGE = 1000;
const IDS = 100;

type Client = { from: (table: string) => any };
type Row = { id: string; source: string | null; posted_at: string; first_seen_at: string };
type Change = { id: string; was: string; now: string };
type Options = { apply?: boolean; limit?: number; log?: string };

const utcDay = (at: string) => new Date(at).toISOString().slice(0, 10);

async function rowsOf<T>(query: any): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function run(client: Client, { apply = false, limit = Infinity, log }: Options = {}) {
  if (apply && !log) throw new Error("--apply needs --log <file>: it is the way back");
  const bySource: Record<string, number> = {};
  let found = 0;
  let written = 0;
  // PostgREST cannot compare two columns, so the live rows are read in pages and compared here.
  for (let after = ""; written < limit; ) {
    const query = client.from("jobs").select("id, source, posted_at, first_seen_at").eq("is_active", true).eq("status", "active")
      .not("posted_at", "is", null).not("first_seen_at", "is", null);
    const page = await rowsOf<Row>((after ? query.gt("id", after) : query).order("id").limit(PAGE));
    if (!page.length) break;
    after = page[page.length - 1].id;
    const late = page.filter((r) => utcDay(r.posted_at) > utcDay(r.first_seen_at)).slice(0, limit - written);
    const groups = new Map<string, string[]>();
    for (const row of late) {
      found += 1;
      bySource[row.source ?? "(no source)"] = (bySource[row.source ?? "(no source)"] ?? 0) + 1;
      groups.set(row.first_seen_at, [...(groups.get(row.first_seen_at) ?? []), row.id]);
    }
    if (!apply || !late.length) continue;
    fs.appendFileSync(log!, late.map((r) => `${JSON.stringify({ id: r.id, was: r.posted_at, now: r.first_seen_at } satisfies Change)}\n`).join(""));
    for (const [firstSeen, ids] of groups) {
      for (let i = 0; i < ids.length; i += IDS) {
        // The filter repeats the read: a row that a crawl corrected in between is left alone.
        const update = client.from("jobs").update({ posted_at: firstSeen }).in("id", ids.slice(i, i + IDS)).gt("posted_at", firstSeen);
        written += (await rowsOf(update.select("id"))).length;
      }
    }
    console.log(`  written ${written}`);
  }
  return { found, written, bySource };
}

export async function undo(client: Client, log: string) {
  let written = 0;
  for (const line of fs.readFileSync(log, "utf8").split("\n").filter(Boolean)) {
    const { id, was, now } = JSON.parse(line) as Change;
    written += (await rowsOf(client.from("jobs").update({ posted_at: was }).eq("id", id).eq("posted_at", now).select("id"))).length;
  }
  return { written };
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
  const argv = process.argv.slice(2);
  const valueOf = (flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
  const limit = argv.includes("--limit") ? Number(valueOf("--limit")) : Infinity;
  if (!(limit > 0)) throw new Error("--limit needs a number above 0");
  const client = createClient(url, key, { auth: { persistSession: false } });
  if (argv.includes("--undo") && !valueOf("--undo")) throw new Error("--undo needs the log file of the run");
  const result = argv.includes("--undo") ? await undo(client, valueOf("--undo")!) : await run(client, { apply: argv.includes("--apply"), limit, log: valueOf("--log") });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err?.message || err); process.exit(1); });
}
