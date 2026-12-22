import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { FALLBACK_WORKFLOWS } from "../src/index";

const WORKFLOW_DIR = path.resolve(__dirname, "../../../.github/workflows");

/**
 * Minutes between fires for a cron that declares a fixed interval, or null when this guard does not claim to
 * understand the expression.
 *
 * Why this exists: description-backfill.yml moved from a daily 02:00 cron to `40 0-23/6 * * *` on 21 Dec 2026
 * and its FALLBACK_WORKFLOWS entry kept cadenceMinutes 1440. Nothing failed. The fallback simply stopped being
 * a backstop - it would have waited 26 hours behind a six-hour schedule and called that normal - and the only
 * reason it was found is that a slot was missed and someone read the worker's source.
 *
 * A constant typed beside a cron is a second description of the first, and second descriptions drift. So the
 * registry is checked against the workflows themselves.
 *
 * Deliberately narrow: only the shapes below are claimed. A cron this guard cannot read is skipped by name and
 * counted, never guessed at. A parser that tries to cover every shape this repo might grow is a second source
 * of wrong answers, which is the problem it is meant to solve.
 */
export function intervalMinutesFromCron(cron: string): number | null {
  const fields = cron.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const [minute, hour, dom, month, dow] = fields;
  if (month !== "*") return null;

  // `*/N` or `0-23/N` over the whole day: the interval is N hours, and only when N divides 24 (otherwise the
  // fires are not evenly spaced and "cadence" has no single value).
  const hourStep = hour.match(/^(?:\*|0-23)\/(\d+)$/);
  if (hourStep && dom === "*" && dow === "*") {
    const n = Number(hourStep[1]);
    return n > 0 && 24 % n === 0 ? n * 60 : null;
  }

  // A single hour every day.
  if (/^\d{1,2}$/.test(hour) && dom === "*" && dow === "*") return 1440;

  // A single hour on a single weekday.
  if (/^\d{1,2}$/.test(hour) && dom === "*" && /^\d$/.test(dow)) return 10080;

  // Every hour: the interval comes from the minutes, if they are evenly spaced.
  if (hour === "*" && dom === "*" && dow === "*") return uniformMinuteGap(minute);

  return null;
}

/** The gap between fires inside the hour, when the minute field declares one even gap. */
function uniformMinuteGap(minute: string): number | null {
  if (minute === "*") return 60;
  const step = minute.match(/^(?:\*|0-59)\/(\d+)$/);
  if (step) {
    const n = Number(step[1]);
    return n > 0 && 60 % n === 0 ? n : null;
  }
  if (/^\d{1,2}(,\d{1,2})+$/.test(minute)) {
    const mins = minute.split(",").map(Number).sort((a, b) => a - b);
    const gaps = mins.slice(1).map((m, i) => m - mins[i]).concat([60 - mins[mins.length - 1] + mins[0]]);
    const first = gaps[0];
    return first > 0 && gaps.every((g) => g === first) && 60 % first === 0 ? first : null;
  }
  return null;
}

/** The single `cron:` a workflow declares, or null when it declares none or more than one. */
function cronOf(workflow: string): string | null {
  const file = path.join(WORKFLOW_DIR, workflow);
  if (!fs.existsSync(file)) return null;
  const crons = [...fs.readFileSync(file, "utf8").matchAll(/^\s*-\s*cron:\s*['"]?([^'"\n#]+?)['"]?\s*(?:#.*)?$/gm)].map((m) => m[1].trim());
  return crons.length === 1 ? crons[0] : null;
}

describe("the cron parser itself", () => {
  it("reads the shapes it claims", () => {
    expect(intervalMinutesFromCron("40 0-23/6 * * *")).toBe(360); // description-backfill
    expect(intervalMinutesFromCron("17 */2 * * *")).toBe(120); // ingest
    expect(intervalMinutesFromCron("7,37 * * * *")).toBe(30); // radar-refresh, minute list
    expect(intervalMinutesFromCron("*/30 * * * *")).toBe(30);
    expect(intervalMinutesFromCron("0 2 * * *")).toBe(1440); // daily
    expect(intervalMinutesFromCron("15 3 * * 1")).toBe(10080); // weekly
  });

  it("refuses the shapes it does not claim, instead of guessing", () => {
    expect(intervalMinutesFromCron("0 0 1 * *")).toBeNull(); // monthly
    expect(intervalMinutesFromCron("0 2 * * 1-5")).toBeNull(); // weekdays
    expect(intervalMinutesFromCron("5,7,11 * * * *")).toBeNull(); // uneven minutes
    expect(intervalMinutesFromCron("0 */7 * * *")).toBeNull(); // 7 does not divide 24
    expect(intervalMinutesFromCron("0 2 * *")).toBeNull(); // not five fields
  });
});

describe("a fallback cadence matches the workflow's own cron", () => {
  const checked = FALLBACK_WORKFLOWS.map((rule) => {
    const cron = cronOf(rule.workflow);
    return { workflow: rule.workflow, declared: rule.cadenceMinutes, cron, implied: cron ? intervalMinutesFromCron(cron) : null };
  });
  const parsed = checked.filter((c) => c.implied !== null);
  const skipped = checked.filter((c) => c.implied === null).map((c) => `${c.workflow} (${c.cron ?? "no single cron"})`);

  it("parses enough of the registry that the check is not passing on nothing", () => {
    expect(parsed.length).toBeGreaterThanOrEqual(9);
  });

  it("has no entry whose declared cadence disagrees with its cron", () => {
    const wrong = parsed
      .filter((c) => c.declared !== c.implied)
      .map((c) => `${c.workflow}: cadenceMinutes ${c.declared}, cron "${c.cron}" implies ${c.implied}`);
    expect(wrong).toEqual([]);
  });

  it("names what it skipped, so a silent skip cannot hide a drift", () => {
    // Not an assertion about which workflows those are - that is the point of skipping. This prints them so a
    // reader of a green run can see the guard's own coverage, and the count keeps it honest over time.
    console.log(`[cadence guard] ${parsed.length} of ${checked.length} rules checked against their cron; skipped: ${skipped.join(", ") || "none"}`);
    expect(skipped.length + parsed.length).toBe(checked.length);
  });
});
