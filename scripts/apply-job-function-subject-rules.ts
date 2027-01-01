/**
 * Apply two rule files to public.job_function_title_map and to the live jobs. They decide, and this script only carries the
 * decision.
 *   subject:  scripts/job-function-word-categories.mjs, row 377. Moves a job, and fills one that has no category.
 *   shape:    `confidentMove` in scripts/job-function-title-rules.mjs, row 367. Only moves a job that is in the wrong category.
 * Nothing here empties a category. A title that names no function at all stays where it is, and the run counts it under
 * "names no function".
 *
 *   npx tsx scripts/apply-job-function-subject-rules.ts                                     # dry run: counts and examples
 *   npx tsx scripts/apply-job-function-subject-rules.ts --apply --limit 1000 --log f.jsonl  # stops after 1,000 jobs
 *   npx tsx scripts/apply-job-function-subject-rules.ts --undo f.jsonl                      # puts back each value in the log
 *
 * The map is corrected first, so the ingest stamp places the next job with that title. A live title that is not in the
 * map gets a map row only when a subject rule places it.
 *
 * Cost: one updated job was measured at 48-94 KB of WAL (20261220b), so 1,000 jobs are about 48-94 MB. Use --limit.
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { JOB_FUNCTION_RULE_SOURCE, titleKeyForJobFunction } from "../src/lib/jobs/jobFunctionStamp";
import { confidentMove, namesNoFunction, TITLE_RULE_VERSION } from "./job-function-title-rules.mjs";
import { decideJobFunction, isRoleWordOnly, JOB_FUNCTION_RULES_VERSION } from "./job-function-word-categories.mjs";
import { titleMapHasRuleVersion } from "./utils/jobFunctionTitleMap";

const PAGE = 1000;
const IDS = 100;
const sourceOf = (rule: string) => `${JOB_FUNCTION_RULE_SOURCE}+${rule.split(":")[0]}`;

type Client = { from: (table: string) => any };
type Entry = { category: string | null; section: string | null; rule: string | null; rule_version?: string | null };
type Job = { id: string; title: string | null; job_function_category: string | null; job_function_section: string | null; job_function_source: string | null };
type Values = Omit<Job, "id" | "title">;
type Change = { table: "map"; key: string; was: Entry | null; now: Entry } | { table: "jobs"; id: string; was: Values; now: Values };
type Options = { apply?: boolean; limit?: number; log?: string };

async function rowsOf<T>(query: any): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

const same = (query: any, column: string, value: string | null) => (value === null ? query.is(column, null) : query.eq(column, value));

function subjectEntry(key: string, category: string | null): Entry | null {
  const decided = decideJobFunction(key, category) as Entry & { rule: string };
  return decided.rule.startsWith("subject:") ? decided : null;
}

/** What a title that has this category should say instead, or null to leave it. */
function correction(key: string, category: string | null): Entry | null {
  return subjectEntry(key, category) ?? (category ? (confidentMove(key, category) as Entry | null) : null);
}

