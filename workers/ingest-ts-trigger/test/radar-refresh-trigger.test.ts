import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { FALLBACK_WORKFLOWS } from "../src/index";

const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => any };
const WORKFLOW_DIR = path.resolve(__dirname, "../../../.github/workflows");

const load = (file: string): any => yaml.load(readFileSync(path.join(WORKFLOW_DIR, file), "utf8"));

/** A workflow's trigger block. A bare `on:` key parses as boolean true under YAML 1.1, which enumeration shows as "true". */
function triggersOf(doc: any): any {
  if (doc?.on) return doc.on;
  return Object.entries(doc ?? {}).find(([key]) => key === "true")?.[1];
}

/** The interval a fixed-minute cron declares, or null for a form this checker cannot read (which must fail, not pass). */
function minutesBetween(cron: string): number | null {
  const m = /^(\d{1,2})(?:,(\d{1,2}))?\s+\*\s+\*\s+\*\s+\*$/.exec(cron.trim());
  if (!m) return null;
  const first = Number(m[1]);
  const second = m[2] === undefined ? first + 60 : Number(m[2]);
  return ((second - first) % 60 + 60) % 60 || 60;
}

/**
 * The Radar aggregate row is refreshed by this workflow, and for two days in Dec 2026 nobody could say why the
 * numbers on the site were not moving: the file declared a ten-minute schedule that had never fired once. This used
 * to explain that by saying GitHub's `schedule:` trigger had stopped delivering for every workflow in this repo on
 * 11 Dec 11:28:33Z, which is false - two of this workflow's runs on 1 Jan 2027 were schedule deliveries, 28.9 and 20.3
 * minutes after the :07 fire they answer - so the truth is narrower: a cron here is a declaration and the worker is
 * the delivery path.
 *
 * Two things have to stay true for the refresh to happen at all, and neither was checked anywhere:
 *   1. something that actually fires has to trigger it - the worker's clock, or an ingest completing;
 *   2. the cadence the file declares and the cadence the worker delivers have to be the same number.
 * This is the check for both. A rename of an ingest workflow breaks it here instead of silently breaking the refresh.
 */
describe("the radar refresh is driven by something that actually fires", () => {
  const refresh = triggersOf(load("radar-refresh-cron.yml"));

  it("refreshes when an ingest completes, naming the ingest workflows by their own name", () => {
    const watched: string[] = (refresh?.workflow_run?.workflows ?? []).map(String);
    const ingestNames = ["ingest.yml", "python-ingest.yml"].map((f) => String(load(f).name));

    // workflow_run matches the workflow NAME exactly: a rename has to fail here, not stop the refresh silently.
    for (const name of ingestNames) expect(watched).toContain(name);
    expect((refresh?.workflow_run?.types ?? []).map(String)).toContain("completed");
  });

  it("declares the cadence the fallback actually delivers", () => {
    const rule = FALLBACK_WORKFLOWS.find((r) => r.workflow === "radar-refresh-cron.yml");
    expect(rule).toBeTruthy();

    const crons: string[] = (refresh?.schedule ?? []).map((s: any) => String(s.cron));
    expect(crons.length).toBe(1);

    const declared = minutesBetween(crons[0]);
    // Null means the checker cannot read the form; that must fail rather than quietly pass.
    expect(declared).not.toBeNull();
    expect(declared).toBe(rule!.cadenceMinutes);
  });
});
