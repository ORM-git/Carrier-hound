/**
 * Give each live job the section that public.job_function_title_map already holds for its title (row 443).
 *
 * The ingest stamp (20261224b) runs on INSERT only, so nothing writes a section on a row that is already there: a row from
 * before the stamp, from a source that is not in its control list, or with a title that joined the map later. This
 * script reads the same map with the same key, so there is still one classifier. It never changes a section or a
 * category that a row has.
 *
 *   npx tsx scripts/backfill-job-function-section.ts                         # dry run: exact counts, writes nothing
 *   npx tsx scripts/backfill-job-function-section.ts --apply --limit 1000    # stops after 1,000 rows are written
 *   npx tsx scripts/backfill-job-function-section.ts --undo [--limit N]      # puts back every row that --apply wrote
 *   ... --pill-words      first give a mapped title that has a category and no section the section that its own words name
 *   ... --same-words      also give a title that is not in the map the section of a mapped title with the same words
 *
 * --same-words adds rows to the map, so the ingest stamp places the next job with that title too. "The same words" is
 * the classifier's own normaliser. A title is left alone when two mapped titles with its words do not agree.
 *
 * --pill-words (row 368) is for the map's own gap: most jobs with no section have a title that the map files under a
 * category and nothing else. A section is taken only when the title names a pill of exactly one section of that category,
 * by the matcher that fills job_function_pill_map. "Registered Nurse" names none, because the taxonomy has no section for
 * nursing, and it stays as it is. --undo takes these sections out of the map again, unless it is given a --limit.
 *
 * Cost: one updated row was measured at 48-94 KB of WAL (20261220b), so 1,000 rows are about 48-94 MB. Use --limit.
 */
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { JOB_FUNCTION_RULE_SOURCE, sectionVerdict, titleKeyForJobFunction, type JobFunctionMap } from "../src/lib/jobs/jobFunctionStamp";
import taxonomyFile from "../data/jobright-job-function-taxonomy.json";
import { buildSectionIndex, normalizeTitle, resolvePill } from "./job-function-pill-map.mjs";
import { isLeadershipTitle, leadershipSectionFor, SENIORITY_WORDS } from "./job-function-word-categories.mjs";
import { titleMapHasRuleVersion } from "./utils/jobFunctionTitleMap";

// The way back is in the row itself. FILLED: the row had no category, section or source. SECTION_ONLY is added to the
// source that the row had.
const FILLED = `${JOB_FUNCTION_RULE_SOURCE}+section-fill`;
const SECTION_ONLY = "+section-only";
const SAME_WORDS_VERSION = "same-words-2027-01-01.v1";
// The map row says it in its own rule, so the way back is in the row here too. The version is part of it.
const PILL_SECTION = "+pill-section-2027-01-02.v1";
const MAP_PAGE = 1000;
const PAGE = 500;
const IDS = 100;

type Client = { from: (table: string) => any };
type Row = { id: string; title: string | null; source: string | null; job_function_category: string | null; job_function_source: string | null };
type Groups = Map<string, { values: Record<string, string | null>; ids: string[]; guard: (query: any) => any }>;
type MapRow = { title_key: string; category: string | null; section: string | null; rule: string | null };
type Options = { apply?: boolean; undo?: boolean; sameWords?: boolean; pillWords?: boolean; limit?: number };

const live = (query: any) => query.eq("is_active", true).eq("status", "active");

async function rowsOf<T>(query: any): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/** The seniority flag is in the key because the 24 Dec rules read words such as "chief", and the normaliser drops them. */
export function wordsKey(titleKey: string): string {
  const { norm } = normalizeTitle(titleKey);
  return norm ? `${SENIORITY_WORDS.test(titleKey)}|${norm}` : "";
}

const TAXONOMY = taxonomyFile.taxonomy as Record<string, Record<string, string[]>>;
const PILLS = buildSectionIndex(TAXONOMY);

/** The section whose pills the title names, when exactly one section of its category has one. Else null. */
export function sectionFromPills(titleKey: string, category: string | null): string | null {
  if (!category) return null;
  // A leadership title goes under the category's leadership section or nowhere: its noun names the team, not the job.
  if (isLeadershipTitle(titleKey)) return leadershipSectionFor(titleKey, category)?.section ?? null;
  const named = Object.keys(TAXONOMY[category] ?? {}).filter((section) => resolvePill(titleKey, category, section, PILLS));
  return named.length === 1 ? named[0] : null;
}

