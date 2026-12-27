/**
 * scripts/repair-stub-scoring-inputs.ts
 *
 * Row 475's repair. Some rows hold a long body and a `scoring_inputs` value that was derived from a shorter text: the
 * body was protected from that text and the value was not. This derives the value again from the stored body, for those
 * rows only, with the ingest's own functions.
 *
 * The sets, from stored state alone:
 *   A            the value's `from` is less than the trimmed stored body, and the body can be derived from.
 *   B            the rows of A where shouldRederiveScoringInputs says no: the body did not double and grow by 200.
 *   A without B  the rest: the body is at least twice the recorded length and at least 200 longer. This is the set that
 *                is written, because no visit repairs it: the ingest derives an existing row again only when its body is
 *                replaced or its title changes. B is mostly postings that were edited a little shorter, so its values are
 *                mostly right. Known limit: a long snippet on a body under twice its size stays in B, not repaired.
 *
 * It writes nothing unless it is told to. The report comes first, and `--limit` is the count that a person read in it:
 * when the count of rows that can be repaired differs from that number in either direction - more, or fewer - nothing
 * is written. It is not a ceiling.
 *
 * Usage:
 *   tsx scripts/repair-stub-scoring-inputs.ts                      # report only, every active row
 *   tsx scripts/repair-stub-scoring-inputs.ts --source oracle,icims
 *   tsx scripts/repair-stub-scoring-inputs.ts --write --limit 500
 *   Each takes --record <file>: one JSON line per row, with the value before and after. Default: ./scoring-repair-<time>.jsonl
 *
 * The run order is: report, read the `onlyAStubStored` count, and only then write. It must read zero, and the script
 * will not stop you if it does not - the count is printed, not enforced. A control that prints and does not stop is a
 * control that depends on someone reading it.
 *
 * It has to read the stored body of each row that it looks at, because no column holds a length that is always there.
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import * as fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { DESCRIPTION_STUB_FLOOR } from "./adapters/descriptionFetch";
import { extractTopKeywords } from "./utils/sanitizer";
import { rowSkillsForIngest } from "../src/lib/ingest/rowSkills";
import { SCORING_INPUTS_MIN_BODY, readScoringInputs, scoringInputsForIngestRow, shouldRederiveScoringInputs, type ScoringInputs } from "../src/lib/jobs/scoringInputs";

const SETS = ["A", "B", "A without B"] as const;
export type RepairSet = (typeof SETS)[number];
/** The one line that decides which rows are written. The report always covers A, B and the difference. */
export const WRITE_SET: RepairSet = "A without B";

/** Main's earlier production count, 27 Dec 2026. The report compares with it; nothing depends on it. */
export const EARLIER_COUNT = 561;
const PAGE = 1000; // PostgREST's own default ceiling
const IDS = 100; // the id list travels in the query string

interface Row {
  id: string;
  source: string | null;
  title: string | null;
  company: string | null;
  category: string | null;
  skills: string[] | null;
  top_keywords: string[] | null;
  scoring_inputs: unknown;
}

const emptyCounts = () => ({
  rows: 0, bySource: {} as Record<string, number>, skillsChange: 0, yearsChange: 0, eitherChanges: 0, onlyLengthChanges: 0,
  statesNothing: 0, storedSkillsDiffer: 0, storedKeywordsDiffer: 0,
});
export type SetCounts = ReturnType<typeof emptyCounts>;
export interface RepairReport {
  sets: Record<RepairSet, SetCounts>;
  /** Scored from a stub, and nothing longer is stored: a description problem, listed and left alone. */
  onlyAStubStored: number;
  /** Values from before 18 Dec carry no length, so nothing can be said about them: out of scope. */
  noLength: number;
  written: number;
  movedMeanwhile: number;
}

const same = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) =>
  JSON.stringify([...(a ?? [])].sort()) === JSON.stringify([...(b ?? [])].sort());

async function read<T>(what: string, query: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(`${what} failed: ${error.message}`);
  return (data ?? []) as T[];
}

