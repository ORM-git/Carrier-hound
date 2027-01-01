/**
 * The rule the ingest stamp applies, offline. Production runs it as a BEFORE INSERT trigger
 * (supabase/migrations/20261224a_job_function_stamp_trigger.sql); these cases pin the behaviour the
 * trigger must match, so the two cannot drift without a red test.
 */
import { describe, expect, it } from "vitest";
import {
  JOB_FUNCTION_RULE_SOURCE,
  jobFunctionColumnsFor,
  jobFunctionStampEnabled,
  loadJobFunctionRows,
  titleKeyForJobFunction,
} from "../jobFunctionStamp";

const MAP = new Map([
  ["software engineer", { category: "Software/Internet/AI", section: "Backend Engineering" }],
  ["registered nurse", { category: "Healthcare", section: "Clinical & Regulatory" }],
  ["director of sales", { category: "Sales", section: "Sales Management" }],
]);

describe("titleKeyForJobFunction", () => {
  it("lowercases and trims, and changes nothing else", () => {
    expect(titleKeyForJobFunction("  Senior  Software Engineer ")).toBe("senior  software engineer");
    expect(titleKeyForJobFunction(null)).toBe("");
  });
});

describe("jobFunctionColumnsFor", () => {
  it("writes category, section and the rule source on a map hit", () => {
    expect(jobFunctionColumnsFor("Software Engineer", MAP)).toEqual({
      job_function_category: "Software/Internet/AI",
      job_function_section: "Backend Engineering",
      job_function_source: JOB_FUNCTION_RULE_SOURCE,
    });
  });

  it("writes nothing for a title the map does not carry", () => {
    expect(jobFunctionColumnsFor("Chief Vibes Officer", MAP)).toEqual({});
  });

  it("writes nothing when the row's category disagrees with the map", () => {
    expect(jobFunctionColumnsFor("Software Engineer", MAP, { category: "Sales" })).toEqual({});
  });

  // The negative control for 20270101a. Until 1 Jan 2027 the shipped guard returned early on ANY row that
  // carried a category, so this row - map has the section, category agrees - was written sectionless.
  it("fills the section for a row that arrives with a category the map agrees with", () => {
    expect(jobFunctionColumnsFor("Software Engineer", MAP, { category: "Software/Internet/AI" })).toEqual({
      job_function_section: "Backend Engineering",
    });
  });

  it("writes nothing when the row already has a section", () => {
    expect(
      jobFunctionColumnsFor("Software Engineer", MAP, { category: "Software/Internet/AI", section: "Platform" }),
    ).toEqual({});
  });

  it("writes nothing for a map row that carries no section, and still writes the category when there is none", () => {
    const map = new Map([["mystery role", { category: "Sales", section: null }]]);
    expect(jobFunctionColumnsFor("Mystery Role", map, { category: "Sales" })).toEqual({});
    expect(jobFunctionColumnsFor("Mystery Role", map)).toEqual({
      job_function_category: "Sales",
      job_function_section: null,
      job_function_source: JOB_FUNCTION_RULE_SOURCE,
    });
  });

  it("writes nothing when there is no map loaded", () => {
    expect(jobFunctionColumnsFor("Software Engineer", null)).toEqual({});
  });
});

describe("jobFunctionStampEnabled", () => {
  it("is off unless the flag is exactly true", () => {
    expect(jobFunctionStampEnabled("false", "ats", "ats")).toBe(false);
    expect(jobFunctionStampEnabled(undefined, "ats", "ats")).toBe(false);
    expect(jobFunctionStampEnabled("true", "ats", "")).toBe(false);
  });

  it("allows only the listed sources, which are source names and not source types", () => {
    // The control row holds jobs.source values. 24 Dec: the SQL guard compared NEW.source_type ('ats') against
    // ['greenhouse'] and returned every row untouched, so this case pins the taxonomy as well as the membership.
    expect(jobFunctionStampEnabled("true", "greenhouse", "greenhouse,lever")).toBe(true);
    expect(jobFunctionStampEnabled("true", "lever", "greenhouse,lever")).toBe(true);
    expect(jobFunctionStampEnabled("true", "oracle", "greenhouse,lever")).toBe(false);
    // A source TYPE is not a source: 'ats' must never match a list of source names, and a list of types must never
    // match a source name. Either pairing is the bug, so both are asserted.
    expect(jobFunctionStampEnabled("true", "ats", "greenhouse,lever")).toBe(false);
    expect(jobFunctionStampEnabled("true", "greenhouse", "ats")).toBe(false);
  });
});

describe("loadJobFunctionRows", () => {
  it("asks for the unique keys of a batch and returns what it found", async () => {
    const calls: string[][] = [];
    const client = {
      from: () => ({
        select: () => ({
          in: async (_col: string, keys: string[]) => {
            calls.push(keys);
            return {
              data: keys.includes("software engineer")
                ? [{ title_key: "software engineer", category: "Software/Internet/AI", section: "Backend Engineering" }]
                : [],
              error: null,
            };
          },
        }),
      }),
    };
    const map = await loadJobFunctionRows(client as any, ["Software Engineer", " software engineer ", null, ""]);
    expect(calls).toEqual([["software engineer"]]);
    expect(map.get("software engineer")).toEqual({ category: "Software/Internet/AI", section: "Backend Engineering" });
  });
});
