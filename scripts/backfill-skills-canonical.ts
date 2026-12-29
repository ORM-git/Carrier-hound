/**
 * scripts/backfill-skills-canonical.ts
 *
 * Fills public.jobs.skills_canonical for rows that do not have it yet, using the same extractor the scorer uses
 * (extractSkillsFromJob) and the same key two skills are compared by (skillMatchKey). One implementation, so the column
 * and the score cannot disagree about what a posting requires.
 *
 * Why a script and not one SQL statement: the extractor is TypeScript over SKILLS_TAXONOMY and the alias table.
 * Re-expressing it as SQL regexes would create the second list this change exists to avoid, and the two would drift.
 *
 * What it writes: the canonical MATCH keys, lowercased and alias-normalised (ReactJS -> react), de-duplicated and
 * sorted. Retrieval reads this column; display keeps reading jobs.skills.
 *
 * Idempotent and resumable:
 *  - only rows where skills_canonical IS NULL are read, so a finished row is never re-read;
 *  - a row whose text yields no skill is written as an empty array, which is a decision, not a gap: it marks the row
 *    done so the next run does not read it again;
 *  - one UPDATE per row, so an interrupted run resumes where it stopped.
 *
 * Sharding: --shard N --total-shards M keeps 1/M of the rows, chosen by a stable hash of the id. It is applied in this
 * process, not in SQL, because PostgREST cannot express a hash of a column - the alternative was a SQL backfill that
 * re-expresses the extractor, which is the thing this script exists to avoid. Every shard therefore reads the rows that
 * are still unfilled and writes only its own slice; run the shards one after another and each later one finds less work.
 *
 * Usage:
 *   npx tsx scripts/backfill-skills-canonical.ts                                  # dry run: counts only
 *   npx tsx scripts/backfill-skills-canonical.ts --apply                          # write, whole table
 *   npx tsx scripts/backfill-skills-canonical.ts --apply --shard 0 --total-shards 12
 *   npx tsx scripts/backfill-skills-canonical.ts --apply --limit 5000             # a bounded trial
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { extractSkillsFromJob, fnv1aHex, skillMatchKey, type StandardJobScoringInput } from "../src/lib/matcher/scoring";

dotenv.config({ path: ".env.local" });

const BATCH = 500;
const DESCRIPTION_CHARS = 8000;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const num = (flag: string, fallback: number) => {
  const i = args.indexOf(flag);
  return i >= 0 ? Number(args[i + 1]) : fallback;
};
const LIMIT = num("--limit", Infinity);
const SHARD = num("--shard", 0);
const TOTAL_SHARDS = Math.max(1, num("--total-shards", 1));

if (!Number.isInteger(SHARD) || SHARD < 0 || SHARD >= TOTAL_SHARDS) {
  console.error(`--shard must be 0..${TOTAL_SHARDS - 1}`);
  process.exit(1);
}

/** The canonical array for one row. Pure, so the mapping is testable without a database. */
export function canonicalSkillsFor(row: {
  title?: string | null;
  skills?: string[] | null;
  category?: string | null;
  description?: string | null;
  body?: string | null;
}): string[] {
  const body = (row.body ?? row.description ?? "").slice(0, DESCRIPTION_CHARS);
  const evidenced = extractSkillsFromJob({
    title: row.title ?? "",
    description: body,
    skills: Array.isArray(row.skills) ? row.skills : [],
    category: row.category ?? "",
  } as StandardJobScoringInput);
  const keys = new Set<string>();
  for (const skill of evidenced) {
    const key = skillMatchKey(skill);
    if (key) keys.add(key);
  }
  return Array.from(keys).sort();
}

/** Stable shard for an id: the same id always lands in the same shard. */
export function shardOf(id: string, totalShards: number): number {
  return parseInt(fnv1aHex(id).slice(0, 8), 16) % totalShards;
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
  const supabase = client();
  const label = `shard ${SHARD}/${TOTAL_SHARDS}${Number.isFinite(LIMIT) ? `, limit ${LIMIT}` : ""}`;
  console.log(`[skills-canonical] ${APPLY ? "APPLY" : "DRY RUN"} - ${label}`);

  const pending = async () => {
    const { count, error } = await supabase
      .from("jobs")
      .select("id", { count: "exact", head: true })
      .is("skills_canonical", null);
    if (error) throw new Error(`count failed: ${error.message}`);
    return count ?? null;
  };

  const before = await pending();
  console.log(`[skills-canonical] rows with no canonical array before: ${before ?? "unknown"}`);

  let read = 0;
  let written = 0;
  let empty = 0;
  let lastId: string | null = null;

  for (;;) {
    // Keyset paging on id, so a page cannot be skipped or repeated while rows are being written.
    let query = supabase
      .from("jobs")
      .select("id, title, skills, category, description, job_descriptions(description_text)")
      .is("skills_canonical", null)
      .order("id", { ascending: true })
      .limit(BATCH);
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) throw new Error(`read failed: ${error.message}`);
    const rows = data ?? [];
    if (rows.length === 0) break;

    for (const row of rows as any[]) {
      lastId = row.id;
      read += 1;
      if (shardOf(row.id, TOTAL_SHARDS) !== SHARD) continue;
      if (read > LIMIT) break;
      const body = Array.isArray(row.job_descriptions) ? row.job_descriptions[0]?.description_text ?? null : null;
      const canonical = canonicalSkillsFor({ ...row, body });
      if (canonical.length === 0) empty += 1;
      if (!APPLY) continue;
      const { error: writeError } = await supabase.from("jobs").update({ skills_canonical: canonical }).eq("id", row.id);
      if (writeError) throw new Error(`write failed for ${row.id}: ${writeError.message}`);
      written += 1;
    }
    if (read > LIMIT) break;
  }

  console.log(
    `[skills-canonical] read ${read} row(s), ${APPLY ? `wrote ${written}` : "would write the shard's rows"}, ` +
      `${empty} yielded no skill (written as an empty array, which marks them done)`
  );
  if (APPLY) console.log(`[skills-canonical] rows with no canonical array after: ${(await pending()) ?? "unknown"}`);
}

// Run only when executed, so the pure helpers above can be imported by a test without opening a connection.
const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((err) => {
    console.error(`[skills-canonical] failed: ${err?.message || err}`);
    process.exit(1);
  });
}