export async function repairStubScoringInputs(
  supabase: SupabaseClient,
  options: { write?: boolean; limit?: number; sources?: string[]; recordPath: string; log?: (line: string) => void }
): Promise<RepairReport> {
  const log = options.log ?? console.log;
  if (options.write && !(Number.isInteger(options.limit) && options.limit! > 0)) {
    throw new Error("--write needs --limit <the count that the report gave>.");
  }
  // Appended line by line, before and after each write, so a run that stops halfway still leaves its record.
  const record = (line: Record<string, unknown>) => fs.appendFileSync(options.recordPath, `${JSON.stringify(line)}\n`);
  const report: RepairReport = {
    sets: { A: emptyCounts(), B: emptyCounts(), "A without B": emptyCounts() },
    onlyAStubStored: 0, noLength: 0, written: 0, movedMeanwhile: 0,
  };
  const repairs: Array<{ row: Row; after: ScoringInputs }> = [];

  // Paged by id: a filter on the JSON length would make one statement read the whole table.
  for (let last = ""; ; ) {
    let query = supabase.from("jobs").select("id, source, title, company, category, skills, top_keywords, scoring_inputs")
      .eq("is_active", true).eq("status", "active").not("scoring_inputs", "is", null).order("id").limit(PAGE);
    if (options.sources) query = query.in("source", options.sources);
    if (last) query = query.gt("id", last);
    const page = await read<Row>("The scan", query);
    if (page.length === 0) break;
    last = page[page.length - 1].id;

    for (let i = 0; i < page.length; i += IDS) {
      const rows = page.slice(i, i + IDS);
      const bodies = new Map(
        (await read<{ job_id: string; description_text: string | null }>("The body read", supabase.from("job_descriptions").select("job_id, description_text").in("job_id", rows.map((r) => r.id))))
          .map((b) => [b.job_id, (b.description_text ?? "").trim()])
      );
      for (const row of rows) {
        const before = readScoringInputs(row.scoring_inputs);
        if (before?.from === undefined) {
          report.noLength += 1;
          continue;
        }
        const body = bodies.get(row.id) ?? "";
        const about = { id: row.id, source: row.source, bodyChars: body.length, before: row.scoring_inputs };
        if (body.length < SCORING_INPUTS_MIN_BODY || before.from >= body.length) {
          if (before.from < DESCRIPTION_STUB_FLOOR) {
            report.onlyAStubStored += 1;
            record({ group: "only a stub is stored", ...about });
          }
          continue;
        }
        const set: RepairSet = shouldRederiveScoringInputs(before, body.length) ? "A without B" : "B";
        const counts = [report.sets.A, report.sets[set]];
        const count = (key: Exclude<keyof SetCounts, "bySource">) => counts.forEach((c) => (c[key] += 1));
        count("rows");
        for (const c of counts) c.bySource[row.source ?? "unknown"] = (c.bySource[row.source ?? "unknown"] ?? 0) + 1;

        // The stored skills list is not an input. It came from the same short text, and would carry it into the new value.
        const source = { title: row.title, description: body, company: row.company };
        const skills = rowSkillsForIngest(source);
        if (!same(row.skills, skills)) count("storedSkillsDiffer");
        if (!same(row.top_keywords, extractTopKeywords(row.title ?? "", body, [], 8))) count("storedKeywordsDiffer");
        const { scoring_inputs: after } = scoringInputsForIngestRow({ ...source, skills }, row.category ?? "");
        if (!after) {
          count("statesNothing");
          record({ group: "the stored body states nothing", set, ...about });
          continue;
        }
        const skillsChange = !same(before.skills, after.skills);
        const yearsChange = before.requiredYearsMin !== after.requiredYearsMin;
        if (skillsChange) count("skillsChange");
        if (yearsChange) count("yearsChange");
        count(skillsChange || yearsChange ? "eitherChanges" : "onlyLengthChanges");
        const inWriteSet = set === WRITE_SET;
        record({ group: inWriteSet ? "repair" : "reported only", set, ...about, after, skillsChange, yearsChange });
        if (inWriteSet) repairs.push({ row, after });
      }
    }
  }

  log(`${options.write ? "WRITE" : "REPORT ONLY - nothing is written"}. Record: ${options.recordPath}`);
  log(`sources: ${options.sources?.join(", ") ?? "all"}`);
  for (const name of SETS) {
    const c = report.sets[name];
    const difference = c.rows - EARLIER_COUNT;
    log(`set ${name}: ${c.rows} rows, ${difference === 0 ? "the same as" : `${Math.abs(difference)} ${difference > 0 ? "more" : "fewer"} than`} the earlier count of ${EARLIER_COUNT}`);
    for (const [source, rows] of Object.entries(c.bySource).sort((a, b) => b[1] - a[1])) log(`  ${source}: ${rows}`);
    log(`  skills change: ${c.skillsChange}`);
    log(`  required years change (requiredYearsMin, inside the value): ${c.yearsChange}`);
    log(`  either changes: ${c.eitherChanges}`);
    log(`  only the recorded length changes: ${c.onlyLengthChanges}`);
    log(`  left alone, the stored body states nothing: ${c.statesNothing}`);
    log(`  not written, jobs.skills differs from the stored body's: ${c.storedSkillsDiffer}`);
    log(`  not written, jobs.top_keywords differs from the stored body's: ${c.storedKeywordsDiffer}`);
  }
  log(`left alone, scored from under ${DESCRIPTION_STUB_FLOOR} characters and nothing longer is stored: ${report.onlyAStubStored}`);
  log(`out of scope, no recorded length: ${report.noLength}`);
  log(`write set: ${WRITE_SET}. Rows to repair: ${repairs.length}`);
  if (repairs.length === 0) log("Nothing to repair.");
  if (!options.write) return report;
  // A second run over an already-repaired table has nothing to write, so there is no write to guard:
  // it reports and returns. The limit check below is for runs that would actually write something.
  if (repairs.length === 0) return report;
  // Inequality in BOTH directions, not a ceiling (reviewer, 28 Dec 2026). --limit is the count a
  // person read in the report, so a number that does not match it is an error whichever way it is
  // wrong: a larger one would let a population that grew between the report and the write through
  // silently, which is the case this guard exists to catch. A ceiling cannot be misread at 2am; an
  // exact count cannot be either.
  if (repairs.length !== options.limit!) {
    throw new Error(
      `the report gave ${repairs.length} rows and --limit is ${options.limit}. --limit must be the count the report gave, exactly. Nothing was written. Read the report again.`
    );
  }

  for (const { row, after } of repairs) {
    // Holds only while the row still has the value that was read, so a visit in between is never written over.
    const updated = await read<{ id: string }>(
      `The write of ${row.id}, after ${report.written} rows,`,
      supabase.from("jobs").update({ scoring_inputs: after }).eq("id", row.id).eq("scoring_inputs", JSON.stringify(row.scoring_inputs)).select("id")
    );
    const landed = updated.length > 0;
    report[landed ? "written" : "movedMeanwhile"] += 1;
    record({ group: landed ? "written" : "changed meanwhile, not written", id: row.id });
  }
  log(`written: ${report.written}`);
  log(`changed by a visit meanwhile, not written: ${report.movedMeanwhile}`);
  return report;
}

async function main() {
  const value = (name: string) => {
    const at = process.argv.indexOf(`--${name}`);
    return at === -1 ? undefined : process.argv[at + 1];
  };
  dotenv.config({ path: ".env.local" });
  dotenv.config();
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
  await repairStubScoringInputs(createClient(url, key, { auth: { persistSession: false } }), {
    write: process.argv.includes("--write"),
    limit: Number(value("limit")),
    sources: value("source")?.split(",").map((name) => name.trim()).filter(Boolean),
    recordPath: value("record") ?? `scoring-repair-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
