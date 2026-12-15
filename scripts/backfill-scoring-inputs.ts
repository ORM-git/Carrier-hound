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
 * row, with exactly the functions it already calls. A row whose description is missing or short therefore lands the
 * same "no figure stated" value the scorer computes for it today, rather than a different one. The dry run reports how
 * many rows fall in that bucket, so the size of that population is visible rather than assumed.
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
import { deriveScoringInputs, SCORING_INPUTS_VERSION } from "../src/lib/jobs/scoringInputs";

dotenv.config({ path: ".env.local" });
dotenv.config();

interface Row {
  id: string;
  title: string | null;
  description: string | null;
  skills: string[] | null;
  category: string | null;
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

  let written = 0;
  let scanned = 0;
  const buckets = { noDescription: 0, shortDescription: 0, fullDescription: 0, withYears: 0 };
  let lastId = "";

  while (scanned < limit) {
    const pageSize = Math.min(batch, limit - scanned);
    const { data, error } = await supabase
      .from("jobs")
      .select("id, title, description, skills, category")
      .is("scoring_inputs", null)
      .eq("status", "active")
      .order("id", { ascending: true })
      .gt("id", lastId)
      .limit(pageSize);
    if (error) {
      console.error("Read failed:", error.message);
      process.exit(1);
    }
    const rows = (data || []) as Row[];
    if (rows.length === 0) break;
    scanned += rows.length;
    lastId = rows[rows.length - 1].id;

    const payload = rows.map((row) => {
      const text = (row.description || "").trim();
      if (text.length === 0) buckets.noDescription += 1;
      else if (text.length < 60) buckets.shortDescription += 1;
      else buckets.fullDescription += 1;
      const inputs = deriveScoringInputs({
        title: row.title ?? "",
        description: row.description ?? "",
        skills: row.skills ?? [],
        category: row.category ?? "",
      });
      if (inputs.requiredYearsMin !== null) buckets.withYears += 1;
      return { id: row.id, scoring_inputs: inputs };
    });

    if (dryRun) {
      written += payload.length;
      continue;
    }

    // A keyed upsert: only the columns in the payload are updated on an existing row, so nothing else on the row moves.
    const { error: writeError } = await supabase
      .from("jobs")
      .upsert(payload, { onConflict: "id" });
    if (writeError) {
      console.error(`Write failed at ${written} rows:`, writeError.message);
      process.exit(1);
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
      `\n  stated years found:  ${buckets.withYears}`
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
