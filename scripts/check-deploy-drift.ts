/**
 * Does production serve main's head? Run by .github/workflows/deploy-drift.yml every 15 minutes.
 *
 * Exits non-zero with both shas and the direction of the mismatch when production has drifted. Being a few minutes
 * behind is not drift - see src/lib/deploy/driftCheck.ts for the two rules that make that distinction.
 *
 * No secret: the repo is public, so main's head comes from git itself and the site's commit from its own public
 * version endpoint.
 */
import { execFileSync } from "node:child_process";
import { judgeDeployDrift, type ProductionVersion } from "../src/lib/deploy/driftCheck";

const REPO_URL = process.env.DRIFT_REPO_URL || "https://github.com/ORM-git/Carrier-hound.git";
const VERSION_URL = process.env.DRIFT_VERSION_URL || "https://careermonke.com/api/version";

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

async function readProduction(): Promise<ProductionVersion | null> {
  try {
    const res = await fetch(VERSION_URL, { headers: { accept: "application/json" } });
    if (!res.ok) {
      console.log(`[drift] version endpoint answered ${res.status}; treating production as unreported.`);
      return null;
    }
    const body = (await res.json()) as Partial<ProductionVersion>;
    if (!body || typeof body.commit !== "string" || body.commit.length === 0) return null;
    return { commit: body.commit, buildId: body.buildId, builtAt: body.builtAt };
  } catch (err) {
    console.log(`[drift] version endpoint unreachable (${(err as Error).message}); treating production as unreported.`);
    return null;
  }
}

/**
 * How long it has been since the previous run, printed on every run (30 Dec 2026).
 *
 * This check declared a 15-minute cron and GitHub delivered a median of 6.5 hours for a week - 27 runs, worst gap 10.6
 * hours - and nothing in any run said so, which is how a check that exists to notice production falling behind went
 * unnoticed itself. The worker now drives it (FALLBACK_WORKFLOWS in workers/ingest-ts-trigger), so the gap should be
 * half an hour or less; this line is what makes a regression to hours visible in the run rather than in a chart nobody
 * has. Never fails the run: the drift verdict is the thing that reds.
 */
async function reportCadence(): Promise<void> {
  try {
    const res = await fetch("https://api.github.com/repos/ORM-git/Carrier-hound/actions/workflows/deploy-drift.yml/runs?per_page=2", {
      headers: { accept: "application/vnd.github+json" },
    });
    if (!res.ok) return;
    const body = (await res.json()) as { workflow_runs?: Array<{ created_at?: string }> };
    const previous = body.workflow_runs?.[1]?.created_at;
    if (!previous) return;
    const gapMinutes = Math.round((Date.now() - Date.parse(previous)) / 60_000);
    if (!Number.isFinite(gapMinutes)) return;
    const line = `previous run was ${gapMinutes} min ago`;
    // 90 minutes is three of the worker's 30-minute ticks: past that, the clock driving this check has stopped.
    if (gapMinutes > 90) console.log(`::warning title=Drift check cadence::${line} - the worker should be driving this every 30 minutes`);
    else console.log(`[drift] ${line}`);
  } catch {
    // A cadence line that cannot be read is not a reason to fail the drift check.
  }
}

async function main(): Promise<void> {
  await reportCadence();
  git(["fetch", "--quiet", "--depth=60", REPO_URL, "main"]);
  const mainSha = git(["rev-parse", "FETCH_HEAD"]);
  const mainCommittedAt = git(["log", "-1", "--format=%cI", mainSha]);

  const production = await readProduction();

  let productionIsAncestorOfMain = false;
  let commitsAhead: number | undefined;
  if (production && production.commit !== mainSha) {
    try {
      git(["fetch", "--quiet", "--depth=60", REPO_URL, production.commit]);
      execFileSync("git", ["merge-base", "--is-ancestor", production.commit, mainSha]);
      productionIsAncestorOfMain = true;
      commitsAhead = Number(git(["rev-list", "--count", `${production.commit}..${mainSha}`])) || undefined;
    } catch {
      // Not an ancestor, or not fetchable at all. Either way main does not have it, which is the worse failure.
      productionIsAncestorOfMain = false;
    }
  }

  const verdict = judgeDeployDrift({
    mainSha,
    mainCommittedAt,
    production,
    productionIsAncestorOfMain,
    commitsAhead,
    now: new Date(),
  });

  console.log(`[drift] main=${mainSha} production=${production?.commit ?? "(unreported)"}`);
  console.log(`[drift] ${verdict.message}`);

  if (!verdict.ok) {
    // The annotation is what makes the run page say why; the non-zero exit is what Cron Failure Visibility Alert
    // turns into an issue and a Sentry event.
    const escaped = verdict.message.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
    console.log(`::error title=Deploy drift::${escaped}`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(`[drift] check failed to run: ${(err as Error).message}`);
  process.exit(1);
});