export async function run(client: Client, { apply = false, limit = Infinity, log }: Options = {}) {
  if (apply && !log) throw new Error("--apply needs --log <file>: it is the way back");
  const record = (changes: Change[]) => fs.appendFileSync(log!, changes.map((c) => `${JSON.stringify(c)}\n`).join(""));
  const rules: Record<string, { titles: number; jobs: number; examples: string[] }> = {};
  const seen = (rule: string) => (rules[rule] ??= { titles: 0, jobs: 0, examples: [] });
  const live = { jobs: 0, "no category": 0, "category, no section": 0, "role word only": 0 };
  const roleWordOnly = new Set<string>();
  const nameless: Record<string, { jobs: number; examples: string[] }> = {};
  let written = 0;
  const hasVersion = await titleMapHasRuleVersion(client);
  const versioned = (entry: Entry): Entry => (hasVersion ? { ...entry, rule_version: entry.rule!.startsWith("shape:") ? TITLE_RULE_VERSION : JOB_FUNCTION_RULES_VERSION } : entry);

  const writeMap = async (changes: Array<Extract<Change, { table: "map" }>>) => {
    for (const { now } of changes) seen(now.rule!).titles += 1;
    if (!apply || !changes.length) return;
    record(changes);
    await rowsOf(client.from("job_function_title_map").upsert(changes.map(({ key, now }) => ({ title_key: key, ...now })), { onConflict: "title_key" }).select("title_key"));
  };

  const map = new Map<string, Entry>();
  for (let after = ""; ; ) {
    const page = await rowsOf<Entry & { title_key: string }>(
      client.from("job_function_title_map").select(`title_key, category, section, rule${hasVersion ? ", rule_version" : ""}`).gt("title_key", after).order("title_key").limit(PAGE));
    if (!page.length) break;
    after = page[page.length - 1].title_key;
    const changes: Array<Extract<Change, { table: "map" }>> = [];
    for (const { title_key: key, ...was } of page) {
      const now = correction(key, was.category);
      if (now) changes.push({ table: "map", key, was, now: versioned(now) });
      map.set(key, now ?? was);
    }
    await writeMap(changes);
  }

  for (let after = ""; written < limit; ) {
    const query = client.from("jobs").select("id, title, job_function_category, job_function_section, job_function_source").eq("is_active", true).eq("status", "active");
    const page = await rowsOf<Job>((after ? query.gt("id", after) : query).order("id").limit(PAGE));
    if (!page.length) break;
    after = page[page.length - 1].id;
    const newTitles: Array<Extract<Change, { table: "map" }>> = [];
    const changes: Array<Extract<Change, { table: "jobs" }>> = [];
    for (const { id, title, ...was } of page) {
      const key = titleKeyForJobFunction(title);
      live.jobs += 1;
      if (!was.job_function_category) live["no category"] += 1;
      else if (!was.job_function_section) live["category, no section"] += 1;
      if (!key) continue;
      if (!map.has(key)) {
        const now = subjectEntry(key, null);
        if (now) newTitles.push({ table: "map", key, was: null, now: versioned(now) });
        if (now) map.set(key, now);
      }
      // A blank job follows the map, so a title that the map puts in another category is not decided twice.
      const mapped = map.get(key);
      const now = was.job_function_category ? correction(key, was.job_function_category) : mapped?.rule?.startsWith("subject:") ? mapped : null;
      if (!now) {
        const shape = was.job_function_category && namesNoFunction(key);
        if (shape) {
          const count = (nameless[shape] ??= { jobs: 0, examples: [] });
          count.jobs += 1;
          const example = `${key}: ${was.job_function_category}`;
          if (count.examples.length < 10 && !count.examples.includes(example)) count.examples.push(example);
        }
        if (isRoleWordOnly(key, was.job_function_category)) {
          live["role word only"] += 1;
          if (roleWordOnly.size < 50) roleWordOnly.add(key);
        }
        continue;
      }
      if (apply && written + changes.length >= limit) break;
      const rule = seen(now.rule!);
      rule.jobs += 1;
      const example = `${key}: ${was.job_function_category} / ${was.job_function_section} -> ${now.category} / ${now.section}`;
      if (rule.examples.length < 10 && !rule.examples.includes(example)) rule.examples.push(example);
      changes.push({ table: "jobs", id, was, now: { job_function_category: now.category, job_function_section: now.section, job_function_source: sourceOf(now.rule!) } });
    }
    await writeMap(newTitles);
    if (!apply || !changes.length) continue;
    record(changes);
    const groups = new Map<string, Array<Extract<Change, { table: "jobs" }>>>();
    for (const c of changes) {
      const group = JSON.stringify([c.now, c.was.job_function_category]);
      groups.set(group, [...(groups.get(group) ?? []), c]);
    }
    for (const group of groups.values()) {
      for (let i = 0; i < group.length; i += IDS) {
        // The filter repeats the read: a job whose category changed in between is left alone.
        const update = client.from("jobs").update(group[0].now).in("id", group.slice(i, i + IDS).map((c) => c.id));
        written += (await rowsOf(same(update, "job_function_category", group[0].was.job_function_category).select("id"))).length;
      }
    }
    console.log(`  written ${written}`);
  }
  return { written, rules, live, "names no function": nameless, "role word only, first 50 titles": [...roleWordOnly] };
}

export async function undo(client: Client, log: string) {
  let written = 0;
  for (const line of fs.readFileSync(log, "utf8").split("\n").filter(Boolean)) {
    const c = JSON.parse(line) as Change;
    if (c.table === "map") {
      const table = client.from("job_function_title_map");
      await rowsOf((c.was ? table.update(c.was) : table.delete()).eq("title_key", c.key).eq("rule", c.now.rule).select("title_key"));
    } else {
      written += (await rowsOf(client.from("jobs").update(c.was).eq("id", c.id).eq("job_function_source", c.now.job_function_source).select("id"))).length;
    }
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
  if (argv.includes("--undo") && !valueOf("--undo")) throw new Error("--undo needs the log file of the run");
  const client = createClient(url, key, { auth: { persistSession: false } });
  const result = argv.includes("--undo") ? await undo(client, valueOf("--undo")!) : await run(client, { apply: argv.includes("--apply"), limit, log: valueOf("--log") });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err?.message || err); process.exit(1); });
}
