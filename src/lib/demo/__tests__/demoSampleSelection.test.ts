/**
 * The demo sample's selection rule, without a corpus.
 *
 * Owner, 19 Dec: the demo is three open cards and a masked list that keeps going. The generator's first version fetched
 * 60 rows per category and kept one per company, which left four categories unable to fill a page (retail and
 * hospitality 15 distinct companies, education 18, healthcare 22) while the data existed. These pin the rule that
 * fills the page: one per company first, a marked second pass only when the window is short, never a duplicate.
 */
import { describe, expect, it } from "vitest";
// Plain ESM, shared with scripts/generate-demo-sample.mjs so the generator and these tests cannot drift. It resolves
// and type-checks as it is; the suppression that used to sit here suppressed nothing, which tsc reports as an unused
// directive and CI fails on. The comment is the bug, not the import.
import { selectCategoryRows } from "../../../../scripts/lib/demo-sample-selection.mjs";

const row = (id: string, company: string) => ({ id, company, title: `Job ${id}` });

describe("selecting a category's rows for the demo sample", () => {
  it("prefers distinct companies and takes no second-pass rows when they fill the page", () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(`a${i}`, `Company ${i}`));
    const { kept, companies, secondPass } = selectCategoryRows(rows, 30);
    expect(kept).toHaveLength(30);
    // `companies` is the window's supply - how many distinct employers those rows held - not how many were kept.
    expect(companies).toBe(40);
    expect(secondPass).toBe(0);
    expect(kept.some((r: any) => r.repeat_company)).toBe(false);
  });

  it("fills the page from a concentrated window, and marks the rows that repeat a company", () => {
    // Fifteen employers, several jobs each: the shape that starved retail and hospitality.
    const rows = Array.from({ length: 60 }, (_, i) => row(`b${i}`, `Company ${i % 15}`));
    const { kept, companies, secondPass } = selectCategoryRows(rows, 30);
    expect(kept).toHaveLength(30);
    expect(companies).toBe(15);
    expect(secondPass).toBe(15);
    const marked = kept.filter((r: any) => r.repeat_company);
    expect(marked).toHaveLength(15);
    // Every marked row names a company the first pass already used, so the marking is a fact about the data.
    const firstPassCompanies = new Set(
      kept.filter((r: any) => !r.repeat_company).map((r: any) => String(r.company).toLowerCase()),
    );
    for (const r of marked) expect(firstPassCompanies.has(String((r as any).company).toLowerCase())).toBe(true);
  });

  it("never repeats a row, and never invents one when the category is short", () => {
    const rows = Array.from({ length: 9 }, (_, i) => row(`c${i}`, `Company ${i}`));
    const { kept, companies, secondPass } = selectCategoryRows(rows, 30);
    expect(kept).toHaveLength(9); // the supply fact, reported rather than padded
    expect(companies).toBe(9);
    expect(secondPass).toBe(0);
    expect(new Set(kept.map((r: any) => r.id)).size).toBe(kept.length);
  });

  it("ignores rows with no company or no id", () => {
    const rows = [row("d1", "Acme"), { id: "d2", company: "  " }, { company: "Beta" }, row("d3", "Acme")];
    const { kept } = selectCategoryRows(rows as any, 30);
    expect(kept.map((r: any) => r.id)).toEqual(["d1", "d3"]);
  });
});
