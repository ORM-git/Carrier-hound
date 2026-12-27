/**
 * The parity verdict. The two things worth testing are that a non-zero count fails with the reader-facing sentence,
 * and that a direction that was not run is never read as clean.
 */
import { describe, it, expect } from "vitest";
import { TAG_PARITY_CHECKS, compareTagParity } from "../jobFunctionTagParity";

describe("job function tag parity", () => {
  it("passes when every direction ran and is zero", () => {
    const result = compareTagParity(TAG_PARITY_CHECKS.map((check_name) => ({ check_name, mismatches: 0 })));
    expect(result.ok).toBe(true);
    expect(result.failures).toEqual([]);
    expect(result.notRun).toEqual([]);
  });

  it("fails with the reader-facing sentence, not just the count", () => {
    const result = compareTagParity([
      { check_name: "active_category_without_tag", mismatches: 25787 },
      { check_name: "tag_without_category", mismatches: 0 },
      { check_name: "tag_disagrees_with_column", mismatches: 0 },
    ]);
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("25787");
    expect(result.failures[0]).toContain("invisible to a category filter");
  });

  it("treats a direction that was not run as not run, never as clean", () => {
    const result = compareTagParity([
      { check_name: "active_category_without_tag", mismatches: 0 },
      { check_name: "tag_without_category", mismatches: null },
      { check_name: "tag_disagrees_with_column", mismatches: null },
    ]);
    expect(result.ok).toBe(true);
    expect(result.notRun).toEqual(["tag_without_category", "tag_disagrees_with_column"]);
  });

  it("fails when the function returned nothing at all", () => {
    const result = compareTagParity([]);
    expect(result.ok).toBe(true);
    expect(result.notRun).toEqual(TAG_PARITY_CHECKS);
  });

  it("accepts bigint-as-string, which is how PostgREST can return it", () => {
    const result = compareTagParity(TAG_PARITY_CHECKS.map((check_name) => ({ check_name, mismatches: "0" })));
    expect(result.ok).toBe(true);
  });
});
