import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as real from "../scoringInputs";

/**
 * Row 476. The ingest and the backfill share one floor. Both numbers were 60, so a test at 60 cannot tell one constant
 * from two copies. These cells raise the exported constant and check that both sides move with it.
 */
const MODULE = path.resolve(__dirname, "../scoringInputs.ts");
const OLD = real.SCORING_INPUTS_MIN_BODY;
const RAISED = OLD + 20;
const body = (n: number) => "Needs 5+ years of Python and SQL on our data team, and more. ".repeat(4).slice(0, n - 1) + ".";
const dirs: string[] = [];

/** The real module with only the exported number changed. */
async function withRaisedFloor(): Promise<typeof real> {
  const source = fs.readFileSync(MODULE, "utf8");
  const raised = source.replace(/(export const SCORING_INPUTS_MIN_BODY = )\d+/, `$1${RAISED}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cm-floor-"));
  dirs.push(dir);
  const file = path.join(dir, "scoringInputs.ts");
  fs.writeFileSync(file, raised);
  const changed = (await import(/* @vite-ignore */ file)) as typeof real;
  expect(changed.SCORING_INPUTS_MIN_BODY).toBe(RAISED);
  return changed;
}

/** Runs the real backfill against a stand-in for the database: no request leaves the process. */
async function runBackfill(floor: typeof real, bodies: Record<string, string | null>) {
  const written: Record<string, any> = {};
  const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { "Content-Type": "application/json" } });
  vi.stubGlobal("fetch", async (input: any, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input));
    if (url.pathname.endsWith("/job_descriptions")) return json(Object.entries(bodies).map(([job_id, description_text]) => ({ job_id, description_text })));
    if (init?.method === "PATCH") {
      written[url.searchParams.get("id")!.replace("eq.", "")] = JSON.parse(String(init.body)).scoring_inputs;
      return new Response(null, { status: 204 });
    }
    // The second page starts after the last id: there is none.
    return json(url.searchParams.has("id") ? [] : Object.keys(bodies).map((id) => ({ id, title: "Associate", skills: null, category: null })));
  });
  for (const name of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"]) vi.stubEnv(name, "http://db.example");
  for (const name of ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY"]) vi.stubEnv(name, "synthetic-not-a-key");
  vi.spyOn(process.stdout, "write").mockReturnValue(true);
  vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`the backfill exited ${code}`); });
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.resetModules();
  vi.doMock("@/lib/jobs/scoringInputs", () => floor);
  await import("../../../../scripts/backfill-scoring-inputs");
  await vi.waitFor(() => expect(log).toHaveBeenCalled());
  const report = String(log.mock.calls[0][0]);
  const count = (label: string) => Number(report.split("\n").find((line) => line.includes(label))?.split(":").pop());
  return { written: Object.keys(written).sort(), values: written, report, short: count("short description"), full: count("substantive text"), saidNothing: count("states no requirement"), leftNull: count("body missing or under") };
}

afterEach(() => {
  vi.doUnmock("@/lib/jobs/scoringInputs");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("the ingest and the backfill share one floor", () => {
  it("the ingest's two gates move with the exported floor", async () => {
    const { needsScoringInputsDerivation, scoringInputsForIngestRow } = await withRaisedFloor();
    expect([RAISED - 1, RAISED].map((n) => needsScoringInputsDerivation(null, n))).toEqual([false, true]);
    expect(scoringInputsForIngestRow({ title: "Associate", description: body(RAISED - 1) }, "")).toEqual({});
    expect(scoringInputsForIngestRow({ title: "Associate", description: body(RAISED) }, "").scoring_inputs?.from).toBe(RAISED);
  });

  it("the backfill moves with the exported floor, in what it writes and in what it counts", async () => {
    const run = await runBackfill(await withRaisedFloor(), { between: body(RAISED - 1), at: body(RAISED) });
    expect(run.written).toEqual(["at"]);
    expect(run).toMatchObject({ short: 1, full: 1, saidNothing: 0, leftNull: 1 });
    expect(run.report).toContain(`under ${RAISED} chars`);
  });

  it("at today's floor the backfill writes 60 characters, not 59, and never a value that says nothing", async () => {
    const run = await runBackfill(real, { none: null, under: body(59), at: body(60), silent: "We value care, trust and calm work with people. ".repeat(3) });
    expect(run.written).toEqual(["at"]);
    expect(run.values.at).toEqual(real.deriveScoringInputs({ title: "Associate", description: body(60), skills: [], category: "" }));
    expect(run).toMatchObject({ short: 1, full: 2, saidNothing: 1, leftNull: 2 });
    expect(run.report).toContain("under 60 chars");
  });
});
