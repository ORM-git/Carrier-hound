/**
 * The performance budget's verdict, as a line a reader can act on without opening ci.yml.
 *
 * The step that runs this is `continue-on-error: true` in .github/workflows/ci.yml, so it cannot fail the build. It used
 * to print `FAIL: performance 72 is below the hard floor 77` under a green job, which reads as a hard failure to anyone
 * scanning the log. A line that reports on something other than what it measures is the same shape as a shard deal that
 * moves a suite into a shard with no build: the gate says one thing and does another.
 *
 * So the verdict names its own status, shows every run it took the median from, and shows the spread - one head
 * measured 49, 74 and 72 across runs, a 25-point spread, and a median without its spread hides exactly the thing that
 * keeps the budget from being tightened.
 *
 * No Lighthouse, no Chrome, no filesystem: this module only formats a decision that was already made.
 */

/** The middle value, or the mean of the middle two when the count is even. */
export function medianOf(values) {
  if (!values.length) throw new Error("medianOf needs at least one value");
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** What would have to be true for this step to become blocking. Stated once, used in every below-floor line. */
export const BLOCKING_CONDITION =
  "It becomes blocking when a CI-runner median is stable enough to defend - a separate call, made with the numbers in hand.";

/**
 * @param {{scores: number[], floor: number, baseline: number}} input
 * @returns {{median: number, spread: number, level: "pass"|"advisory-below-baseline"|"advisory-below-floor", exitCode: number, line: string}}
 */
export function perfVerdict({ scores, floor, baseline }) {
  if (!Array.isArray(scores) || scores.length === 0) throw new Error("perfVerdict needs at least one score");
  const median = Math.round(medianOf(scores));
  const spread = Math.max(...scores) - Math.min(...scores);
  const runs = `runs ${scores.join(", ")}`;
  const spreadText = `${spread} point${spread === 1 ? "" : "s"} across ${scores.length} run${scores.length === 1 ? "" : "s"}`;

  if (median < floor) {
    return {
      median,
      spread,
      level: "advisory-below-floor",
      exitCode: 1,
      line:
        `ADVISORY (non-blocking): performance median ${median} (${runs}; spread ${spreadText}) is below the hard floor ${floor}. ` +
        `This step carries continue-on-error in .github/workflows/ci.yml, so it cannot fail the build. ${BLOCKING_CONDITION}`,
    };
  }
  if (median < baseline) {
    return {
      median,
      spread,
      level: "advisory-below-baseline",
      exitCode: 0,
      line:
        `ADVISORY (non-blocking): performance median ${median} (${runs}; spread ${spreadText}) is below the measured baseline ${baseline} but at or above the hard floor ${floor}. ` +
        `Investigate when convenient. ${BLOCKING_CONDITION}`,
    };
  }
  return {
    median,
    spread,
    level: "pass",
    exitCode: 0,
    line: `PASS: performance median ${median} (${runs}; spread ${spreadText}) meets the measured baseline ${baseline}.`,
  };
}
