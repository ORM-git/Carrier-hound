/**
 * Deploy drift: is what production serves the same commit main is on?
 *
 * The complaint this exists for: on 22 Dec the canonical production deployment sat on 6297405c while main was
 * 7ee5b2ca, and nothing said so. A deploy that fails silently and a deploy that never started look identical from
 * outside, and the only thing that distinguishes them from a healthy site is comparing the two commits.
 *
 * Two rules make it usable rather than noisy:
 *
 *  1. Being behind is only a failure once the build has had time to run. Every merge makes production behind main
 *     for a few minutes, so the check stays quiet for `graceMinutes` after main's head landed. Without that it
 *     cries wolf on every merge and gets ignored within a week.
 *  2. Being on a commit main does not have is always a failure, and it is the worse of the two. That is not lag;
 *     something deployed a commit that is not on main, and no amount of waiting fixes it.
 *
 * A main that production has never reported at all is silent rather than red: a fresh repo state has no deployment
 * to be behind.
 */

export interface ProductionVersion {
  commit: string;
  buildId?: string;
  builtAt?: string;
}

export interface DriftInput {
  mainSha: string;
  /** ISO timestamp of when main's head commit landed. */
  mainCommittedAt: string;
  /** What the site reports, or null when it reports nothing usable. */
  production: ProductionVersion | null;
  /** True when production's commit is an ancestor of main (i.e. main simply moved on). */
  productionIsAncestorOfMain: boolean;
  /** How many commits main is ahead, when that is knowable; informational only. */
  commitsAhead?: number;
  now: Date;
  graceMinutes?: number;
}

export interface DriftVerdict {
  ok: boolean;
  message: string;
}

export const DEFAULT_GRACE_MINUTES = 20;

function minutesSince(iso: string, now: Date): number | null {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return null;
  return (now.getTime() - then) / 60000;
}

export function judgeDeployDrift(input: DriftInput): DriftVerdict {
  const grace = input.graceMinutes ?? DEFAULT_GRACE_MINUTES;
  const prod = input.production;

  if (!prod || !prod.commit) {
    return {
      ok: true,
      message:
        "Production reports no commit yet, so there is nothing to compare. This is silent by design: a fresh " +
        "repo state has no deployment to be behind.",
    };
  }

  if (prod.commit === input.mainSha) {
    return {
      ok: true,
      message: `In sync: production serves ${prod.commit}${prod.buildId ? ` (build ${prod.buildId})` : ""}, which is main's head.`,
    };
  }

  const prodShort = prod.commit.slice(0, 12);
  const mainShort = input.mainSha.slice(0, 12);

  if (!input.productionIsAncestorOfMain) {
    return {
      ok: false,
      message:
        `Production is on a commit main does not have. Production serves ${prodShort}` +
        `${prod.builtAt ? ` (built ${prod.builtAt})` : ""}, main is ${mainShort}. This is not lag: something ` +
        `deployed a commit that is not on main, and waiting will not fix it.`,
    };
  }

  const ageMinutes = minutesSince(input.mainCommittedAt, input.now);
  const ahead = input.commitsAhead && input.commitsAhead > 0 ? ` by ${input.commitsAhead} commit(s)` : "";
  const behindLine =
    `Production is behind main${ahead}. Production serves ${prodShort}` +
    `${prod.builtAt ? ` (built ${prod.builtAt})` : ""}; main is ${mainShort}` +
    `${ageMinutes === null ? "" : `, which landed ${Math.round(ageMinutes)} minute(s) ago`}.`;

  if (ageMinutes !== null && ageMinutes < grace) {
    return {
      ok: true,
      message: `${behindLine} Within the ${grace}-minute build window, so this is lag rather than drift.`,
    };
  }

  return {
    ok: false,
    message: `${behindLine} No production deployment of main's head within ${grace} minutes: the build did not run, or it failed silently.`,
  };
}
