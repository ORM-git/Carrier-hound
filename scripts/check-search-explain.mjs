#!/usr/bin/env node
/**
 * Rows 63/64: reads the saved output of docs/proposed/row63_64_search_explain_pack.READONLY.sql and prints
 * PASS or FAIL per query. Splits on "=== <id> <rule>" markers; reuses checkPlanOutput (Seq Scan on guarded tables).
 *   require-index: plan names jobs_search_vector_idx and has no guarded Seq Scan.
 *   no-seqscan:    no guarded Seq Scan.
 * A query with no plan text (error, missing marker output) is FAIL, never PASS.
 * Usage: node scripts/check-search-explain.mjs <saved.txt> | --selftest
 */
import fs from "node:fs";
import { checkPlanOutput } from "./check-plan-regression.mjs";

export const INDEX = "jobs_search_vector_idx";

export function checkSearchExplain(text) {
  const parts = text.split(/^=== (\S+) (require-index|no-seqscan)\s*$/m);
  const results = [];
  for (let i = 1; i + 2 <= parts.length; i += 3) {
    const [id, rule, plan] = [parts[i], parts[i + 1], parts[i + 2] ?? ""];
    const reasons = [];
    if (!/QUERY PLAN|->|Scan/.test(plan)) reasons.push("no plan output");
    reasons.push(...checkPlanOutput(plan).failures);
    if (rule === "require-index" && !plan.includes(INDEX)) reasons.push(`does not use ${INDEX}`);
    results.push({ id, rule, pass: reasons.length === 0, reasons });
  }
  return results;
}

function selftest() {
  const text = [
    "=== Qa require-index", " QUERY PLAN", " Limit", "   ->  Bitmap Heap Scan on jobs", "         ->  Bitmap Index Scan on jobs_search_vector_idx",
    "=== Qb require-index", " QUERY PLAN", " Limit", "   ->  Seq Scan on jobs", "         Filter: (search_vector @@ ...)",
    "=== Qc no-seqscan", " QUERY PLAN", " Limit", "   ->  Index Scan using jobs_active_discovered_idx on jobs",
    "=== Qd require-index", "ERROR:  column \"search_vector\" does not exist",
  ].join("\n");
  const r = checkSearchExplain(text);
  const ok = r.length === 4 && r[0].pass && !r[1].pass && r[2].pass && !r[3].pass;
  console.log(`selftest: ${ok ? "PASS" : "FAIL"}`);
  process.exit(ok ? 0 : 1);
}

const isMain = process.argv[1] && process.argv[1].endsWith("check-search-explain.mjs");
if (isMain) {
  const arg = process.argv[2];
  if (arg === "--selftest") selftest();
  else if (!arg) { console.error("usage: node scripts/check-search-explain.mjs <saved.txt> | --selftest"); process.exit(2); }
  else {
    const results = checkSearchExplain(fs.readFileSync(arg, "utf8"));
    if (!results.length) { console.log("FAIL no '=== <id> <rule>' markers found"); process.exit(1); }
    for (const r of results) console.log(`${r.pass ? "PASS" : "FAIL"} ${r.id} (${r.rule})${r.reasons.length ? `: ${r.reasons.join("; ")}` : ""}`);
    process.exit(results.every((r) => r.pass) ? 0 : 1);
  }
}
