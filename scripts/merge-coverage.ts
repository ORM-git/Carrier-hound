/**
 * Merges the unit-test shards' coverage and applies the whole-suite thresholds.
 *
 * CI runs `npm run test:unit` as two vitest shards (vitest.shard.config.ts and
 * .github/workflows/ci.yml). Each shard writes its own istanbul map to
 * coverage-shard-<n>/coverage-final.json. A shard only sees about half of the
 * suite, so its percentages are a fraction of the suite's and the thresholds in
 * coverage-thresholds.json would fail every shard. This merges the maps first
 * and then compares the merged summary against those same thresholds, so the
 * coverage gate still measures the whole suite instead of one shard of it.
 *
 * Usage:
 *   npx tsx scripts/merge-coverage.ts
 *     CI: reads coverage-shards/ (the downloaded artifacts), writes coverage/.
 *
 *   npx tsx scripts/merge-coverage.ts --dir . --out coverage
 *     After running the two shards locally with --coverage.reportsDirectory=coverage-shard-<n>.
 *
 * Flags: --dir <path> (default coverage-shards), --out <path> (default coverage),
 *        --expect <n> (default 2, the number of shard reports to merge - it must match the
 *        unit-test matrix in ci.yml, or the gate fails with "expected N shard reports").
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createCoverageMap } from "istanbul-lib-coverage";
import coverageThresholds from "../coverage-thresholds.json";

type Metric = "lines" | "statements" | "functions" | "branches";
const METRICS: Metric[] = ["lines", "statements", "functions", "branches"];

function flag(name: string, fallback: string): string {
  const index = process.argv.indexOf(`--${name}`);
  const value = index === -1 ? undefined : process.argv[index + 1];
  return value && !value.startsWith("--") ? value : fallback;
}

/** Every coverage-final.json under dir, at any depth: the artifacts land in one subdirectory per shard. */
function findCoverageFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...findCoverageFiles(full));
    else if (entry.name === "coverage-final.json") found.push(full);
  }
  return found.sort();
}

const inputDir = flag("dir", "coverage-shards");
const outputDir = flag("out", "coverage");
const expectedShards = Number(flag("expect", "2"));

const files = findCoverageFiles(inputDir);
if (files.length !== expectedShards) {
  // Fail rather than merge what is there: two of three shards would report a
  // lower total as if it were the whole suite, and the gate would still pass.
  console.error(
    `[coverage] expected ${expectedShards} shard reports under ${inputDir}/, found ${files.length}` +
      (files.length > 0 ? `: ${files.map((file) => path.relative(inputDir, file)).join(", ")}` : "")
  );
  process.exit(1);
}

const coverageMap = createCoverageMap({});
for (const file of files) {
  coverageMap.merge(JSON.parse(readFileSync(file, "utf8")));
  console.log(`[coverage] merged ${path.relative(process.cwd(), file)}`);
}

const summary = coverageMap.getCoverageSummary();
mkdirSync(outputDir, { recursive: true });
writeFileSync(path.join(outputDir, "coverage-final.json"), `${JSON.stringify(coverageMap.toJSON())}\n`);

const totals: Record<string, unknown> = {};
for (const metric of METRICS) totals[metric] = summary[metric];
writeFileSync(
  path.join(outputDir, "coverage-summary.json"),
  `${JSON.stringify({ total: totals }, null, 2)}\n`
);

let below = 0;
console.log(`\n[coverage] ${coverageMap.files().length} files merged from ${files.length} shards`);
for (const metric of METRICS) {
  const pct = summary[metric].pct;
  const threshold = coverageThresholds[metric];
  const ok = typeof threshold !== "number" || pct >= threshold;
  if (!ok) below++;
  console.log(
    `  ${metric.padEnd(10)} ${String(pct).padStart(7)}%  threshold ${threshold === undefined ? "-" : `${threshold}%`}  ${ok ? "ok" : "BELOW"}`
  );
}

if (below > 0) {
  console.error(
    `\n[coverage] ${below} metric(s) below the whole-suite threshold in coverage-thresholds.json`
  );
  process.exit(1);
}
console.log("\n[coverage] merged report meets every whole-suite threshold");
