import { describe, expect, it } from "vitest";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import { filterValueLabel, filterValuesLabel, JOB_TYPE_FILTER_LABELS } from "@/lib/jobs/filterValueLabels";
import { formatJobType } from "@/lib/jobs/formatJobType";

/**
 * Owner, 13 Dec: a signed-in Pro reader must not reach an error page anywhere on the feed, and a bad role or
 * category value must not be able to throw. These lookups are the last step before a value becomes a React child,
 * and a React child that is an object throws ("Objects are not valid as a React child"), which lands the page on its
 * error boundary. Two shapes did exactly that:
 *
 *   - a prototype key. `labels["__proto__"]` is not undefined - it resolves through the prototype chain to
 *     Object.prototype - so `labels[raw] ?? raw` returned an object for a value a URL can carry.
 *   - a value that is not a string at all, straight off the wire.
 *
 * Every case below returns a string (or null), never an object.
 */
describe("label lookups cannot hand a React child an object", () => {
  it("jobFunctionLabel returns a string for a prototype key instead of Object.prototype", () => {
    for (const key of ["__proto__", "constructor", "prototype", "toString", "valueOf"]) {
      const label = jobFunctionLabel(key);
      expect(typeof label).toBe("string");
      // The unknown value itself is still the honest label - it is what the reader picked.
      expect(label).toBe(key);
    }
  });

  it("jobFunctionLabel keeps its two existing behaviours", () => {
    expect(jobFunctionLabel("engineering")).toBe("Engineering & Software");
    expect(jobFunctionLabel("a-category-nobody-labelled")).toBe("a-category-nobody-labelled");
    expect(jobFunctionLabel("")).toBe("");
  });

  it("jobFunctionLabel returns a string for a non-string value", () => {
    expect(typeof jobFunctionLabel(undefined as unknown as string)).toBe("string");
    expect(typeof jobFunctionLabel({ id: "engineering" } as unknown as string)).toBe("string");
    expect(typeof jobFunctionLabel(42 as unknown as string)).toBe("string");
    expect(jobFunctionLabel(undefined as unknown as string)).toBe("");
  });

  it("filterValueLabel returns a string for a prototype key instead of Object.prototype", () => {
    for (const key of ["__proto__", "constructor", "toString"]) {
      const label = filterValueLabel(JOB_TYPE_FILTER_LABELS, key);
      expect(typeof label).toBe("string");
      expect(label).toBe(key);
    }
  });

  it("filterValueLabel and filterValuesLabel keep their existing behaviours", () => {
    expect(filterValueLabel(JOB_TYPE_FILTER_LABELS, "full-time")).toBe("Full-time");
    expect(filterValueLabel(JOB_TYPE_FILTER_LABELS, "")).toBe("");
    expect(filterValuesLabel(JOB_TYPE_FILTER_LABELS, "full-time, contract")).toBe("Full-time, Contract");
    // A prototype key inside a comma-separated list is the same hazard, one level down.
    expect(filterValuesLabel(JOB_TYPE_FILTER_LABELS, "full-time,__proto__")).toBe("Full-time, __proto__");
  });

  it("filterValueLabel returns a string for a non-string value", () => {
    expect(typeof filterValueLabel(JOB_TYPE_FILTER_LABELS, { a: 1 } as unknown as string)).toBe("string");
  });

  it("formatJobType returns null instead of throwing on a value that is not a string", () => {
    // `type.trim()` on a number or an object threw during a card's render.
    expect(formatJobType(7 as unknown as string)).toBeNull();
    expect(formatJobType({ type: "full-time" } as unknown as string)).toBeNull();
    expect(formatJobType("full-time")).toBe("Full-time");
    expect(formatJobType(null)).toBeNull();
  });
});
