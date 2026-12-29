/**
 * A source directory called `build` is not build output.
 *
 * `.gitignore` had `build/` with no leading slash (29 Dec 2026), which matches a `build` directory at ANY depth. Two
 * source trees in this repository are called that - `src/lib/build/` and `src/components/build/` - so a new file in
 * either was silently ignored: `git add` skipped it without an error and the commit looked complete. It was found when
 * a new test file under `src/components/build/` was skipped and the commit that should have carried it came out empty;
 * a partial commit would have been silent.
 *
 * The rule is now `/build/`, anchored to the repository root, and this suite is the guard so the trap cannot come back
 * quietly. It asserts both directions, on the RULE rather than on the files that happen to exist on one branch:
 *
 *  - a hypothetical source path under a `build` directory must not be ignored (the pattern), and
 *  - the real build outputs must still be ignored (or the rule was deleted rather than anchored), and
 *  - every path git currently TRACKS that has a `build` segment must not be ignored - which is the state that breaks
 *    the next commit, and the one a pattern-only check cannot see.
 *
 * Run with: npx tsx scripts/test-source-paths-not-ignored.ts
 */
import { spawnSync } from "node:child_process";

/**
 * Paths that must be visible, whether or not they exist yet: the rule is what is being tested, and a check that needed
 * the files to exist would have been red on every branch that did not carry them.
 */
const MUST_BE_VISIBLE = [
  "src/lib/build/staleBuild.ts",
  "src/lib/build/__tests__/staleBuild.test.ts",
  "src/components/build/StaleBuildWatcher.tsx",
  "src/features/build/index.ts",
];

/** Build output the rule is for. Still ignored, or the anchoring went too far and the repository would track builds. */
const MUST_STAY_IGNORED = ["build/index.js", "out/index.html", ".next/build-manifest.json", "dist/app.js"];

function git(args: string[]) {
  const res = spawnSync("git", args, { encoding: "utf8" });
  if (res.error) throw res.error;
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`git ${args.join(" ")} failed (${res.status}): ${res.stderr || res.stdout}`);
  }
  return res;
}

/**
 * True when an ignore RULE matches this path, whether or not the path exists and whether or not it is tracked.
 *
 * `--no-index` is the point. Without it, `git check-ignore` answers "not ignored" for anything already in the index -
 * it is built to explain how a tracked file got tracked - so the tracked half below could never fail, and a check that
 * cannot fail is worse than none. With it, the question is the rule's answer alone.
 */
function isIgnored(path: string): boolean {
  return git(["check-ignore", "--no-index", "--quiet", path]).status === 0;
}

let failures = 0;
const fail = (message: string) => {
  failures += 1;
  console.error(`FAIL ${message}`);
};
const pass = (message: string) => console.log(`PASS ${message}`);

for (const path of MUST_BE_VISIBLE) {
  if (isIgnored(path)) fail(`${path} would be ignored by .gitignore - a source file there could never be committed`);
  else pass(`${path} would be committed`);
}

for (const path of MUST_STAY_IGNORED) {
  if (!isIgnored(path)) fail(`${path} is no longer ignored - the build-output rule was removed, not anchored`);
  else pass(`${path} is still ignored`);
}

// The tracked half: any file in the index whose path has a `build` segment must not be ignored. On a branch with no
// such files this loop does nothing, which is correct - and it is the check that fires the moment one appears.
const tracked = git(["ls-files"]).stdout.split("\n").filter(Boolean);
const trackedInBuildDirs = tracked.filter((p) => p.split("/").slice(0, -1).includes("build"));
for (const path of trackedInBuildDirs) {
  if (isIgnored(path)) fail(`${path} is tracked but ignored - the next change to it would be dropped by git add`);
}
pass(`every tracked path with a build segment is visible (${trackedInBuildDirs.length} checked)`);

if (failures > 0) {
  console.error(`\n${failures} problem(s): a source path is hidden by an ignore rule, or build output is being tracked.`);
  process.exit(1);
}
console.log(`\nAll ${MUST_BE_VISIBLE.length} source paths visible, all ${MUST_STAY_IGNORED.length} build outputs still ignored.`);
