/**
 * How many shards a CI run needs.
 *
 * Owner, 12 Dec: "2 ko kardo" - a small diff should not occupy the whole matrix. The reason it matters is the
 * queue: shards are jobs, jobs wait for runners, so a five-file docs change holding six script-suite slots and
 * three vitest slots starves the pull requests that need them.
 *
 * Two rules keep that from weakening the gate:
 *   1. Every registered suite and every collected test file still runs exactly once. Only the number of jobs
 *      they are spread across changes.
 *   2. A hot path always gets the full matrix. Those are the files where a red run is most likely and where the
 *      split hides a failure least - the feed, the middleware, the security gates, ingest and the lockfile.
 *
 * The plan is a pure function so it can be tested as a decision, and so the job that prints it and the job that
 * uses it cannot disagree.
 */

export interface ShardPlan {
  /** Shard numbers to run, e.g. [1, 2]. */
  suiteShards: number[];
  suiteTotal: number;
  unitShards: number[];
  unitTotal: number;
  mode: "full" | "small";
  reason: string;
  hotPaths: string[];
  fileCount: number;
}

export const FULL_MATRIX = { suite: 6, unit: 3 } as const;
export const SMALL_MATRIX = { suite: 2, unit: 2 } as const;
/** A diff this small, with no hot path in it, does not need the full matrix. */
export const SMALL_DIFF_MAX_FILES = 5;

/** Prefixes (directories, with a trailing slash) and exact paths that always get the full matrix. */
export const HOT_PATH_PREFIXES: readonly string[] = [
  "src/app/jobs/",
  "src/lib/jobs/",
  "src/app/api/jobs/",
  "src/lib/security/",
  "src/lib/companies/",
  "scripts/ingest",
  "supabase/",
  ".github/workflows/",
];
export const HOT_PATH_EXACT: readonly string[] = [
  "src/middleware.ts",
  "package.json",
  "package-lock.json",
  "vitest.config.ts",
  "vitest.shard.config.ts",
];

const normalise = (file: string): string => file.trim().replace(/^\.\//, "");

export function isHotPath(file: string): boolean {
  const f = normalise(file);
  return HOT_PATH_EXACT.includes(f) || HOT_PATH_PREFIXES.some((p) => f.startsWith(p));
}

const range = (n: number): number[] => Array.from({ length: n }, (_, i) => i + 1);

function plan(
  size: { suite: number; unit: number },
  mode: "full" | "small",
  reason: string,
  hotPaths: string[],
  fileCount: number,
): ShardPlan {
  return {
    suiteShards: range(size.suite),
    suiteTotal: size.suite,
    unitShards: range(size.unit),
    unitTotal: size.unit,
    mode,
    reason,
    hotPaths,
    fileCount,
  };
}

/**
 * @param changedFiles the files this run changed, or null when they could not be determined (a shallow clone, a
 *   force-push with no usable base, a new branch). Unknown always means the full matrix: a cheaper run is only
 *   ever chosen on evidence, never on the absence of it.
 */
export function planShards(changedFiles: readonly string[] | null): ShardPlan {
  if (changedFiles === null) {
    return plan(FULL_MATRIX, "full", "changed files could not be determined, so the full matrix runs", [], 0);
  }
  const files = Array.from(new Set(changedFiles.map(normalise).filter((f) => f.length > 0)));
  if (files.length === 0) {
    // A committed PR with no changed files is far more likely a diff that did not resolve than an empty change.
    // Same rule as an unknown base: the cheaper run is chosen on evidence, not on the absence of it.
    return plan(FULL_MATRIX, "full", "no changed files detected, so the full matrix runs", [], 0);
  }
  const hot = files.filter(isHotPath);
  if (hot.length > 0) {
    return plan(FULL_MATRIX, "full", `hot path touched: ${hot.join(", ")}`, hot, files.length);
  }
  if (files.length <= SMALL_DIFF_MAX_FILES) {
    return plan(SMALL_MATRIX, "small", `${files.length} changed file(s), none on a hot path`, [], files.length);
  }
  return plan(FULL_MATRIX, "full", `${files.length} changed files, above the ${SMALL_DIFF_MAX_FILES}-file threshold`, [], files.length);
}

/** One line the CI summary shows, so which shards ran is visible without reading the workflow. */
export function describePlan(p: ShardPlan): string {
  return `shards: script-suites ${p.suiteShards.length}/${p.suiteTotal}, unit-tests ${p.unitShards.length}/${p.unitTotal} (${p.mode}: ${p.reason})`;
}
