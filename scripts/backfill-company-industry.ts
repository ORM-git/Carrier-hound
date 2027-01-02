/**
 * scripts/backfill-company-industry.ts
 *
 * Fills public.companies.industry from the deterministic classifier in src/lib/companies/industryClassifier.ts.
 * No model, no network calls: name, domain and (optionally) one job description per company, scored against a term
 * dictionary. The same row in, the same sector out, every run.
 *
 * What it reads: companies that have at least one ACTIVE job, keyset-paged by id. For a company the name and
 * domain did not settle, it reads ONE active job description (the newest) and classifies again with that text -
 * descriptions are weighted lowest because they describe customers as often as the company itself.
 *
 * Why an embedded job count and not companies.last_job_count (2026-12-14): last_job_count is maintained by the
 * ingest and goes stale. Measured on production, only 9,650 of the 21,654 companies with at least one active job
 * had last_job_count > 0, and those carried 368,829 of the 679,510 feed jobs. Selecting on that column skipped
 * 12,004 companies holding ~46% of the jobs and reported job-weighted coverage against the wrong denominator.
 * The count now comes from jobs itself, filtered to status='active' AND is_active=true, so "job-carrying" and the
 * coverage denominator are the same number and both are true at read time.
 *
 * What it writes (--apply only): industry, industry_source='rules', industry_confidence, industry_matched_term,
 * industry_updated_at. Only rows whose stored industry differs are written, so a re-run is a no-op and an
 * interrupted run resumes from --start-after without redoing work. A row the classifier cannot answer with
 * confidence is LEFT NULL and never guessed: a wrong industry is shown to the reader, filters their feed and
 * scores their match.
 *
 * Audit trail. Every row this pass decides is appended to the CSV BEFORE the write that changes it - the file is
 * appended per row, not assembled in memory and flushed at the end (a crash used to lose the record of rows that
 * had already been written). The record holds id, name, domain, industry, confidence, score, runner-up, matched
 * term, matched field, reason and the previous value, so a wrong label can be traced to the word that produced it.
 *
 * Usage:
 *   npx tsx scripts/backfill-company-industry.ts                          # dry run: counts only
 *   npx tsx scripts/backfill-company-industry.ts --limit 500              # dry run on the first 500
 *   npx tsx scripts/backfill-company-industry.ts --sample 200             # dry run on every Nth company
 *   npx tsx scripts/backfill-company-industry.ts --apply --csv /tmp/industry.csv --limit 5000
 *   npx tsx scripts/backfill-company-industry.ts --apply --start-after <id printed by the previous wave>
 *   npx tsx scripts/backfill-company-industry.ts --no-description         # name + domain only
 *
 * Requires NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SERVICE_KEY).
 */

import { createClient } from "@supabase/supabase-js";
import * as fs from "fs";
import * as dotenv from "dotenv";
import { classifyCompanyIndustry, type IndustryClassification } from "../src/lib/companies/industryClassifier";
import { INDUSTRY_LABELS } from "../src/lib/companies/industryTaxonomy";

dotenv.config({ path: ".env.local" });

const BATCH = 500;
const DESCRIPTION_CHARS = 1_200;
/** Rows per page of the per-company description read, and the most pages one batch may spend on it. */
const DESCRIPTION_PAGE_ROWS = 1_000;
const MAX_DESCRIPTION_PAGES = 12;

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const WITH_DESCRIPTION = !args.includes("--no-description");
const valueOf = (flag: string): string | null => {
  const i = args.indexOf(flag);
  return i >= 0 ? String(args[i + 1] ?? "") : null;
};
const LIMIT = Number(valueOf("--limit") ?? Infinity);
const SAMPLE = Number(valueOf("--sample") ?? 0);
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
  name: string;
  domain: string | null;
  canonical_domain?: string | null;
  industry: string | null;
  /** Embedded aggregate from jobs, filtered to active rows: the real job count for this company right now. */
  jobs?: Array<{ count: number }> | null;
}

/** The real number of active jobs behind a company: what "job-carrying" and every job-weighted number means. */
function activeJobCount(row: CompanyRow): number {
  const count = row.jobs?.[0]?.count;
  return Number.isFinite(count) ? Number(count) : 0;
}

const CSV_HEADER = "id,name,domain,industry,confidence,score,runner_up,matched_term,matched_field,reason,previous_industry,active_jobs";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Appends one decision to the audit CSV immediately. Called before the row it describes is written, so the record
 * survives a crash mid-pass and a re-run can be diffed against it.
 */
