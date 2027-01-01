/**
 * Give a live job with no company_id the company that has exactly its name (row 190).
 *
 *   npx tsx scripts/backfill-job-company-id.ts                                     # dry run: counts, writes nothing
 *   npx tsx scripts/backfill-job-company-id.ts --apply --limit 1000 --log f.jsonl  # stops after 1,000 jobs are written
 *   npx tsx scripts/backfill-job-company-id.ts --undo f.jsonl                      # empties company_id on the logged jobs
 *
 * The rule is resolveCompaniesByExactName, the one the ingest uses. A name that two companies share, or that no company
 * has, is counted and left empty. No company is created and no company_id that a job has is changed.
 *
 * Cost: one updated job was measured at 48-94 KB of WAL (20261220b), so 1,000 jobs are about 48-94 MB. Use --limit.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { companyNameKey, resolveCompaniesByExactName } from "../src/lib/companies/companyByExactName";

const PAGE = 500;
const IDS = 100;

type Client = { from: (table: string) => any };
type Job = { id: string; company: string | null; source: string | null };
type Options = { apply?: boolean; limit?: number; log?: string };

async function rowsOf<T>(query: any): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

export async function run(client: Client, { apply = false, limit = Infinity, log }: Options = {}) {
  if (apply && !log) throw new Error("--apply needs --log <file>: it is the way back");
  const known = new Map<string, string | null>();
  const total = { "without company": 0, fill: 0, "no single match": 0, "no name": 0 };
  const fillBySource: Record<string, number> = {};
  const examples = new Map<string, string>();
  let written = 0;

  for (let after = ""; written < limit; ) {
    const query = client.from("jobs").select("id, company, source").eq("is_active", true).eq("status", "active").is("company_id", null);
    const page = await rowsOf<Job>((after ? query.gt("id", after) : query).order("id").limit(PAGE));
    if (!page.length) break;
    after = page[page.length - 1].id;
    const failed = await resolveCompaniesByExactName(client, page.map((job) => job.company), known);
    if (failed) throw new Error(`companies: ${failed}`);

    const idsByCompany = new Map<string, string[]>();
    for (const job of page) {
      total["without company"] += 1;
      const key = companyNameKey(job.company);
      const company = known.get(key);
      if (!company) {
        total[key ? "no single match" : "no name"] += 1;
        continue;
      }
      total.fill += 1;
      fillBySource[job.source ?? "(no source)"] = (fillBySource[job.source ?? "(no source)"] ?? 0) + 1;
      if (examples.size < 20) examples.set(key, `${job.company} -> ${company}`);
      idsByCompany.set(company, [...(idsByCompany.get(company) ?? []), job.id]);
    }
    if (!apply) continue;
    for (const [company, ids] of idsByCompany) {
      for (let i = 0; i < ids.length && written < limit; i += IDS) {
        const chunk = ids.slice(i, i + Math.min(IDS, limit - written));
        // Logged before the write, so a crash between the two leaves a line that --undo can skip, never a lost row.
        fs.appendFileSync(log!, `${JSON.stringify({ company, ids: chunk })}\n`);
        // Only a row that is still empty is written: an ingest may have filled it since the read.
        written += (await rowsOf(client.from("jobs").update({ company_id: company }).in("id", chunk).is("company_id", null).select("id"))).length;
      }
    }
    console.log(`  written ${written}`);
  }
  return { written, total, fillBySource, examples: [...examples.values()] };
}

/** Empties company_id where the job still has the company that the log says this script gave it. */
export async function undo(client: Client, log: string) {
  let written = 0;
  for (const line of fs.readFileSync(log, "utf8").split("\n").filter(Boolean)) {
    const { company, ids } = JSON.parse(line) as { company: string; ids: string[] };
    written += (await rowsOf(client.from("jobs").update({ company_id: null }).in("id", ids).eq("company_id", company).select("id"))).length;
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
  const undoLog = argv.includes("--undo") ? valueOf("--undo") : undefined;
  if (argv.includes("--undo") && !undoLog) throw new Error("--undo needs the log file");
  const apply = argv.includes("--apply");
  console.log(JSON.stringify(undoLog ? await undo(client, undoLog) : await run(client, { apply, limit, log: valueOf("--log") }), null, 2));
  if (!apply && !undoLog) console.log("dry run, nothing written");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err?.message || err); process.exit(1); });
}
