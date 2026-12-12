import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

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
  return yaml.load(readFileSync(path.join(WORKFLOW_DIR, file), "utf8")) as any;
}

function scheduledWorkflowNames(): string[] {
  const names: string[] = [];
  for (const file of readdirSync(WORKFLOW_DIR).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))) {
    const doc = loadWorkflow(file);
    const on = doc?.on ?? doc?.[true];
    const triggers = Array.isArray(on) ? on : Object.keys(on ?? {});
    if (triggers.includes("schedule")) names.push(String(doc?.name ?? file));
  }
  return names;
}

function watchedWorkflowNames(): string[] {
  const doc = loadWorkflow("workflow-failure-alert.yml");
  const on = doc?.on ?? doc?.[true];
  const watched = on?.workflow_run?.workflows;
  return Array.isArray(watched) ? watched.map(String) : [];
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
});
