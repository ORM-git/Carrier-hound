/** Fixture tests for scripts/analysis/supplemental-fields-evaluator.ts (row 84). Repo adapter fixtures + synthetic corpus. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adapterFixtureJobs, coverage, evaluateJob, FIXTURE_MAPPING, NOT_STATED, type EvalJob } from "../../../scripts/analysis/supplemental-fields-evaluator";
import { FIELDS } from "@/lib/jobs/supplementalJobFields";

const ROOT = path.join(__dirname, "../../..");
const synth = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/analysis/fixtures/supplemental-fields-corpus.json"), "utf8"));
const job = (id: string): EvalJob & { fixture_expect: Record<string, boolean> } => synth.jobs.find((j: EvalJob) => j.id === id);
const run = (id: string) => evaluateJob(job(id), synth.mapping);

describe("row 84 supplemental fields evaluator", () => {
  it("each synthetic job extracts exactly the fields it states", () => {
    for (const j of synth.jobs) {
      const out = evaluateJob(j, synth.mapping);
      for (const f of FIELDS) expect(out.fields[f].value !== null, `${j.id} ${f}`).toBe(j.fixture_expect[f]);
    }
  });

  it("explicit section case: value + evidence quote from the heading and bullets", () => {
    expect(run("explicit-sections").fields.benefits).toEqual({ value: ["Health insurance", "Paid parental leave"], evidence: "(benefits heading): Health insurance | Paid parental leave" });
    expect(run("explicit-sections").fields.why_join).toEqual({ value: ["Small senior team", "Remote-first"], evidence: "Why join us?: Small senior team | Remote-first" });
  });

  it("structured field case: only through the explicit mapping", () => {
    expect(run("structured-fields").fields.recruiter).toEqual({ value: "Priya N.", evidence: "Hiring Manager Contact: Priya N." });
    expect(run("structured-fields").fields.easy_apply).toEqual({ value: true, evidence: "Quick Apply: true" });
    expect(evaluateJob(job("structured-fields"), {}).fields.recruiter.value).toBeNull(); // no mapping -> not stated
  });

  it("absent case: every field is null with reason 'not stated in source'", () => {
    for (const f of FIELDS) expect(run("absent").fields[f]).toMatchObject({ value: null, reason: NOT_STATED });
  });

  it("synthetic coverage counts are stable", () => {
    expect(coverage(synth.jobs.map((j: EvalJob) => evaluateJob(j, synth.mapping)))).toEqual({ benefits: 1, why_join: 1, recruiter: 1, easy_apply: 1 });
  });
});

describe("mutation guards: no fabricated defaults", () => {
  it("absent easy_apply is null, never false or true", () => {
    for (const id of ["absent", "explicit-sections", "inline-prose-only"]) expect(run(id).fields.easy_apply.value).toBeNull();
  });

  it("prose mentions ('Benefits: ...', 'our recruiter Sam', an apply URL host) never become values", () => {
    for (const f of FIELDS) expect(run("inline-prose-only").fields[f].value, f).toBeNull();
    expect(run("absent").fields.recruiter.value).toBeNull();
  });

  it("differing source values are not resolved by picking one", () => {
    expect(run("conflicting-easy-apply").fields.easy_apply).toMatchObject({ value: null, reason: "conflicting source values", detail: "Quick Apply: true || Easy Apply: false" });
  });

  it("empty or null structured values are not stated", () => {
    expect(run("empty-structured").fields.recruiter).toMatchObject({ value: null, reason: NOT_STATED });
    expect(run("empty-structured").fields.easy_apply).toMatchObject({ value: null, reason: NOT_STATED });
  });

  it("every extracted value carries a quote whose items occur in the source", () => {
    for (const j of synth.jobs) for (const f of FIELDS) {
      const c = evaluateJob(j, synth.mapping).fields[f];
      if (c.value === null) continue;
      expect("evidence" in c && c.evidence.length > 0).toBe(true);
      for (const item of ([] as unknown[]).concat(c.value)) expect(JSON.stringify(j)).toContain(String(item));
    }
  });

  it("invalid input throws instead of returning defaults", () => {
    expect(() => evaluateJob({ id: "", source: "lever" }, {})).toThrow(/invalid input/);
  });
});

describe("raw adapter fixtures in scripts/fixtures", () => {
  const jobs = adapterFixtureJobs(ROOT);
  const out = jobs.map((j) => evaluateJob(j, FIXTURE_MAPPING));
  it("28 jobs; none states a benefits/why-join section or a recruiter/easy-apply field", () => {
    expect(jobs.length).toBe(28);
    expect(coverage(out)).toEqual({ benefits: 0, why_join: 0, recruiter: 0, easy_apply: 0 });
  });
  it("the canary's inline 'Benefits: ...' sentence is a near miss, kept null (no heading with bullets)", () => {
    const c = out.find((o) => o.id === "python-greenhouse-canary.json#8172510")!;
    expect(String(jobs.find((j) => j.id === c.id)!.description)).toMatch(/Benefits: health coverage/);
    expect(c.fields.benefits).toMatchObject({ value: null, reason: NOT_STATED });
  });
});
