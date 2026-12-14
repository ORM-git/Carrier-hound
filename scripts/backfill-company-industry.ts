/**
 * scripts/backfill-company-industry.ts
 *
 * Fills public.companies.industry from the deterministic classifier in src/lib/companies/industryClassifier.ts.
 * No model, no network calls: name, domain and (optionally) one job description per company, scored against a term
 * dictionary. The same row in, the same sector out, every run.
 *
 * What it reads: companies that have jobs (last_job_count > 0), keyset-paged by id. For a company the name and
 * domain did not settle, it reads ONE active job description (the newest) and classifies again with that text -
 * descriptions are weighted lowest because they describe customers as often as the company itself.
 *
 * What it writes (--apply only): industry, industry_source='rules', industry_confidence, industry_matched_term,
 * industry_updated_at. Only rows whose stored industry differs are written, so a re-run is a no-op and an
 * interrupted run resumes from --start-after without redoing work. A row the classifier cannot answer with
 * confidence is LEFT NULL and never guessed: a wrong industry is shown to the reader, filters their feed and
 * scores their match.
 *
 * Every row it writes is appended to the CSV BEFORE the write that changes it (id, name, domain, industry,
 * confidence, score, runner-up, matched term, matched field, reason), so the pass can be audited and a wrong label
 * traced to the word that produced it.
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
  last_job_count: number | null;
}

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

async function main() {
  const supabase = client();
  const started = Date.now();
  const csvLines: string[] = [
    "id,name,domain,industry,confidence,score,runner_up,matched_term,matched_field,reason,previous_industry",
  ];

  const seen: Record<string, number> = {};
  const reasons: Record<string, number> = {};
  const byConfidence: Record<string, number> = { high: 0, medium: 0, none: 0 };
  const written: Record<string, number> = {};
  let considered = 0;
  // Job-weighted coverage: the number that decides whether the filter is worth switching on. A company count can
  // look healthy while the rows a reader actually sees are all unclassified, because a few big employers carry most
  // of the jobs. Weighted by companies.last_job_count, which the ingest maintains.
  let jobsConsidered = 0;
  let jobsAnswered = 0;
  let alreadyCorrect = 0;
  let changed = 0;
  let withDescription = 0;
  let lastId: string | null = START_AFTER;
  let done = false;

  while (!done && considered < LIMIT) {
    let query = supabase
      .from("companies")
      .select("id, name, domain, canonical_domain, industry, last_job_count")
      .gt("last_job_count", 0)
      .order("id", { ascending: true })
      .limit(Math.min(BATCH, LIMIT - considered));
    if (lastId) query = query.gt("id", lastId);
    const { data, error } = await query;
    if (error) {
      console.error("read failed:", error.message);
      process.exit(1);
    }
    const rows = (data ?? []) as CompanyRow[];
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    if (rows.length < BATCH) done = true;

    // One description per company, only for the rows the name/domain did not settle.
    const descriptionByCompany = new Map<string, string>();
    if (WITH_DESCRIPTION) {
      const firstPass = rows.map((row) => ({ row, result: classify(row, null) }));
      const unresolved = firstPass.filter((entry) => !entry.result.industry).map((entry) => entry.row.id);
      if (unresolved.length) {
        const { data: jobRows } = await supabase
          .from("jobs")
          .select("company_id, posted_at, job_descriptions(description_text)")
          .in("company_id", unresolved)
          .eq("status", "active")
          .eq("is_active", true)
          .order("posted_at", { ascending: false, nullsFirst: false })
          .limit(unresolved.length * 3);
        for (const job of (jobRows ?? []) as any[]) {
          const companyId = job.company_id as string;
          if (!companyId || descriptionByCompany.has(companyId)) continue;
          const text = String(job.job_descriptions?.description_text ?? "").trim();
          if (text) descriptionByCompany.set(companyId, text.slice(0, DESCRIPTION_CHARS));
        }
      }
    }

    const toWrite: Array<{ row: CompanyRow; result: IndustryClassification }> = [];
    for (const row of rows) {
      // Deterministic sampling: take every Nth row of the ordered read, so --sample 200 on the same data picks the
      // same companies every run.
      if (SAMPLE > 0 && (considered + 1) % SAMPLE !== 0) {
        considered++;
        continue;
      }
      considered++;
      jobsConsidered += Math.max(0, Number(row.last_job_count ?? 0));
      const description = descriptionByCompany.get(row.id) ?? null;
      if (description) withDescription++;
      const result = classify(row, description);
      const key = result.industry ?? `none:${result.reason}`;
      seen[key] = (seen[key] ?? 0) + 1;
      if (result.industry) jobsAnswered += Math.max(0, Number(row.last_job_count ?? 0));
      if (!result.industry) reasons[result.reason] = (reasons[result.reason] ?? 0) + 1;
      byConfidence[result.confidence ?? "none"] += 1;
      if (result.industry && result.industry === row.industry) {
        alreadyCorrect++;
        continue;
      }
      if (!result.industry && row.industry === null) continue;
      csvLines.push([
        row.id, row.name, row.canonical_domain || row.domain || "",
        result.industry ?? "", result.confidence ?? "", result.score, result.runnerUp,
        result.matchedTerm ?? "", result.matchedField ?? "", result.reason, row.industry ?? "",
      ].map(csvCell).join(","));
      toWrite.push({ row, result });
    }

    if (APPLY && toWrite.length) {
      // Group by the exact value written so one UPDATE covers every row with the same answer.
      const groups = new Map<string, string[]>();
      for (const entry of toWrite) {
        const industry = entry.result.industry;
        if (!industry) continue; // never write a null over an existing value: this pass only fills and corrects
        const k = `${industry}|${entry.result.confidence}|${entry.result.matchedTerm ?? ""}`;
        groups.set(k, [...(groups.get(k) ?? []), entry.row.id]);
      }
      for (const [k, ids] of groups) {
        const [industry, confidence, matchedTerm] = k.split("|");
        const { error: writeError } = await supabase
          .from("companies")
          .update({
            industry,
            industry_source: "rules",
            industry_confidence: confidence,
            industry_matched_term: matchedTerm || null,
            industry_updated_at: new Date().toISOString(),
          })
          .in("id", ids);
        if (writeError) {
          console.error("write failed:", writeError.message);
          process.exit(1);
        }
        written[industry] = (written[industry] ?? 0) + ids.length;
        changed += ids.length;
      }
    } else {
      changed += toWrite.length;
    }
    console.log(`read ${considered} companies (last id ${lastId})`);
  }

  if (CSV) {
    fs.writeFileSync(CSV, `${csvLines.join("\n")}\n`);
    console.log(`\nCSV: ${CSV} (${csvLines.length - 1} rows)`);
  }

  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  const coverage = considered ? ((considered - (reasons["no-evidence"] ?? 0) - (reasons["weak"] ?? 0) - (reasons["ambiguous"] ?? 0)) / considered) * 100 : 0;
  console.log(`\n== company industry ${APPLY ? "BACKFILL" : "dry run"}`);
  console.log(`companies considered : ${considered}`);
  console.log(`with a description   : ${withDescription}`);
  console.log(`answered             : ${byConfidence.high + byConfidence.medium} (${coverage.toFixed(1)}%)`);
  console.log(`  high confidence    : ${byConfidence.high}`);
  console.log(`  medium confidence  : ${byConfidence.medium}`);
  console.log(`left NULL            : ${byConfidence.none} ${JSON.stringify(reasons)}`);
  console.log(`already correct      : ${alreadyCorrect}`);
  console.log(`${APPLY ? "written" : "would change"}         : ${changed}`);
  console.log(`wall time            : ${seconds}s`);
  const jobsPct = jobsConsidered ? (jobsAnswered / jobsConsidered) * 100 : 0;
  console.log(`\ncoverage by company : ${coverage.toFixed(1)}%  (${considered - byConfidence.none} of ${considered})`);
  console.log(`coverage by jobs    : ${jobsPct.toFixed(1)}%  (${jobsAnswered} of ${jobsConsidered} jobs, weighted by companies.last_job_count)`);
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
