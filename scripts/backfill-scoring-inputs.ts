/**
 * scripts/backfill-scoring-inputs.ts
 *
 * Fill `jobs.scoring_inputs` for rows that do not have it yet, in batches, with a dry run first.
 *
 * What it writes: the two values a match score reads out of a posting - the skills it evidences and the years it
 * states - derived by the same functions the scorer uses, from the same text the scorer reads today (the row's own
 * title, description, skills and category). They travel as one jsonb value because shipping one without the other
 * moved the score on 3.4% to 17.4% of 900 sampled rows (16 Dec), always upward for a senior reader and downward for a
 * graduate.
 *
 * Why this cannot change a score: the derivation runs on exactly the fields the feed's scorer already reads off this
 * row, with exactly the functions it already calls, and the body it reads is job_descriptions.description_text - the
 * text the scorer is fed - never jobs.description, which is null on 95.8% of active rows and would derive an empty
 * value for nineteen rows in twenty.
 *
 * A row whose body is missing or under SCORING_INPUTS_MIN_BODY characters is LEFT NULL, never written. A stored value
 * wins over the row's text by design, so an empty derivation written today would freeze that row at "no requirement
 * stated" and keep winning after its body arrived. Null means "not derived yet", which is what the reader falls back
 * on today, so the population that cannot be derived is counted in the dry run rather than stored.
 *
 * Usage:
 *   tsx scripts/backfill-scoring-inputs.ts --dry-run --limit 500
 *   tsx scripts/backfill-scoring-inputs.ts --limit 5000 --batch 200
 *   tsx scripts/backfill-scoring-inputs.ts            # every active row still missing the value
 *
 * Env: NEXT_PUBLIC_SUPABASE_URL (or SUPABASE_URL), SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as dotenv from "dotenv";
import { SCORING_INPUTS_MIN_BODY, SCORING_INPUTS_VERSION, bodyTextForScoring, scoringInputsForIngestRow, type ScoringInputs } from "../src/lib/jobs/scoringInputs";

dotenv.config({ path: ".env.local" });
dotenv.config();

interface Row {
  id: string;
  title: string | null;
  skills: string[] | null;
  category: string | null;
  /** Row 277: some sources write the body here and never make a job_descriptions row. */
  description: string | null;
}

function arg(name: string, fallback: string | null = null): string | null {
  const i = process.argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = process.argv[i + 1];
  return next && !next.startsWith("--") ? next : "true";
}

async function main() {
  const dryRun = arg("dry-run") === "true";
  const limit = Number(arg("limit", "100000"));
  const batch = Math.max(1, Math.min(500, Number(arg("batch", "200"))));

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
    process.exit(1);
  }
  const supabase = createClient(url, key, { auth: { persistSession: false } });

  // Parallel row updates: PostgREST has no bulk update with per-row values, so this is one request per row.
  const UPDATE_CONCURRENCY = 8;

  let written = 0;
  let scanned = 0;
  const buckets = { noDescription: 0, shortDescription: 0, fullDescription: 0, withYears: 0, leftNull: 0, saidNothing: 0 };
  let lastId = "";

  while (scanned < limit) {
    const pageSize = Math.min(batch, limit - scanned);
    let query = supabase
      .from("jobs")
      .select("id, title, skills, category, description")
      .is("scoring_inputs", null)
      .eq("status", "active")
      .order("id", { ascending: true })
      .limit(pageSize);
    // The first page has no lower bound: id > '' is not a uuid and Postgres rejects it.
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) {
      console.error("Read failed:", error.message);
      process.exit(1);
    }
    const rows = (data || []) as Row[];
    if (rows.length === 0) break;
    scanned += rows.length;
    lastId = rows[rows.length - 1].id;

    // Bodies live in job_descriptions, never in jobs.description. Read in chunks of 100 ids: the id list travels in
    // the query string, and 500 uuids overflow it (the request fails before Postgres sees it).
    const bodyById = new Map<string, string>();
    for (let i = 0; i < rows.length; i += 100) {
      const ids = rows.slice(i, i + 100).map((r) => r.id);
      const { data: bodyRows, error: bodyError } = await supabase
        .from("job_descriptions")
        .select("job_id, description_text")
        .in("job_id", ids);
      if (bodyError) {
        console.error("Body read failed:", bodyError.message);
        process.exit(1);
      }
      for (const b of (bodyRows || []) as { job_id: string; description_text: string | null }[]) {
        bodyById.set(b.job_id, b.description_text ?? "");
      }
    }

    const payload: { id: string; scoring_inputs: ScoringInputs }[] = [];
    for (const row of rows) {
      // Row 277: the stored table first, the job's own column when the table has nothing for it.
      const text = bodyTextForScoring(bodyById.get(row.id), row.description);
      const tooShort = text.length < SCORING_INPUTS_MIN_BODY;
      if (text.length === 0) buckets.noDescription += 1;
      else if (tooShort) buckets.shortDescription += 1;
      else buckets.fullDescription += 1;
      // The ingest's own gate, so the floor and the "says nothing" rule are one decision for both. Either way the column
      // stays null and the reader keeps falling back to the row's own text; the counts only say which rule held it.
      const { scoring_inputs: inputs } = scoringInputsForIngestRow(
        { title: row.title, description: text, skills: row.skills },
        row.category ?? ""
      );
      if (!inputs) {
        buckets[tooShort ? "leftNull" : "saidNothing"] += 1;
        continue;
      }
      if (inputs.requiredYearsMin !== null) buckets.withYears += 1;
      payload.push({ id: row.id, scoring_inputs: inputs });
    }
    if (payload.length === 0) continue;

    if (dryRun) {
      written += payload.length;
      continue;
    }

    // A keyed UPDATE per row, not an upsert. PostgREST's upsert is INSERT ... ON CONFLICT DO UPDATE, and Postgres
    // validates the proposed tuple's NOT NULL columns before resolving the conflict: jobs.company is NOT NULL, so
    // every upsert of {id, scoring_inputs} failed with "null value in column company of relation jobs". An update
    // touches only the column it names.
    for (let i = 0; i < payload.length; i += UPDATE_CONCURRENCY) {
      const slice = payload.slice(i, i + UPDATE_CONCURRENCY);
      const results = await Promise.all(
        slice.map((row) => supabase.from("jobs").update({ scoring_inputs: row.scoring_inputs }).eq("id", row.id))
      );
      const failed = results.find((r) => r.error);
      if (failed?.error) {
        console.error(`Write failed at ${written} rows:`, failed.error.message);
        process.exit(1);
      }
    }
    written += payload.length;
    process.stdout.write(`\r${dryRun ? "would write" : "wrote"} ${written} rows (scanned ${scanned})`);
  }

  console.log(
    `\n${dryRun ? "DRY RUN - nothing written. " : ""}version ${SCORING_INPUTS_VERSION}` +
      `\nrows ${written}` +
      `\n  no description:      ${buckets.noDescription}` +
      `\n  short description:   ${buckets.shortDescription}` +
      `\n  substantive text:    ${buckets.fullDescription}` +
      `\n  stated years found:  ${buckets.withYears}` +
      `\n  left null (body states no requirement): ${buckets.saidNothing}` +
      `\n  left null (body missing or under ${SCORING_INPUTS_MIN_BODY} chars): ${buckets.leftNull}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
