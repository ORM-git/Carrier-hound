import { describe, expect, it } from "vitest";
import { countCategories } from "../categoryTitleFallback";

/**
 * The property that decides whether a chip number means "filed here" or "this word finds it".
 *
 * A chip must count a row by its RESOLVED category, not its stored one: a row stored `engineering` whose title is a
 * healthcare occupation counts under healthcare. This passes on `countCategories` and would fail on a route that
 * counts the stored column alone, which is what `/api/jobs/categories` does today through the
 * `job_category_counts` RPC.
 *
 * It also pins the consequence, deliberately: a row whose title matches two chips counts under both, so the chip
 * numbers do not sum to the corpus. That is the product question on the table, and it is recorded here rather than
 * left to be discovered from a set of numbers that does not add up.
 */
describe("countCategories counts by resolved category, not stored", () => {
  const rows = [
    { category: "engineering", title: "Registered Nurse" },
    { category: "engineering", title: "Senior Software Engineer" },
    { category: "healthcare", title: "Nurse Practitioner" },
  ];

  it("counts a stored-engineering healthcare row under healthcare as well as under engineering", () => {
    const counts = countCategories(rows, ["engineering", "healthcare"], true);
    expect(counts.healthcare).toBe(2);
    // It ADDS, it does not replace: the nurse stored as engineering still counts under engineering, because the
    // stored category matches. So a resolved count can only ever be larger than the stored one.
    expect(counts.engineering).toBe(2);
  });

  it("counts a row under every chip whose terms it matches, so the chips do not sum to the corpus", () => {
    const both = [{ category: "healthcare", title: "Health Data Analyst" }];
    const counts = countCategories(both, ["healthcare", "data"], true);
    expect(counts.healthcare).toBe(1);
    expect(counts.data).toBe(1);
  });

  it("with the fallback off it counts the stored value only, which is what the route does today", () => {
    const counts = countCategories(rows, ["engineering", "healthcare"], false);
    expect(counts.engineering).toBe(2);
    expect(counts.healthcare).toBe(1);
  });
});