/** Fill the map's own missing sections, in `map` always and in the table with --apply. */
async function fillMapFromPills(client: Client, map: JobFunctionMap, apply: boolean) {
  const examples: string[] = [];
  let titles = 0;
  for (let after = ""; ; ) {
    const page = await rowsOf<MapRow>(
      client.from("job_function_title_map").select("title_key, category, section, rule").gt("title_key", after).order("title_key").limit(MAP_PAGE));
    if (!page.length) return { titles, examples };
    after = page[page.length - 1].title_key;
    const filled: MapRow[] = [];
    for (const row of page) {
      const section = row.section ? null : sectionFromPills(row.title_key, row.category);
      if (!section) continue;
      map.set(row.title_key, { category: row.category, section });
      if (examples.length < 20) examples.push(`${row.title_key} -> ${row.category} / ${section}`);
      filled.push({ ...row, section, rule: `${row.rule ?? ""}${PILL_SECTION}` });
    }
    titles += filled.length;
    if (apply && filled.length) await rowsOf(client.from("job_function_title_map").upsert(filled, { onConflict: "title_key" }).select("title_key"));
  }
}

/** Take out of the map every section that --pill-words put in. */
async function undoMapPills(client: Client): Promise<number> {
  let titles = 0;
  for (let after = ""; ; ) {
    const page = await rowsOf<MapRow>(
      client.from("job_function_title_map").select("title_key, category, section, rule").like("rule", `%${PILL_SECTION}`).gt("title_key", after).order("title_key").limit(MAP_PAGE));
    if (!page.length) return titles;
    after = page[page.length - 1].title_key;
    const back = page.map((row) => ({ ...row, section: null, rule: row.rule!.slice(0, -PILL_SECTION.length) || null }));
    titles += (await rowsOf(client.from("job_function_title_map").upsert(back, { onConflict: "title_key" }).select("title_key"))).length;
  }
}

/** The whole map, in pages. A read by title is not safe here: a title can hold the quotes and commas that a list filter uses. */
async function loadMap(client: Client): Promise<JobFunctionMap> {
  const map: JobFunctionMap = new Map();
  for (let after = ""; ; ) {
    const page = await rowsOf<{ title_key: string; category: string | null; section: string | null }>(
      client.from("job_function_title_map").select("title_key, category, section").gt("title_key", after).order("title_key").limit(1000));
    if (!page.length) return map;
    for (const { title_key, category, section } of page) map.set(title_key, { category, section });
    after = page[page.length - 1].title_key;
  }
}

/** Each set of words in the map, with its one decision, or null when the mapped titles do not agree. */
function byWords(map: JobFunctionMap): Map<string, { category: string | null; section: string | null } | null> {
  const words: ReturnType<typeof byWords> = new Map();
  for (const [title, entry] of map) {
    const key = wordsKey(title);
    const seen = words.get(key);
    if (key) words.set(key, seen === undefined || (seen?.category === entry.category && seen?.section === entry.section) ? entry : null);
  }
  return words;
}

/** Update rows in groups that share the same new values. `guard` repeats the condition of the read, so a row that changed since is left alone. */
async function updateGroups(client: Client, groups: Groups): Promise<number> {
  let written = 0;
  for (const { values, ids, guard } of groups.values()) {
    for (let i = 0; i < ids.length; i += IDS) {
      written += (await rowsOf(guard(client.from("jobs").update(values).in("id", ids.slice(i, i + IDS))).select("id"))).length;
    }
  }
  return written;
}

async function undo(client: Client, limit: number): Promise<number> {
  let written = 0;
  for (let after = ""; written < limit; ) {
    const query = client.from("jobs").select("id, job_function_source").or(`job_function_source.eq."${FILLED}",job_function_source.like."*${SECTION_ONLY}"`);
    const page = await rowsOf<Row>((after ? query.gt("id", after) : query).order("id").limit(Math.min(PAGE, limit - written)));
    if (!page.length) break;
    after = page[page.length - 1].id;
    const groups: Groups = new Map();
    for (const row of page) {
      const source = row.job_function_source!;
      const values: Record<string, string | null> = source === FILLED
        ? { job_function_category: null, job_function_section: null, job_function_source: null }
        : { job_function_section: null, job_function_source: source.slice(0, -SECTION_ONLY.length) || null };
      const group = groups.get(source) ?? { values, ids: [], guard: (q: any) => q.eq("job_function_source", source) };
      groups.set(source, group).get(source)!.ids.push(row.id);
    }
    written += await updateGroups(client, groups);
  }
  return written;
}

