/**
 * Offline guard (Database row 65, docs/company-name-denormalization.md): only reviewed files may write to
 * public.companies, because jobs.company copies companies.name and a rename must reach both.
 * Run: npx tsx scripts/test-company-name-writers.ts
 */
import * as fs from "fs";
import * as path from "path";

let passed = 0;
let failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log(`PASS ${name}`); } else { failed++; console.log(`FAIL ${name}`); }
}

const REVIEWED_WRITERS: readonly string[] = [
  "scripts/ingest.ts",
  "src/lib/companies/logoQueue.ts",
  "scripts/discovery.ts",
  "scripts/repair-company-logos.ts", // logo columns only
  "scripts/backfill-company-logos.ts", // logo columns only
  // Industry columns only (industry, industry_source, industry_confidence, industry_matched_term,
  // industry_updated_at), --apply gated, keyset-paged by id and a no-op on rows already labelled.
  // It never writes name or domain, so the jobs.company copy rule this guard protects is untouched.
  "scripts/backfill-company-industry.ts",
];

export function writesCompanies(src: string): boolean {
  return /from\(\s*["']companies["']\s*\)\s*\.(?:insert|upsert|update)\s*\(/.test(src);
}

check("detector flags an insert", writesCompanies(`await sb.from("companies").insert({ name })`));
check("detector flags a multi-line upsert", writesCompanies(`supabase.from('companies')\n  .upsert(chunk)`));
check("detector ignores selects", !writesCompanies(`supabase.from("companies").select("id,name")`));

function walk(dir: string, out: string[]): void {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".next") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(e.name)) out.push(p.split(path.sep).join("/"));
  }
}
const files: string[] = [];
walk("src", files);
walk("scripts", files);
const isTest = (p: string) => /(^|\/)(__tests__|__fixtures__)\//.test(p) || /(^|\/)(test[-_][^/]*|[^/]*\.test\.[a-z]+)$/.test(p);
const writers = files.filter((f) => !isTest(f) && writesCompanies(fs.readFileSync(f, "utf8")));
const unreviewed = writers.filter((f) => !REVIEWED_WRITERS.includes(f));
check(`no unreviewed file writes to companies (${unreviewed.join(", ") || "none"})`, unreviewed.length === 0);
const stale = REVIEWED_WRITERS.filter((f) => !writers.includes(f));
check(`reviewed list has no stale entries (${stale.join(", ") || "none"})`, stale.length === 0);
const doc = fs.readFileSync("docs/company-name-denormalization.md", "utf8");
check("doc names every name-writing file", ["scripts/ingest.ts", "src/lib/companies/logoQueue.ts", "scripts/discovery.ts"].every((f) => doc.includes(f)));
check("drift audit SQL exists and is read-only", fs.existsSync("docs/audits/company-name-drift.sql") && !/\b(insert|update|delete|drop|alter|truncate)\b/i.test(fs.readFileSync("docs/audits/company-name-drift.sql", "utf8").replace(/--[^\n]*/g, "")));

console.log(`\n[PASS-LOCAL] ${passed} company-writer checks passed${failed ? `; ${failed} FAILED` : ""}\n`);
process.exit(failed ? 1 : 0);
