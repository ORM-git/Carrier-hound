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

async function main(): Promise<void> {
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