export async function run(client: Client, { apply = false, undo: back = false, sameWords = false, pillWords = false, limit = Infinity }: Options = {}) {
  // The map first: while it still holds a section, the ingest stamp would give that section to the next job.
  if (back) {
    const mapTitles = limit === Infinity ? await undoMapPills(client) : 0;
    return { written: await undo(client, limit), mapTitles };
  }
  const { count, error } = await live(client.from("jobs").select("id", { count: "exact", head: true }));
  if (error) throw new Error(error.message);
  const map = await loadMap(client);
  const pillSections = pillWords ? await fillMapFromPills(client, map, apply) : null;
  const words = sameWords ? byWords(map) : null;
  const total = { live: count as number, "without section": 0, fill: 0, "same-words": 0, "category-differs": 0, "title-has-no-section": 0, "title-not-in-map": 0 };
  const bySource: Record<string, number> = {};
  const examples: string[] = [];
  let written = 0;
  const hasVersion = apply && sameWords && (await titleMapHasRuleVersion(client));

  for (let after = ""; written < limit; ) {
    const query = live(client.from("jobs").select("id, title, source, job_function_category, job_function_source")).is("job_function_section", null);
    const page = await rowsOf<Row>((after ? query.gt("id", after) : query).order("id").limit(apply ? Math.min(PAGE, limit - written) : PAGE));
    if (!page.length) break;
    after = page[page.length - 1].id;
    const newTitles = new Map<string, { title_key: string; category: string; section: string; rule: string }>();
    const groups: Groups = new Map();
    for (const row of page) {
      const key = titleKeyForJobFunction(row.title);
      const twin = !map.has(key) && words ? words.get(wordsKey(key)) : undefined;
      const hit = map.get(key) ?? twin ?? undefined;
      const verdict = sectionVerdict(row.job_function_category, hit);
      total["without section"] += 1;
      bySource[row.source ?? "(no source)"] = (bySource[row.source ?? "(no source)"] ?? 0) + 1;
      total[verdict === "fill" && twin ? "same-words" : verdict] += 1;
      if (verdict !== "fill") continue;
      const { category, section } = hit as { category: string; section: string };
      if (twin) {
        if (examples.length < 20) examples.push(`${row.title} -> ${category} / ${section}`);
        newTitles.set(key, { title_key: key, category, section, rule: "same-words" });
      }
      const had = row.job_function_category;
      const source = had ? `${row.job_function_source ?? ""}${SECTION_ONLY}` : FILLED;
      const id = [category, section, source, had].join("|");
      const group = groups.get(id) ?? {
        values: { job_function_category: category, job_function_section: section, job_function_source: source },
        ids: [],
        guard: (q: any) => (had ? q.eq("job_function_category", had) : q.is("job_function_category", null)).is("job_function_section", null),
      };
      groups.set(id, group).get(id)!.ids.push(row.id);
    }
    if (!apply) continue;
    if (newTitles.size) await rowsOf(client.from("job_function_title_map").upsert(hasVersion ? [...newTitles.values()].map((row) => ({ ...row, rule_version: SAME_WORDS_VERSION })) : [...newTitles.values()], { onConflict: "title_key", ignoreDuplicates: true }).select("title_key"));
    written += await updateGroups(client, groups);
    console.log(`  written ${written}`);
  }
  return { written, total, bySource, examples, pillSections: pillSections ?? undefined };
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
  const argv = process.argv.slice(2);
  const limitAt = argv.indexOf("--limit");
  const limit = limitAt < 0 ? Infinity : Number(argv[limitAt + 1]);
  if (!(limit > 0)) throw new Error("--limit needs a number above 0");
  const options = { apply: argv.includes("--apply"), undo: argv.includes("--undo"), sameWords: argv.includes("--same-words"), pillWords: argv.includes("--pill-words"), limit };
  const result = await run(createClient(url, key, { auth: { persistSession: false } }), options);
  console.log(JSON.stringify(result, null, 2));
  if (!options.apply && !options.undo && result.total) {
    const pct = (n: number) => `${((100 * n) / result.total!.live).toFixed(1)}%`;
    const have = result.total.live - result.total["without section"];
    console.log(`dry run, nothing written. Coverage now ${pct(have)}, target ${pct(have + result.total.fill + result.total["same-words"])}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err?.message || err); process.exit(1); });
}
