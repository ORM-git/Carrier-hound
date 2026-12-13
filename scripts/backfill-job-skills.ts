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
 *   npx tsx scripts/backfill-job-skills.ts --apply --from-id <last-finished-id> --to-id <window-end>
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { extractJobSkills } from "../src/lib/jobs/skillExtraction";

dotenv.config({ path: ".env.local" });

const BATCH = 500;
const DESCRIPTION_CHARS = 8000;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const limitArg = args.indexOf("--limit");
const LIMIT = limitArg >= 0 ? Number(args[limitArg + 1]) : Infinity;
// Id-range sweep: a run that starts and ends inside a fixed window is resumable without a stored cursor. A range
// that yields nothing is finished, not failed, and the next run starts after it.
const fromArg = args.indexOf("--from-id");
const toArg = args.indexOf("--to-id");
const REQUIRE_TEXT = args.includes("--require-text");
const FROM_ID = fromArg >= 0 ? args[fromArg + 1] : null;
const TO_ID = toArg >= 0 ? args[toArg + 1] : null;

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
  if (FROM_ID || TO_ID) console.log(`RANGE: (${FROM_ID ?? "min"}, ${TO_ID ?? "max"}]`);

  let scanned = 0;
  let filled = 0;
  let emptyText = 0;
  let noMatch = 0;
  let lastId: string | null = null;
  // The keyset cursor must follow the last row PROCESSED, not the last row read: when --limit stops us mid-batch the
  // rest of that batch has not been looked at, and advancing past it would skip those rows on the next run.
  let lastProcessedId: string | null = null;
  let inlineLastId: string | null = null;

  // The select is built once, outside the query: a ternary inside .select() makes supabase's parser produce a
  // union of ParserError types for `data`, and every field read then fails to compile. A plain string const types
  // the rows as any, which is what this script already assumes everywhere else.
  const SELECT_COLS: string = REQUIRE_TEXT
    ? "id, title, description, skills, company, job_descriptions!inner(job_id)"
    : "id, title, description, skills, company";

  for (;;) {
    let q = supabase
      .from("jobs")
      // --require-text: an inner join on job_descriptions drops rows with no offloaded description at the database
      // instead of reading them to discover they have nothing to read. 210,175 of the 563,308 remaining rows have no
      // text at all, and walking them was 41 percent of a sweep's scan time.
      .select(SELECT_COLS)
      .eq("is_active", true)
      .or("skills.is.null,skills.eq.{}")
      .order("id", { ascending: true })
      .limit(BATCH);
    if (lastId) q = q.gt("id", lastId);
    else if (FROM_ID) q = q.gt("id", FROM_ID);
    if (TO_ID) q = q.lte("id", TO_ID);

    const { data: rows, error } = await q;
    if (error) {
      console.error("Read failed:", error.message);
      process.exit(1);
    }
    // Narrow away the error half before reading fields: supabase types `data` as T | ParserError, so a bare
    // falsy check leaves ParserError in the type and every field read below is a compile error. Array.isArray
    // narrows it properly, which keeps a moved field a compile error rather than a runtime undefined.
    if (!Array.isArray(rows) || rows.length === 0) break;
    const batch: any[] = rows;

    // Offloaded text lives in job_descriptions keyed by job_id; jobs.description is the inline fallback.
    const ids = batch.map((r: any) => r.id);
    // Chunked at 100: a 500-id `.in()` builds a query string PostgREST will not accept - it fails at the socket
    // ("fetch failed"), not with an HTTP error, so the whole run dies before writing anything. 100 is well under
    // any URL limit and costs five round trips per batch instead of one.
    const descByJob = new Map<string, string>();
    for (let i = 0; i < ids.length; i += 100) {
      const { data: descs, error: descErr } = await supabase
        .from("job_descriptions")
        .select("job_id, description_text")
        .in("job_id", ids.slice(i, i + 100));
      if (descErr && descErr.code !== "42P01") {
        console.error("Description read failed:", descErr.message);
        process.exit(1);
      }
      for (const d of descs || []) if (d?.description_text) descByJob.set(String(d.job_id), String(d.description_text));
    }

    // Extraction is local and cheap; the writes are what make this slow. Updating one row per round trip measured
    // ~2.2 rows/second against production, which is 70 hours for 564,000 rows. Twenty concurrent updates per chunk
    // keeps the same per-row statement - no bulk upsert, which would need every NOT NULL column supplied - and turns
    // the wall clock into something a backfill can actually finish.
    const pending: Array<{ id: string; skills: string[] }> = [];
    for (const row of batch) {
      lastProcessedId = String(row.id);
      scanned++;
      const text = descByJob.get(String(row.id)) || row.description || "";
      if (!text.trim()) {
        emptyText++;
        continue;
      }
      const { skills } = extractJobSkills({ title: row.title, description: text.slice(0, DESCRIPTION_CHARS), company: row.company });
      if (skills.length === 0) {
        noMatch++;
        continue;
      }
      if (APPLY) pending.push({ id: String(row.id), skills });
      filled++;
      if (scanned >= LIMIT) break;
    }

    if (APPLY) {
      const CONCURRENCY = 20;
      for (let i = 0; i < pending.length; i += CONCURRENCY) {
        const chunk = pending.slice(i, i + CONCURRENCY);
        const results = await Promise.all(
          chunk.map((p) => supabase.from("jobs").update({ skills: p.skills }).eq("id", p.id)),
        );
        const failed = results.find((r: any) => r.error);
        if (failed) {
          console.error("Update failed:", (failed as any).error.message);
          process.exit(1);
        }
      }
    }

    lastId = lastProcessedId;
    console.log(`  scanned ${scanned}: filled ${filled}, no text ${emptyText}, no match ${noMatch}`);
    if (scanned >= LIMIT) break;
  }

  // Second pass for rows whose only text is inline jobs.description: they have no job_descriptions row, so the
  // inner join above cannot see them. 8,794 of the 353,133 reachable rows are in this population, and the ceiling
  // counted them - without this pass the sweep and the ceiling would not reconcile. Same 150-character threshold.
  let inlineScanned = 0;
  let inlineFilled = 0;
  if (REQUIRE_TEXT) {
    for (;;) {
      let q = supabase
        .from("jobs")
        .select("id, title, description, skills, company")
        .eq("is_active", true)
        .or("skills.is.null,skills.eq.{}")
        .not("description", "is", null)
        .order("id", { ascending: true })
        .limit(BATCH);
      if (inlineLastId) q = q.gt("id", inlineLastId);
      else if (FROM_ID) q = q.gt("id", FROM_ID);
      if (TO_ID) q = q.lte("id", TO_ID);
      const { data: rows2, error: err2 } = await q;
      if (err2) {
        console.error("Inline read failed:", err2.message);
        process.exit(1);
      }
      if (!Array.isArray(rows2) || rows2.length === 0) break;
      const batch2: any[] = rows2;
      const ids2 = batch2.map((r: any) => r.id);
      const hasOffloaded = new Set<string>();
      for (let i = 0; i < ids2.length; i += 100) {
        const { data: d2 } = await supabase
          .from("job_descriptions")
          .select("job_id")
          .in("job_id", ids2.slice(i, i + 100));
        for (const d of d2 || []) hasOffloaded.add(String(d.job_id));
      }
      const pending2: Array<{ id: string; skills: string[] }> = [];
      for (const row of batch2) {
        inlineLastId = String(row.id);
        if (hasOffloaded.has(String(row.id))) continue; // already covered by the first pass
        const text = String(row.description || "");
        if (text.length < 150) continue;
        inlineScanned++;
        const { skills } = extractJobSkills({ title: row.title, description: text.slice(0, DESCRIPTION_CHARS), company: row.company });
        if (skills.length === 0) continue;
        if (APPLY) pending2.push({ id: String(row.id), skills });
        inlineFilled++;
      }
      if (APPLY) {
        for (let i = 0; i < pending2.length; i += 20) {
          const chunk = pending2.slice(i, i + 20);
          const results = await Promise.all(chunk.map((p) => supabase.from("jobs").update({ skills: p.skills }).eq("id", p.id)));
          const failed = results.find((r: any) => r.error);
          if (failed) {
            console.error("Inline update failed:", (failed as any).error.message);
            process.exit(1);
          }
        }
      }
      if (batch2.length < BATCH) break;
    }
    console.log(`inline pass: scanned ${inlineScanned}, ${APPLY ? "filled" : "would fill"} ${inlineFilled}`);
  }

  console.log(`\nLAST_ID ${lastProcessedId ?? "(none)"}`);
  console.log(`scanned ${scanned} rows: ${APPLY ? "filled" : "would fill"} ${filled}, no text ${emptyText}, text but no dictionary match ${noMatch}`);
  if (APPLY) {
    const after = await countState(supabase);
    console.log(`active rows: ${after.active}, without skills: ${after.missing}, with skills: ${after.withSkills}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
