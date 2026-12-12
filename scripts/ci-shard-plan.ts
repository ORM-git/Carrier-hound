/**
 * Prints the shard plan for this CI run and writes it to GITHUB_OUTPUT.
 *
 * The decision itself lives in src/lib/ci/shardPlan.ts, where it is tested; this file only supplies the changed
 * files and publishes the result. Anything it cannot determine means the full matrix, never a cheaper run.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { describePlan, planShards } from "../src/lib/ci/shardPlan";

function changedFiles(): string[] | null {
  const base = (process.env.BASE_SHA ?? "").trim();
  // A new branch pushes 0000000, and a force-push can leave no usable base: both mean "unknown", not "nothing".
  if (base.length === 0 || /^0+$/.test(base)) return null;
  for (const range of [`${base}...HEAD`, base]) {
    try {
      const out = execFileSync("git", ["diff", "--name-only", "--diff-filter=ACMR", range], { encoding: "utf8" });
      return out.split("\n").map((line) => line.trim()).filter(Boolean);
    } catch {
      // Fall through to the next form; a failure here is not a reason to shrink the matrix.
    }
  }
  return null;
}

const plan = planShards(changedFiles());
const summary = describePlan(plan);

const outputs: Record<string, string> = {
  suite_shards: JSON.stringify(plan.suiteShards),
  suite_total: String(plan.suiteTotal),
  unit_shards: JSON.stringify(plan.unitShards),
  unit_total: String(plan.unitTotal),
  mode: plan.mode,
  summary,
};

if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([k, v]) => `${k}=${v}`).join("\n") + "\n");
}
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      "### CI shard plan",
      "",
      summary,
      "",
      `- mode: ${plan.mode}`,
      `- changed files: ${plan.fileCount}`,
      `- hot paths: ${plan.hotPaths.length > 0 ? plan.hotPaths.join(", ") : "none"}`,
      "",
    ].join("\n"),
  );
}
console.log(summary);
