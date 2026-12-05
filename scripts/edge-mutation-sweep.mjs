// Mutation sweep for the Recommended edge fixtures. CI only (owner execution rule, 1 Dec): runs in the
// edge-soak workflow on this branch's PR. Each mutation edits one source file in the CI checkout, runs the edge
// suite, expects at least one failing test, then restores the file byte-identical (verified). Exit 1 if any
// mutation survives, an anchor is missing or ambiguous, or a restore does not match.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const ROUTE = "src/app/api/jobs/recommended/route.ts";
const VALIDATOR = "src/lib/checklist/rankedSnapshotLifecycle.ts";
const SUITE = "src/app/api/jobs/recommended/__tests__/edgeCases.test.ts";
const MUTATIONS = [
  ["weakened salary gate (boundary off by one)", ROUTE, `.gte("salary_min", minVal)`, `.gte("salary_min", minVal - 1)`],
  ["salary gate skipped on widened tiers", ROUTE, "if (salaryMinParam) {", "if (salaryMinParam && tierAnswers === answers) {"],
  ["seniority gate skipped on widened tiers", ROUTE, `if (experienceParam && experienceParam.trim()`, `if (tierAnswers === answers && experienceParam && experienceParam.trim()`],
  ["added end-of-results message", ROUTE, "      pageSize,\n    });", "      pageSize,\n      endOfResults: true,\n    });"],
  ["dropped RANKING_POOL_VERSION gate", ROUTE, "&& signedInUserId && rankingPoolVersion\n", "&& signedInUserId\n"],
  ["geography relaxation also drops role and category", ROUTE, "geography: (a) => ({ ...a, locations: [], country: null, countryCode: null }),", "geography: (a) => ({ ...a, locations: [], country: null, countryCode: null, roles: [], categories: [] }),"],
  ["validator accepts any owner- id", VALIDATOR, "s.continuationPolicy.decidedBy === ROW71_SETTLED_POLICY_ID", `String(s.continuationPolicy.decidedBy).toLowerCase().startsWith("owner-2026-12-01")`],
];

const rows = [];
let bad = 0;
for (const [name, file, from, to] of MUTATIONS) {
  const orig = readFileSync(file, "utf8");
  const hits = orig.split(from).length - 1;
  if (hits !== 1) { rows.push(`| ${name} | anchor found ${hits}x | ERROR |`); bad++; continue; }
  writeFileSync(file, orig.replace(from, to));
  let failed = [];
  try {
    execFileSync("npx", ["vitest", "run", SUITE, "--reporter=json", "--outputFile=mutation-out.json"], { stdio: "ignore", shell: process.platform === "win32" });
  } catch { /* non-zero exit = some test failed, which is what we want */ }
  finally { writeFileSync(file, orig); }
  if (readFileSync(file, "utf8") !== orig) { console.error(`restore mismatch: ${file}`); process.exit(1); }
  try {
    const r = JSON.parse(readFileSync("mutation-out.json", "utf8"));
    failed = r.testResults.flatMap((t) => t.assertionResults.filter((a) => a.status === "failed").map((a) => `${a.ancestorTitles[0].split(" ")[0]}/${a.title}`));
  } catch { failed = ["(no report: suite crashed)"]; }
  const ids = Array.from(new Set(failed.map((f) => f.split("/")[0])));
  rows.push(`| ${name} | ${failed.length} failing (${ids.join(", ")}) | ${failed.length ? "killed" : "SURVIVED"} |`);
  if (!failed.length) bad++;
}
const table = ["| Mutation | Edge-suite result | Verdict |", "|---|---|---|", ...rows].join("\n");
console.log(table);
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `## Edge mutation sweep\n\n${table}\n`, { flag: "a" });
process.exit(bad ? 1 : 0);
