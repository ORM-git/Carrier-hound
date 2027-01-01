import { describe, expect, it } from "vitest";
import {
  applyJobFunctionColumns,
  jobFunctionArgsForReader,
  jobFunctionFilterArgs,
  jobFunctionFilterServable,
  jobFunctionPillFilterEnabled,
  parseJobFunctionNames,
  pillBackupArgs,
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

// A filter value is a name in the definition, and the URL that carries it is typed by a person or copied from a chat.
// The columns hold the definition's spelling and the comparison is exact, so the case of the parameter decided whether
// the page answered: measured live on careermonke.com 25 Dec 2026, `jobFunctionCategory=Healthcare` returned jobs while
// `healthcare` and `HEALTHCARE` each answered 200 with an empty list and no explanation.
describe("jobFunctionFilterArgs resolves a name to the definition's spelling", () => {
  it("answers the same category in any case", () => {
    for (const value of ["Healthcare", "healthcare", "HEALTHCARE", "  HeAlThCaRe  "]) {
      expect(jobFunctionFilterArgs({ category: value })).toEqual({
        p_category: ["Healthcare"],
        p_section: null,
        p_pill: null,
      });
    }
  });
  it("resolves sections and pills the same way", () => {
    expect(jobFunctionFilterArgs({ section: "clinical & regulatory" })).toEqual({
      p_category: null,
      p_section: ["Clinical & Regulatory"],
      p_pill: null,
    });
    expect(jobFunctionFilterArgs({ pill: "backend engineer" })).toEqual({
      p_category: null,
      p_section: null,
      p_pill: ["Backend Engineer"],
    });
  });
  it("keeps a pill name with a comma whole even when it arrives in another case", () => {
    expect(jobFunctionFilterArgs({ pill: "machine learning, deep learning" })).toEqual({
      p_category: null,
      p_section: null,
      p_pill: ["Machine Learning, Deep Learning"],
    });
  });
  it("resolves each level against its own list, never across levels", () => {
    // "Healthcare" is a category and also the first word of sections and pills; a section value must stay a section.
    const args = jobFunctionFilterArgs({ category: "healthcare", section: "healthcare it" });
    expect(args).toEqual({ p_category: ["Healthcare"], p_section: ["Healthcare IT"], p_pill: null });
  });
  it("collapses two spellings of one name into one value", () => {
    expect(jobFunctionFilterArgs({ category: "Product,product,PRODUCT" })).toEqual({
      p_category: ["Product"],
      p_section: null,
      p_pill: null,
    });
  });
  it("leaves a name the definition does not know alone rather than guessing at one", () => {
    expect(jobFunctionFilterArgs({ category: "Astrology" })).toEqual({
      p_category: ["Astrology"],
      p_section: null,
      p_pill: null,
    });
  });
});

describe("pillBackupArgs", () => {
  const backup = (pill: string, more: { category?: string; section?: string } = {}) => pillBackupArgs(jobFunctionFilterArgs({ pill, ...more }));
  it("gives the sections that hold the pills, each once", () => {
    expect(backup("Data Analyst|Data Engineer|Sales Manager")).toEqual({
      p_category: ["Software/Internet/AI", "Sales"], p_section: ["Data & Analytics", "Sales Management"], p_pill: null,
    });
  });
  it("a pill that stands under two categories gives both", () => {
    expect(backup("Network Engineer")?.p_category?.length).toBe(2);
  });
  it("a section picked beside the pill still holds", () => {
    expect(backup("Data Analyst", { section: "Testing" })?.p_section).toEqual(["Testing"]);
  });
  it("gives nothing for a pick with no pill, and for a pill that the taxonomy does not have", () => {
    expect(backup("", { section: "Testing" })).toBeNull();
    expect(backup("Data Analyst|Dragon Tamer")).toBeNull();
    expect(pillBackupArgs(null)).toBeNull();
  });
});

describe("applyJobFunctionColumns", () => {
  const clauses = (pick: Parameters<typeof applyJobFunctionColumns>[1]) => {
    const calls: unknown[][] = [];
    const query: any = { eq: (...args: unknown[]) => (calls.push(["eq", ...args]), query), in: (...args: unknown[]) => (calls.push(["in", ...args]), query) };
    expect(applyJobFunctionColumns(query, pick)).toBe(query);
    return calls;
  };
  it("asks for one name with an equality, so the section index can give its date order (row 352)", () => {
    expect(clauses({ p_section: ["Clinical & Regulatory"], p_category: ["Healthcare"] })).toEqual([
      ["eq", "job_function_section", "Clinical & Regulatory"], ["eq", "job_function_category", "Healthcare"],
    ]);
  });
  it("keeps a list for several names", () => {
    expect(clauses({ p_section: ["Banking", "Insurance"], p_category: null })).toEqual([["in", "job_function_section", ["Banking", "Insurance"]]]);
  });
  it("adds nothing when nothing is picked", () => {
    expect(clauses(null)).toEqual([]);
    expect(clauses({ p_section: [], p_category: null })).toEqual([]);
  });
});
