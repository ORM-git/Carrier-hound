/**
 * scripts/backfill-job-skills.ts
 *
 * One-off backfill: fill public.jobs.skills for active rows that have none, using the same
 * deterministic matcher the ingest path now uses (src/lib/jobs/skillExtraction.ts).
 *
 * Why a script and not one SQL statement: the matcher is one implementation over one list
 * (SKILLS_TAXONOMY). Re-expressing it as SQL regexes would create the second list this whole
 * change exists to avoid, and the two would drift silently. So this is one command, with the
 * pre-check and post-check counts printed around it.
 *
 * Idempotent and safe to re-run:
 *  - only rows with an empty/NULL skills array are considered,
 *  - a row whose text yields no skills is left untouched (and counted),
 *  - each batch is a single UPDATE by id, so an interrupted run resumes where it stopped.
 *
 * Usage:
 *   npx tsx scripts/backfill-job-skills.ts                 # dry run: counts only, writes nothing
 *   npx tsx scripts/backfill-job-skills.ts --apply         # write
 *   npx tsx scripts/backfill-job-skills.ts --apply --limit 5000
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { extractJobSkills } from "../src/lib/jobs/skillExtraction";

dotenv.config({ path: ".env.local" });

const BATCH = 500;
/** Recorded on every row this pass writes; the undo filter in the migration matches it. */
const EXTRACTOR_PASS = "extract-2026-12-24.v1";
const DESCRIPTION_CHARS = 8000;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = args.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).");
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

async function countState(supabase: any) {
  const { count: active } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true);
  const { count: missing } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true)
    .or("skills.is.null,skills.eq.{}");
  const { count: withSkills } = await supabase
    .from("jobs")
    .select("id", { count: "exact", head: true })
    .eq("is_active", true)
    .not("skills", "is", null)
    .neq("skills", "{}");
  return { active: active ?? 0, missing: missing ?? 0, withSkills: withSkills ?? 0 };
}

async function main() {
  const supabase = client();
  const before = await countState(supabase);
  console.log(`active rows: ${before.active}, without skills: ${before.missing}, with skills: ${before.withSkills}`);
  console.log(APPLY ? "MODE: apply" : "MODE: dry run (nothing is written; pass --apply to write)");

  let scanned = 0;
  let filled = 0;
  let emptyText = 0;
  let noMatch = 0;
  let lastId: string | null = null;
  // The keyset cursor must follow the last row PROCESSED, not the last row read: when --limit stops us mid-batch the
  // rest of that batch has not been looked at, and advancing past it would skip those rows on the next run.
  let lastProcessedId: string | null = null;

  for (;;) {
    let q = supabase
      .from("jobs")
      .select("id, title, description, skills")
      .eq("is_active", true)
      .or("skills.is.null,skills.eq.{}")
      .order("id", { ascending: true })
      .limit(BATCH);
    if (lastId) q = q.gt("id", lastId);

    const { data: rows, error } = await q;
    if (error) {
      console.error("Read failed:", error.message);
      process.exit(1);
    }
    if (!rows || rows.length === 0) break;

    // Offloaded text lives in job_descriptions keyed by job_id; jobs.description is the inline fallback.
    const ids = rows.map((r: any) => r.id);
    const { data: descs, error: descErr } = await supabase
      .from("job_descriptions")
      .select("job_id, description_text")
      .in("job_id", ids);
    if (descErr && descErr.code !== "42P01") {
      console.error("Description read failed:", descErr.message);
      process.exit(1);
    }
    const descByJob = new Map<string, string>();
    for (const d of descs || []) if (d?.description_text) descByJob.set(String(d.job_id), String(d.description_text));

    for (const row of rows) {
      lastProcessedId = String(row.id);
      scanned++;
      const text = descByJob.get(String(row.id)) || row.description || "";
      if (!text.trim()) {
        emptyText++;
        continue;
      }
      const { skills } = extractJobSkills({ title: row.title, description: text.slice(0, DESCRIPTION_CHARS) });
      if (skills.length === 0) {
        noMatch++;
        continue;
      }
      if (APPLY) {
        // Only ever write a row that is still empty, and record which pass wrote it so the write is
        // reversible by value (supabase/migrations/20261224b_jobs_skills_source.sql).
        const { error: upErr } = await supabase
          .from("jobs")
          .update({ skills, skills_source: EXTRACTOR_PASS })
          .eq("id", row.id)
          .or("skills.is.null,skills.eq.{}");
        if (upErr) {
          console.error(`Update failed for ${row.id}:`, upErr.message);
          process.exit(1);
        }
      }
      filled++;
      if (scanned >= LIMIT) break;
    }

    lastId = lastProcessedId;
    console.log(`  scanned ${scanned}: filled ${filled}, no text ${emptyText}, no match ${noMatch}`);
    if (scanned >= LIMIT) break;
  }

  console.log(`\nscanned ${scanned} rows: ${APPLY ? "filled" : "would fill"} ${filled}, no text ${emptyText}, text but no dictionary match ${noMatch}`);
  if (APPLY) {
    const after = await countState(supabase);
    console.log(`active rows: ${after.active}, without skills: ${after.missing}, with skills: ${after.withSkills}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
