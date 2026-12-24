import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { SCHEDULED_CRON_WORKFLOWS } from "../../../scripts/lib/workflow-failure-alert";

// js-yaml ships no types in this repo, and a test that only needs `load` does not justify adding @types for it.
const yaml = createRequire(import.meta.url)("js-yaml") as { load: (text: string) => any };

/**
 * The cron failure alert matches `workflow_run` by workflow NAME, against a hand-written list. A rename or a new
 * scheduled workflow therefore drops out of the alerts silently: on 12 Dec the python ingest had been renamed to
 * "(every 6 hours)" while the list still said "(every 4 hours)", so every red python run that morning was silent,
 * and Radar Aggregate Refresh had never been on the list at all while it failed on every run.
 *
 * Nothing else checks that the list matches reality, so this does.
 */
const WORKFLOW_DIR = path.resolve(__dirname, "../../../.github/workflows");

function loadWorkflow(file: string): any {
  return yaml.load(readFileSync(path.join(WORKFLOW_DIR, file), "utf8"));
}

/** A workflow's trigger block. A bare `on:` key parses as boolean true under YAML 1.1, which enumeration shows as "true". */
function triggersOf(doc: any): any {
  if (!doc || typeof doc !== "object") return undefined;
  if (doc.on) return doc.on;
  return Object.entries(doc).find(([key]) => key === "true")?.[1];
}

function scheduledWorkflowNames(): string[] {
  const names: string[] = [];
  for (const file of readdirSync(WORKFLOW_DIR).filter(
    (f) => f.endsWith(".yml") || f.endsWith(".yaml")
  )) {
    const doc: any = loadWorkflow(file);
    const on = triggersOf(doc);
    const triggers = Array.isArray(on) ? on : Object.keys(on ?? {});
    if (triggers.includes("schedule")) names.push(String(doc?.name ?? file));
  }
  return names;
}

function watchedWorkflowNames(): string[] {
  const doc: any = loadWorkflow("workflow-failure-alert.yml");
  const on = triggersOf(doc);
  const watched = on?.workflow_run?.workflows;
  return Array.isArray(watched) ? watched.map(String) : [];
}

/** Every workflow name that exists as a file, scheduled or not. */
function workflowFileNames(): string[] {
  return readdirSync(WORKFLOW_DIR)
    .filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
    .map((file) => String(loadWorkflow(file)?.name ?? file));
}

describe("cron failure alerts cover the workflows that exist", () => {
  it("watches every workflow that has a schedule", () => {
    const watched = new Set(watchedWorkflowNames());
    const missing = scheduledWorkflowNames().filter((name) => !watched.has(name));
    expect(missing).toEqual([]);
  });

  it("finds the scheduled workflows at all, so the check cannot pass on an empty set", () => {
    expect(scheduledWorkflowNames().length).toBeGreaterThan(5);
    expect(watchedWorkflowNames().length).toBeGreaterThan(5);
  });

  /**
   * The trigger list above only decides whether the alerter runs. The runtime filter is SCHEDULED_CRON_WORKFLOWS in
   * scripts/lib/workflow-failure-alert.ts, and on 23 Dec it still held three names no workflow carries any more
   * (the python ingest had been renamed to "(every 6 hours)") while ten scheduled workflows were missing from it
   * entirely - enrich-worker among them, which failed all six of its scheduled runs that day with nothing raised.
   * A name that does not exist is a workflow that is silently unwatched, so both directions are checked here.
   */
  it("holds no name in the runtime allowlist that no workflow file carries", () => {
    const existing = new Set(workflowFileNames());
    const stale = SCHEDULED_CRON_WORKFLOWS.filter((name) => !existing.has(name));
    expect(stale).toEqual([]);
  });

  it("covers every scheduled workflow in the runtime allowlist", () => {
    const allowlisted = new Set(SCHEDULED_CRON_WORKFLOWS);
    const unwatched = scheduledWorkflowNames().filter((name) => !allowlisted.has(name));
    expect(unwatched).toEqual([]);
  });
});
