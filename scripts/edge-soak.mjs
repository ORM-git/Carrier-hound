// Soak for the checklist/ranking lane. CI only (owner execution rule, 1 Dec): the full checklist suite, #1006's flag
// matrix, #1003's flip replays, the edge fixtures and the flip rehearsal run SOAK_ITERATIONS times (default 20),
// each with vitest's shuffled order under a recorded seed. Writes a flake log (seed, test, first error line) and per-file
// duration medians; compares them with docs/proposed/edge_perf_baseline.json when it exists. Durations depend on the
// runner (environment-dependent): drift is reported, never gated. Exit 1 only if any test failed in any iteration.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FILES = [
  "src/lib/checklist/__tests__",
  "src/app/api/jobs/recommended/__tests__/flagMatrix.test.ts",
  "src/app/api/jobs/recommended/__tests__/flipReplay.test.ts",
  "src/app/api/jobs/recommended/__tests__/edgeCases.test.ts",
  "src/app/api/jobs/recommended/__tests__/flipRehearsal.test.ts",
  "src/app/api/jobs/recommended/__tests__/tierContinuation.test.ts",
  "src/app/api/jobs/recommended/__tests__/sharedRankingCache.test.ts",
];
const N = Number(process.env.SOAK_ITERATIONS || 20);
const BASELINE = "docs/proposed/edge_perf_baseline.json";

const flakes = [], durations = {}, totals = [];
for (let seed = 1; seed <= N; seed++) {
  const out = `soak-${seed}.json`;
  try {
    execFileSync("npx", ["vitest", "run", ...FILES, "--sequence.shuffle", `--sequence.seed=${seed}`, "--reporter=json", `--outputFile=${out}`], { stdio: "ignore" });
  } catch { /* failures are read from the report below */ }
  if (!existsSync(out)) { flakes.push({ seed, test: "(whole run)", error: "no report written: runner crashed" }); continue; }
  const r = JSON.parse(readFileSync(out, "utf8"));
  totals.push({ seed, passed: r.numPassedTests, failed: r.numFailedTests, total: r.numTotalTests });
  for (const f of r.testResults) {
    const file = f.name.replace(/^.*?(src\/)/, "$1");
    (durations[file] ??= []).push(f.endTime - f.startTime);
    for (const a of f.assertionResults.filter((x) => x.status === "failed")) flakes.push({ seed, test: `${file} > ${a.fullName}`, error: String(a.failureMessages?.[0] ?? "").split("\n")[0] });
    if (f.status === "failed" && !f.assertionResults.some((x) => x.status === "failed")) flakes.push({ seed, test: file, error: String(f.message || "suite failed to load").split("\n")[0] });
  }
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const perf = Object.fromEntries(Object.entries(durations).sort().map(([f, xs]) => [f, { medianMs: median(xs), maxMs: Math.max(...xs), runs: xs.length }]));
writeFileSync("soak-perf.json", JSON.stringify({ environment: `GitHub Actions ${process.env.RUNNER_OS ?? "local"} ${process.env.ImageOS ?? ""} node ${process.version}`.trim(), iterations: N, perf }, null, 1));
const base = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, "utf8")) : null;

const md = [`## Soak: ${N} seeded iterations (seeds 1..${N}, shuffled order)`, "",
  `Tests per iteration: ${totals.map((t) => `${t.passed}/${t.total}`).filter((v, i, a) => a.indexOf(v) === i).join(", ")}; iterations with a failure: ${totals.filter((t) => t.failed).length}/${N}`, "",
  "### Flake log", flakes.length ? ["| Seed | Test | First error line |", "|---|---|---|", ...flakes.map((f) => `| ${f.seed} | ${f.test} | ${f.error.replace(/\|/g, "\\|").slice(0, 200)} |`)].join("\n") : "No failures in any iteration.", "",
  `### Per-file duration (environment-dependent: ${base ? `baseline ${base.environment}` : "no committed baseline"}; this run ${JSON.parse(readFileSync("soak-perf.json", "utf8")).environment})`,
  "| File | Median ms | Max ms | Baseline median ms | Drift |", "|---|---|---|---|---|",
  ...Object.entries(perf).map(([f, p]) => {
    const b = base?.perf?.[f]?.medianMs;
    return `| ${f} | ${p.medianMs} | ${p.maxMs} | ${b ?? "n/a"} | ${b ? `${(((p.medianMs - b) / b) * 100).toFixed(1)}%` : "n/a"} |`;
  })].join("\n");
console.log(md);
writeFileSync("soak-report.md", md + "\n");
if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, md + "\n", { flag: "a" });
process.exit(flakes.length ? 1 : 0);
