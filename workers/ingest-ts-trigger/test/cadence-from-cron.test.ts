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
 * Deliberately narrow: only the shapes below are claimed. A cron this guard cannot read fails the guard, and is never
 * guessed at (row 328: it used to be skipped, so a minute list of `7,38` beside a cadence of 30 stayed green). A parser that
 * tries to cover every shape this repo might grow is a second source of wrong answers, which is the problem it is
 * meant to solve.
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

/** Every `cron:` a workflow declares. A commented-out one is not declared. */
function cronsOf(workflow: string): string[] {
  const text = fs.readFileSync(path.join(WORKFLOW_DIR, workflow), "utf8");
  return [...text.matchAll(/^\s*-\s*cron:\s*['"]?([^'"\n#]+?)['"]?\s*(?:#.*)?$/gm)].map((m) => m[1].trim());
}

/** The interval a schedule gives. Several daily slots give their average, which is what source-health declares. */
function intervalMinutesFromCrons(crons: string[]): number | null {
  if (crons.length === 1) return intervalMinutesFromCron(crons[0]);
  const daily = crons.length > 1 && crons.every((c) => intervalMinutesFromCron(c) === 1440);
  return daily ? 1440 / crons.length : null;
}

/** What is wrong with a pair, naming both values, or null when they agree. */
function cadenceDrift(rule: { workflow: string; cadenceMinutes: number }, crons: string[]): string | null {
  const implied = intervalMinutesFromCrons(crons);
  if (implied === rule.cadenceMinutes) return null;
  const schedule = crons.map((c) => `"${c}"`).join(" and ") || "no cron";
  return `${rule.workflow}: cadenceMinutes ${rule.cadenceMinutes}, but the file has ${schedule}, which gives ${implied ?? "no even interval"}`;
}

/** Entries that are not a pair: the workflow declares no cron, so the cadence is the only number. */
const NO_CRON = ["enrich-worker.yml"];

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
  const pairs = FALLBACK_WORKFLOWS.filter((rule) => !NO_CRON.includes(rule.workflow));

  it("every pair agrees", () => {
    expect(pairs.length).toBeGreaterThan(0);
    expect(pairs.map((rule) => cadenceDrift(rule, cronsOf(rule.workflow))).filter(Boolean)).toEqual([]);
  });

  it("an entry left out really has no cron, so a schedule added later is checked", () => {
    for (const workflow of NO_CRON) expect(cronsOf(workflow), workflow).toEqual([]);
  });

  it("a constant one minute away from the file fails, and the message names both values", () => {
    for (const rule of pairs) {
      const crons = cronsOf(rule.workflow);
      const drift = cadenceDrift({ ...rule, cadenceMinutes: rule.cadenceMinutes + 1 }, crons);
      expect(drift).toContain(`cadenceMinutes ${rule.cadenceMinutes + 1}`);
      for (const cron of crons) expect(drift).toContain(`"${cron}"`);
    }
  });

  it("a cron one minute away from an even interval fails, and is not skipped", () => {
    expect(cadenceDrift({ workflow: "a.yml", cadenceMinutes: 30 }, ["*/31 * * * *"])).toContain('"*/31 * * * *"');
    expect(cadenceDrift({ workflow: "a.yml", cadenceMinutes: 30 }, ["7,38 * * * *"])).toContain('"7,38 * * * *"');
  });
});
