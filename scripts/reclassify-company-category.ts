/**
 * scripts/reclassify-company-category.ts
 *
 * Row 43, second half. `detectCompanyCategory` no longer invents a bucket: a company the lists do not name is
 * `null` (unknown), not `OTHER_STARTUPS`. That stops the residue growing, but it does not touch the rows already
 * stored - and those are the ones a reader sees. This pass re-derives `companies.category` for every row that has
 * one, with the same deterministic classifier the ingest uses (name, slug, domain; no network, no model), and:
 *
 *   - keeps the row's category when the classifier agrees,
 *   - corrects it when the classifier names a different bucket,
 *   - clears it to NULL when the classifier has no evidence - which is the honest answer the residue was hiding.
 *
 * Why a pass and not a database default: the value is stored, so the fix is a data change, and a data change on a
 * paid filter's axis is the owner's to run, with a count in front of it. Nothing here runs on its own.
 *
 * What it prints: company counts and job-weighted counts (active jobs behind each bucket) before and after, so the
 * cost of clearing the residue is a number and not an opinion. The gate line says what the Company type filter
 * would match afterwards.
 *
 * Usage:
 *   npx tsx scripts/reclassify-company-category.ts                     # dry run: counts only
 *   npx tsx scripts/reclassify-company-category.ts --limit 500         # dry run on the first 500 companies
 *   npx tsx scripts/reclassify-company-category.ts --apply --csv /tmp/category.csv
 *   npx tsx scripts/reclassify-company-category.ts --apply --start-after <id printed by the previous wave>
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as dotenv from "dotenv";
import { detectCompanyCategory } from "../src/lib/jobs/highVolumeEnrichment";

dotenv.config({ path: ".env.local" });

const BATCH = 500;
const WRITE_CHUNK = 100;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const valueOf = (flag: string): string | null => {
  const i = args.indexOf(flag);
  return i >= 0 ? String(args[i + 1] ?? "") : null;
};
const LIMIT = Number(valueOf("--limit") ?? Infinity);
const CSV = valueOf("--csv");
const START_AFTER = valueOf("--start-after");

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set (.env.local).");
    process.exit(1);
  }
  return createClient(url, key, { auth: { persistSession: false } });
}

interface CompanyRow {
  id: string;
  name: string | null;
  slug: string | null;
  domain: string | null;
  canonical_domain?: string | null;
  category: string | null;
  jobs?: Array<{ count: number }> | null;
}

const activeJobCount = (row: CompanyRow): number => {
  const count = row.jobs?.[0]?.count;
  return Number.isFinite(count) ? Number(count) : 0;
};

const CSV_HEADER = "id,name,slug,domain,previous_category,next_category,active_jobs,change";
const csvCell = (value: unknown): string => {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};
const appendCsv = (line: string): void => {
  if (!CSV) return;
  if (!fs.existsSync(CSV)) fs.writeFileSync(CSV, `${CSV_HEADER}\n`);
  fs.appendFileSync(CSV, `${line}\n`);
};

async function main() {
  const supabase = client();
  const started = Date.now();

  // Bucket -> { companies, jobs } before (stored) and after (what the classifier answers now).
  const before: Record<string, { companies: number; jobs: number }> = {};
  const after: Record<string, { companies: number; jobs: number }> = {};
  const transitions: Record<string, { companies: number; jobs: number }> = {};
  let considered = 0;
  let unchanged = 0;
  let corrected = 0;
  let cleared = 0;
  let written = 0;
  let lastId: string | null = START_AFTER;
  let done = false;

  if (CSV && fs.existsSync(CSV)) {
    console.error(`CSV ${CSV} already exists. Move it aside first: this pass appends, it does not overwrite.`);
    process.exit(1);
  }

  while (!done && considered < LIMIT) {
    let query = supabase
      .from("companies")
      .select("id, name, slug, domain, canonical_domain, category, jobs!inner(count)")
      .eq("jobs.status", "active")
      .eq("jobs.is_active", true)
      .order("id", { ascending: true })
      .limit(Math.min(BATCH, LIMIT - considered));
    if (lastId) query = query.gt("id", lastId);

    const { data, error } = await query;
    if (error) {
      console.error(`read failed: ${error.message}`);
      process.exit(1);
    }
    const rows = (data || []) as unknown as CompanyRow[];
    if (rows.length === 0) break;

    const writes: Array<{ id: string; category: string | null }> = [];

    for (const row of rows) {
      considered += 1;
      const jobs = activeJobCount(row);
      const stored = row.category || "none";
      const next =
        detectCompanyCategory(row.name, row.slug, row.canonical_domain || row.domain, null) || "none";

      const add = (bag: Record<string, { companies: number; jobs: number }>, key: string) => {
        const entry = bag[key] ?? (bag[key] = { companies: 0, jobs: 0 });
        entry.companies += 1;
        entry.jobs += jobs;
      };
      add(before, stored);
      add(after, next);

      if (next === stored) {
        unchanged += 1;
        continue;
      }
      if (next === "none") cleared += 1;
      else corrected += 1;
      add(transitions, `${stored} -> ${next}`);
      appendCsv(
        [row.id, row.name, row.slug, row.canonical_domain || row.domain, stored, next, jobs, next === "none" ? "clear" : "correct"]
          .map(csvCell)
          .join(",")
      );
      writes.push({ id: row.id, category: next === "none" ? null : next });
    }

    if (APPLY && writes.length > 0) {
      for (let i = 0; i < writes.length; i += WRITE_CHUNK) {
        const chunk = writes.slice(i, i + WRITE_CHUNK);
        // One write per row, inside a bounded chunk: the pass is capped by --limit and resumed with --start-after,
        // so a wave is a few thousand writes at most and an interrupted run does not redo work.
        for (const row of chunk) {
          const { error: writeError } = await supabase
            .from("companies")
            .update({ category: row.category })
            .eq("id", row.id);
          if (writeError) {
            console.error(`write failed for ${row.id}: ${writeError.message}`);
            process.exit(1);
          }
          written += 1;
        }
      }
    }

    lastId = rows[rows.length - 1]?.id ?? null;
    if (rows.length < BATCH) done = true;
  }

  const pct = (part: number, whole: number) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "0%");
  const totalJobs = (bag: Record<string, { companies: number; jobs: number }>) =>
    Object.values(bag).reduce((sum, v) => sum + v.jobs, 0);
  const jobsBefore = totalJobs(before);
  const jobsAfter = totalJobs(after);
  console.log(`\ncompanies considered : ${considered}`);
  console.log(`unchanged            : ${unchanged}`);
  console.log(`corrected            : ${corrected}`);
  console.log(`cleared to unknown   : ${cleared}`);
  if (APPLY) console.log(`rows written         : ${written}`);
  console.log(`elapsed              : ${((Date.now() - started) / 1000).toFixed(1)}s`);

  const table = (title: string, bag: Record<string, { companies: number; jobs: number }>) => {
    console.log(`\n${title}`);
    for (const [key, v] of Object.entries(bag).sort((a, b) => b[1].jobs - a[1].jobs)) {
      console.log(
        `  ${String(v.companies).padStart(6)} companies  ${String(v.jobs).padStart(8)} jobs  ${pct(v.jobs, totalJobs(bag)).padStart(6)}  ${key}`
      );
    }
  };
  table("before (stored):", before);
  table("after (this classifier):", after);
  if (Object.keys(transitions).length) {
    console.log("\ntransitions:");
    for (const [key, v] of Object.entries(transitions).sort((a, b) => b[1].jobs - a[1].jobs)) {
      console.log(`  ${String(v.companies).padStart(6)} companies  ${String(v.jobs).padStart(8)} jobs  ${key}`);
    }
  }
  console.log(
    `\nCompany type filter after this pass: OTHER_STARTUPS holds ${pct(
      after.OTHER_STARTUPS?.jobs ?? 0,
      jobsAfter
    )} of the ${jobsAfter.toLocaleString()} active jobs in the sample (was ${pct(
      before.OTHER_STARTUPS?.jobs ?? 0,
      jobsBefore
    )} of ${jobsBefore.toLocaleString()}).`
  );
  console.log(`\n${APPLY ? "" : "Dry run: nothing was written. Re-run with --apply to write."}`);
}

void main();