function appendCsv(row: string): void {
  if (!CSV) return;
  if (!fs.existsSync(CSV)) fs.writeFileSync(CSV, `${CSV_HEADER}\n`);
  fs.appendFileSync(CSV, `${row}\n`);
}

async function main() {
  const supabase = client();
  const started = Date.now();

  const seen: Record<string, number> = {};
  const reasons: Record<string, number> = {};
  const byConfidence: Record<string, number> = { high: 0, medium: 0, none: 0 };
  const written: Record<string, number> = {};
  let considered = 0;
  // Job-weighted coverage: the number that decides whether the filter is worth switching on. A company count can
  // look healthy while the rows a reader actually sees are all unclassified, because a few big employers carry most
  // of the jobs. Weighted by the embedded active-job count, never by companies.last_job_count.
  let jobsConsidered = 0;
  let jobsAnswered = 0;
  let alreadyCorrect = 0;
  let changed = 0;
  let withDescription = 0;
  let lastId: string | null = START_AFTER;
  let done = false;

  if (CSV && fs.existsSync(CSV)) {
    console.error(`CSV ${CSV} already exists. Move it aside first: this pass appends, it does not overwrite.`);
    process.exit(1);
  }

  while (!done && considered < LIMIT) {
    let query = supabase
      .from("companies")
      .select("id, name, domain, canonical_domain, industry, jobs!inner(count)")
      .eq("jobs.status", "active")
      .eq("jobs.is_active", true)
      .order("id", { ascending: true })
      .limit(Math.min(BATCH, LIMIT - considered));
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) {
      console.error("read failed:", error.message);
      process.exit(1);
    }
    const rows = (data ?? []) as unknown as CompanyRow[];
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    if (rows.length < BATCH) done = true;

    // One description per company, only for the rows the name/domain did not settle.
    const descriptionByCompany = new Map<string, string>();
    const withJobs = rows.filter((row) => activeJobCount(row) > 0);
    if (WITH_DESCRIPTION) {
      const firstPass = withJobs.map((row) => ({ row, result: classify(row, null) }));
      const unresolved = firstPass.filter((entry) => !entry.result.industry).map((entry) => entry.row.id);
      if (unresolved.length) {
        // One body per company, and no company starved by another's newer postings (2 Jan 2027). The read used to be a
        // single query ordered by posted_at desc with limit(unresolved.length * 3), so the newest postings across the
        // whole batch ate the row budget: the newest 1,000 active jobs by posted_at span only 250 companies, and rows
        // whose posted_at is NULL sort last, so the null-date families (workday, amazon_jobs, careerplug) were never
        // reached at all when the limit bound. Measured on this script's own first 463 job-carrying companies: it found
        // a description for 203 of them (43.8%) while ground truth on the same companies was about 90%, and that gap
        // was reported as a coverage plateau against the 50% gate.
        //
        // The read is now paged in company order, re-asking only for the companies still missing a body, so every
        // company in the batch is reachable and the cost is bounded by pages rather than by a multiple of the batch
        // size. Ordering by company_id groups a company's rows together, and posted_at desc within it keeps "the newest
        // posting is the one that speaks for the company". MAX_DESCRIPTION_PAGES is the bound: a batch that cannot be
        // covered in twelve pages of 1,000 rows leaves the rest null and counted, rather than guessing.
        const want = new Set(unresolved);
        for (let page = 0; page < MAX_DESCRIPTION_PAGES && want.size > 0; page++) {
          const { data: jobRows } = await supabase
            .from("jobs")
            .select("company_id, posted_at, job_descriptions(description_text)")
            .in("company_id", Array.from(want))
            .eq("status", "active")
            .eq("is_active", true)
            .order("company_id", { ascending: true })
            .order("posted_at", { ascending: false, nullsFirst: false })
            .range(page * DESCRIPTION_PAGE_ROWS, page * DESCRIPTION_PAGE_ROWS + DESCRIPTION_PAGE_ROWS - 1);
          const rows = (jobRows ?? []) as any[];
          if (rows.length === 0) break;
          for (const job of rows) {
            const companyId = job.company_id as string;
            if (!companyId || descriptionByCompany.has(companyId)) continue;
            const text = String(job.job_descriptions?.description_text ?? "").trim();
            if (text) descriptionByCompany.set(companyId, text.slice(0, DESCRIPTION_CHARS));
          }
          for (const id of Array.from(want)) {
            if (descriptionByCompany.has(id)) want.delete(id);
          }
          if (rows.length < DESCRIPTION_PAGE_ROWS) break;
        }
      }
    }

    for (const row of rows) {
      const activeJobs = activeJobCount(row);
      // A company whose only jobs are inactive is not a company the feed shows: it is not "job-carrying" and it
      // must not enter the denominator.
      if (activeJobs === 0) continue;
      // Deterministic sampling: take every Nth row of the ordered read, so --sample 200 on the same data picks the
      // same companies every run.
      if (SAMPLE > 0 && (considered + 1) % SAMPLE !== 0) {
        considered++;
        continue;
      }
      considered++;
      jobsConsidered += activeJobs;
      const description = descriptionByCompany.get(row.id) ?? null;
      if (description) withDescription++;
      const result = classify(row, description);
      const key = result.industry ?? `none:${result.reason}`;
      seen[key] = (seen[key] ?? 0) + 1;
      if (result.industry) jobsAnswered += activeJobs;
      if (!result.industry) reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
      byConfidence[result.confidence ?? "none"] += 1;
      if (result.industry && result.industry === row.industry) {
        alreadyCorrect++;
        continue;
      }
      if (!result.industry && row.industry === null) continue;

      // Record the decision BEFORE the write it describes.
      appendCsv(
        [
          row.id, row.name, row.canonical_domain || row.domain || "",
          result.industry ?? "", result.confidence ?? "", result.score, result.runnerUp,
          result.matchedTerm ?? "", result.matchedField ?? "", result.reason, row.industry ?? "",
          activeJobs,
        ]
          .map(csvCell)
          .join(",")
      );

      if (APPLY && result.industry) {
        const { error: writeError } = await supabase
          .from("companies")
          .update({
            industry: result.industry,
            industry_source: "rules",
            industry_confidence: result.confidence,
            industry_matched_term: result.matchedTerm || null,
            industry_updated_at: new Date().toISOString(),
          })
          .eq("id", row.id);
        if (writeError) {
          console.error(`write failed for ${row.id}:`, writeError.message);
          process.exit(1);
        }
        written[result.industry] = (written[result.industry] ?? 0) + 1;
      }
      changed++;
    }
    console.log(`read ${considered} companies with active jobs (last id ${lastId})`);
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const answered = byConfidence.high + byConfidence.medium;
  const coverage = considered ? (answered / considered) * 100 : 0;
  console.log(`\n== company industry ${APPLY ? "BACKFILL" : "dry run"}`);
  console.log(`companies considered : ${considered}`);
  console.log(`with a description   : ${withDescription}`);
  console.log(`answered             : ${answered} (${coverage.toFixed(1)}%)`);
  console.log(`  high confidence    : ${byConfidence.high}`);
  console.log(`  medium confidence  : ${byConfidence.medium}`);
  console.log(`left NULL            : ${byConfidence.none} ${JSON.stringify(reasons)}`);
  console.log(`already correct      : ${alreadyCorrect}`);
  console.log(`${APPLY ? "written" : "would change"}         : ${changed}`);
  console.log(`wall time            : ${seconds}s`);
  const jobsPct = jobsConsidered ? (jobsAnswered / jobsConsidered) * 100 : 0;
  console.log(`\ncoverage by company : ${coverage.toFixed(1)}%  (${answered} of ${considered})`);
  console.log(`coverage by jobs    : ${jobsPct.toFixed(1)}%  (${jobsAnswered} of ${jobsConsidered} active jobs)`);
  // The owner's gate, encoded here so a run cannot be read as "good enough" by accident: the Industry filter ships
  // only when the rows a reader actually sees are mostly classified. Below this, the filter stays behind its flag.
  console.log(
    jobsPct >= 50
      ? "gate                : PASSES the 50% job-weighted coverage the filter needs before it is switched on"
      : "gate                : FAILS the 50% job-weighted coverage the filter needs; keep CM_INDUSTRY_FILTER_RPC off"
  );
  console.log("\nby industry:");
  for (const [industry, count] of Object.entries(seen).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${String(count).padStart(6)}  ${industry}${industry.startsWith("none") ? "" : `  (${INDUSTRY_LABELS[industry as keyof typeof INDUSTRY_LABELS] ?? industry})`}`);
  }
  if (APPLY && Object.keys(written).length) {
    console.log("\nwritten per industry:");
    for (const [industry, count] of Object.entries(written).sort((a, b) => b[1] - a[1])) console.log(`  ${String(count).padStart(6)}  ${industry}`);
  }
  console.log(`\n${APPLY ? "" : "Dry run: nothing was written. Re-run with --apply to write."}`);
}

function classify(row: CompanyRow, description: string | null): IndustryClassification {
  return classifyCompanyIndustry({
    name: row.name,
    domain: row.canonical_domain || row.domain,
    description,
  });
}

void main();
