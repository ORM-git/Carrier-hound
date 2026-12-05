#!/usr/bin/env node
/**
 * Row 66: reads one saved plan from docs/proposed/row66_fallback_explain.READONLY.sql and prints PASS or FAIL.
 * PASS: plan text present, a Limit node, no Seq Scan on a guarded table (checkPlanOutput). Names the index used.
 * Empty or error output is FAIL, never PASS.
 * Usage: node scripts/check-row66-explain.mjs <plan.txt> [...more]
 */
import fs from "node:fs";
import { pathToFileURL } from "node:url";
import { checkPlanOutput } from "./check-plan-regression.mjs";

export const TRGM_INDEXES = ["idx_jobs_title_trgm", "jobs_title_trgm_idx"];

export function checkRow66Plan(text) {
  const reasons = [];
  if (!/Scan|->/.test(text)) reasons.push("no plan output");
  if (!/\bLimit\b/.test(text)) reasons.push("no Limit node (query is not bounded)");
  reasons.push(...checkPlanOutput(text).failures);
  const indexes = Array.from(new Set(Array.from(text.matchAll(/Index (?:Only )?Scan (?:Backward )?(?:using|on) (\w+)/g), (m) => m[1])));
  return { pass: reasons.length === 0, reasons, indexes, usesTrigram: indexes.some((i) => TRGM_INDEXES.includes(i)) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const files = process.argv.slice(2);
  if (files.length === 0) { console.error("usage: node scripts/check-row66-explain.mjs <plan.txt> [...more]"); process.exit(2); }
  let failed = 0;
  for (const f of files) {
    const r = checkRow66Plan(fs.readFileSync(f, "utf8"));
    if (!r.pass) failed++;
    console.log(`${r.pass ? "PASS" : "FAIL"} ${f} | indexes: ${r.indexes.join(", ") || "none"}${r.pass ? "" : ` | ${r.reasons.join("; ")}`}`);
  }
  process.exit(failed ? 1 : 0);
}
