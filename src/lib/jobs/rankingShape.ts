/**
 * Everything that shapes the order and the marking of a ranked feed page, in one object, hashed into one version.
 *
 * Why this exists: the shared ranked-list cache (#978) stores the composed id order for a reader and replays it on the
 * next request. A cached page is only safe while the rules that produced it are unchanged, and those rules are not
 * only the data - they are the relaxation ladder's rungs, their order, their labels, the "Broader match" pill and the
 * salary-floor wording, plus the score revision the numbers were computed under. A change to any of them makes every
 * stored page wrong in the same way a new data wave does, so the version that goes into the cache key has to move.
 *
 * The fixed-key-set test in __tests__/rankingShape.test.ts is the point of this file: a new shaping input must be
 * registered here to be hashed, and the test fails until it is. That turns "remember to add it" into a build error.
 *
 * Scope, precisely: RANKING_SHAPE covers what shapes the RANKED ORDER and its marking - the rungs and their order, the
 * labels and the pill, the salary-floor wording, the score revision. It does NOT cover what only reshapes the pool READ
 * (the edge pool cache in #2212 stores the raw strict-pool rows keyed on the request URL, before ranking and before any
 * fold), because invalidating the ranked cache on a pool-read change would throw away every stored page for nothing.
 *
 * cm/collapse-identical-postings (the identical-postings fold) is not in this tree yet. The fold merges identical
 * postings, so it does reshape the ranked order and it DOES belong here: if it merges after this, its author must add
 * its config to RANKING_SHAPE in the same PR. The fixed-key-set test fails if they do not, and the fold is then covered
 * by the same version as everything else.
 */
import { fnv1aHex, MATCH_SCORE_VERSION } from "@/lib/matcher/scoring";
import {
  LADDER_RUNGS,
  planRungs,
  RELAXED_PILL,
  RUNG_LABEL,
  RUNG_RELAXATION,
  SALARY_FLOOR_LABEL,
  SALARY_FLOOR_RELAXATION,
} from "@/lib/jobs/relaxationLadder";

/**
 * The shaping inputs. Every value here is a constant or a pure function of constants: no request state, no clock, no
 * environment. Two processes with the same code compute the same version.
 */
export const RANKING_SHAPE = {
  /** The rungs that exist, in the order the ladder declares them. */
  rungs: LADDER_RUNGS,
  /** The order they are tried in when every rung is active - what a reader actually sees relaxed, and in what order. */
  rungOrder: planRungs(Object.fromEntries(LADDER_RUNGS.map((r) => [r, true]))),
  /** Which filter each rung gives way on, and the label it prints. */
  relaxations: RUNG_RELAXATION,
  labels: RUNG_LABEL,
  /** The one pill every widened row carries. */
  pill: RELAXED_PILL,
  /** The salary-floor relaxation, which is not a ladder rung but does change what a widened page says. */
  salaryFloor: { relaxation: SALARY_FLOOR_RELAXATION, label: SALARY_FLOOR_LABEL },
  /** The score formula's revision: a page's numbers are only comparable under the same one. */
  scoreRevision: MATCH_SCORE_VERSION,
} as const;

/** JSON with object keys sorted at every level, so the hash never depends on property order. */
export function canonicalJson(value: unknown): string {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") {
      return Object.fromEntries(Object.keys(v as Record<string, unknown>).sort().map((k) => [k, walk((v as Record<string, unknown>)[k])]));
    }
    return v;
  };
  return JSON.stringify(walk(value));
}

let cached: string | null = null;

/**
 * The version that goes into the ranked-list cache key as `cfg-`. Computed once per process; a constant object cannot
 * change under a running process, and a redeploy that changes it is exactly when the key should move.
 */
export function ladderConfigVersion(): string {
  if (cached === null) cached = fnv1aHex(canonicalJson(RANKING_SHAPE));
  return cached;
}
