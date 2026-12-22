import { describe, expect, it } from "vitest";
import {
  jobFunctionArgsForReader,
  jobFunctionFilterArgs,
  jobFunctionFilterServable,
  jobFunctionPillFilterEnabled,
  parseJobFunctionNames,
} from "@/lib/jobs/jobFunctionFilterV3";

describe("jobFunctionPillFilterEnabled", () => {
  it("only the literal true turns it on", () => {
    expect(jobFunctionPillFilterEnabled("true")).toBe(true);
    for (const v of ["1", "TRUE", "", null, undefined, "yes"]) expect(jobFunctionPillFilterEnabled(v)).toBe(false);
  });
});

describe("parseJobFunctionNames", () => {
  it("keeps names with spaces and slashes whole", () => {
    expect(parseJobFunctionNames("Backend Engineer")).toEqual(["Backend Engineer"]);
    expect(parseJobFunctionNames("C/C++ Engineer")).toEqual(["C/C++ Engineer"]);
    expect(parseJobFunctionNames(".Net Engineer")).toEqual([".Net Engineer"]);
  });
  it("splits on commas, dedupes, drops all and empties", () => {
    expect(parseJobFunctionNames("Backend Engineer, Data Engineer , all, ,Backend Engineer")).toEqual([
      "Backend Engineer",
      "Data Engineer",
    ]);
  });
  it("caps the list and drops over-long values", () => {
    const many = Array.from({ length: 20 }, (_, i) => `Pill ${i}`).join(",");
    expect(parseJobFunctionNames(many)).toHaveLength(12);
    expect(parseJobFunctionNames("x".repeat(200))).toEqual([]);
  });
  it("no value means no filter", () => {
    expect(parseJobFunctionNames(null)).toEqual([]);
    expect(parseJobFunctionNames("")).toEqual([]);
  });
});

describe("jobFunctionFilterArgs", () => {
  it("returns null when nothing was asked for", () => {
    expect(jobFunctionFilterArgs({})).toBeNull();
    expect(jobFunctionFilterArgs({ category: "", section: null, pill: " " })).toBeNull();
  });
  it("sends empty levels as null so the SQL predicate is skipped", () => {
    expect(jobFunctionFilterArgs({ pill: "Backend Engineer" })).toEqual({
      p_category: null,
      p_section: null,
      p_pill: ["Backend Engineer"],
    });
  });
  it("keeps a pill whose own name carries a comma as a candidate", () => {
    expect(jobFunctionFilterArgs({ pill: "Machine Learning, Deep Learning" })?.p_pill).toContain("Machine Learning, Deep Learning");
  });
  it("carries all three levels when all three are asked for", () => {
    expect(
      jobFunctionFilterArgs({ category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer" })
    ).toEqual({
      p_category: ["Software/Internet/AI"],
      p_section: ["Backend Engineering"],
      p_pill: ["Backend Engineer"],
    });
  });
});

describe("jobFunctionArgsForReader", () => {
  const args = jobFunctionFilterArgs({ pill: "Backend Engineer" });
  it("drops a shared-URL pill for a guest instead of passing it through", () => {
    expect(jobFunctionArgsForReader({ args, hasServiceKey: false })).toBeNull();
  });
  it("keeps it for a reader the service key serves", () => {
    expect(jobFunctionArgsForReader({ args, hasServiceKey: true })).toEqual(args);
  });
});

describe("jobFunctionFilterServable", () => {
  const args = jobFunctionFilterArgs({ pill: "Backend Engineer" });
  it("needs the flag", () => {
    expect(jobFunctionFilterServable({ flagOn: false, hasServiceKey: true, args, industryActive: false })).toEqual({
      servable: false,
      reason: "off",
    });
  });
  it("needs a service key, because the guest path cannot see the columns", () => {
    expect(jobFunctionFilterServable({ flagOn: true, hasServiceKey: false, args, industryActive: false })).toEqual({
      servable: false,
      reason: "no-service-key",
    });
  });
  it("refuses to silently drop the industry filter", () => {
    expect(jobFunctionFilterServable({ flagOn: true, hasServiceKey: true, args, industryActive: true })).toEqual({
      servable: false,
      reason: "industry-conflict",
    });
  });
  it("serves when the flag is on, a service key exists and no industry filter is set", () => {
    expect(jobFunctionFilterServable({ flagOn: true, hasServiceKey: true, args, industryActive: false })).toEqual({
      servable: true,
      reason: null,
    });
  });
});
