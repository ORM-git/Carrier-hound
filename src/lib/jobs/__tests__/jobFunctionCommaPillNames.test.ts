import { describe, expect, it } from "vitest";
import taxonomyFile from "../../../../data/jobright-job-function-taxonomy.json";
import { jobFunctionFilterArgs, parseJobFunctionNames } from "@/lib/jobs/jobFunctionFilterV3";
import { knownPillNames } from "@/lib/jobs/jobFunctionTaxonomy";

/**
 * Twelve pill names contain a comma, and a comma is also this filter's list separator.
 *
 * Measured live on production, 24 Dec 2026, sending each comma pill the way a bare link carries it (no pipe):
 * `Machine Learning, Deep Learning` answered 0 rows while the count for the same name answered 378, and the three
 * Product Manager pills answered the SAME page as `Product Manager` - "Product Manager, Core", "Lead Product
 * Manager", "Group Product Manager" - so three different pills all served a fourth pill's rows.
 *
 * The rule these cells pin: the whole string wins when it is a known pill name; otherwise it is a list and splits.
 * That keeps a name whole and still lets a genuine multi-value link work. The picker already appends a trailing pipe
 * for a single comma pill, so the shipping client was never wrong; a bare link was, and so was every caller that did
 * not know the pipe rule - which is why the fix belongs in the parser, not in one caller.
 */
const TAXONOMY = (taxonomyFile as any).taxonomy as Record<string, Record<string, string[]>>;
const ALL_PILLS = Object.values(TAXONOMY).flatMap((sections) => Object.values(sections).flat());
const COMMA_PILLS = ALL_PILLS.filter((p) => p.includes(","));

describe("a pill name containing a comma", () => {
  it("is a real case: the taxonomy has twelve of them", () => {
    expect(COMMA_PILLS.length).toBe(12);
  });

  for (const pill of COMMA_PILLS) {
    it(`"${pill}" stays whole instead of splitting into other pills`, () => {
      const parsed = parseJobFunctionNames(pill);
      expect(parsed).toEqual([pill]);
      const firstFragment = pill.split(",")[0].trim();
      if (knownPillNames().has(firstFragment)) {
        expect(parsed).not.toEqual([firstFragment]);
      }
      // Both routes build their args here, so the count and the feed ask for the same set by construction.
      const args = jobFunctionFilterArgs({ pill });
      expect(args).not.toBeNull();
      expect(args!.p_pill).toEqual([pill]);
    });
  }

  it("a genuine comma-separated list still splits", () => {
    expect(parseJobFunctionNames("Sales Manager,Data Scientist")).toEqual(["Sales Manager", "Data Scientist"]);
  });

  it("a pipe-separated multi-select still splits, comma pills and all", () => {
    expect(parseJobFunctionNames("Sales Manager|Product Manager, B2B/SaaS")).toEqual(["Sales Manager", "Product Manager, B2B/SaaS"]);
  });

  it("the picker's own encoding (a single comma pill with a trailing pipe) is unchanged", () => {
    expect(parseJobFunctionNames("Machine Learning, Deep Learning|")).toEqual(["Machine Learning, Deep Learning"]);
  });
});
