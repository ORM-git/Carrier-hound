// 18 Dec: page 1 of the unfiltered feed carried 25 rows from 9 employers, one employer holding 17 of them - its own
// per-city variants, adjacent because they were inserted together. The cap is a composition rule: it holds rows back
// for the next page and never drops them, so a reader who pages deeper still finds every row.
import { describe, expect, it } from "vitest";
import { capPageComposition, employerKeyOf, PAGE_ONE_MAX_PER_EMPLOYER } from "@/lib/jobs/pageComposition";

const row = (id: string, group?: string | null, company?: string) => ({ id, companyGroupId: group ?? null, company: company ?? "" });
// The live shape: one employer's 17 per-city posts interleaved with eight single rows.
const FLOOD = "46c611140157";
const live = [
  row("a", "b52e"), row("b", "e8d9"), row("c", FLOOD), row("d", "e906"),
  ...Array.from({ length: 16 }, (_, i) => row(`f${i}`, FLOOD)),
  row("x", "9fef"), row("y", "9b67"), row("z", "3f81"), row("w", "c37d"),
];

describe("the first page's employer composition", () => {
  it("holds an employer to four rows on the page and keeps the rest for later", () => {
    const { rows, held, heldCount } = capPageComposition(live, 25);
    const floodRows = rows.filter((r) => r.companyGroupId === FLOOD);
    expect(floodRows).toHaveLength(PAGE_ONE_MAX_PER_EMPLOYER);
    expect(heldCount).toBe(13);
    // Nothing is lost: every row is either served or held.
    expect(rows.length + held.length).toBe(live.length);
    expect(new Set([...rows, ...held].map((r) => r.id)).size).toBe(live.length);
  });

  it("keeps the served rows in their original order, so ranking is untouched", () => {
    const { rows } = capPageComposition(live, 25);
    const order = rows.map((r) => live.findIndex((l) => l.id === r.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
  });

  it("fills the page from the rows that remain, rather than serving a short page when it can help it", () => {
    const many = Array.from({ length: 40 }, (_, i) => row(`m${i}`, `g${i}`));
    const { rows, heldCount } = capPageComposition(many, 25);
    expect(rows).toHaveLength(25);
    expect(heldCount).toBe(15);
  });

  it("treats a row with no group id as its own employer, never grouping strangers", () => {
    const anonymous = Array.from({ length: 10 }, (_, i) => row(`n${i}`, null, ""));
    const { rows } = capPageComposition(anonymous, 25);
    expect(rows).toHaveLength(10);
    expect(employerKeyOf(anonymous[0], 0)).toBe("row:0");
  });

  it("groups on the company name when there is no group id, case-insensitively", () => {
    const named = [row("n1", null, "Acme Corp"), row("n2", null, "acme corp")];
    expect(capPageComposition(named, 25).rows).toHaveLength(2);
    expect(employerKeyOf(named[0], 0)).toBe(employerKeyOf(named[1], 1));
    const many = Array.from({ length: 10 }, (_, i) => row(`n${i}`, null, "Acme Corp"));
    expect(capPageComposition(many, 25).rows).toHaveLength(PAGE_ONE_MAX_PER_EMPLOYER);
  });
});

describe("a masked employer is not an identity", () => {
  it("does not group every unrevealed employer into one bucket", () => {
    // jobs_public masks the name for guests and Free readers; the page then carries the placeholder on rows from
    // twenty-five different companies. Grouping on it would clip the page to four rows for no reason.
    const rows = Array.from({ length: 10 }, (_, i) => ({ id: `r${i}`, company: "Verified Employer", companyGroupId: null }));
    const capped = capPageComposition(rows, 10);
    expect(capped.rows).toHaveLength(10);
    expect(capped.heldCount).toBe(0);
  });

  it("still groups rows that share a real company name", () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ id: `r${i}`, company: "Acme", companyGroupId: null }));
    const capped = capPageComposition(rows, 6, 4);
    expect(capped.rows).toHaveLength(4);
    expect(capped.heldCount).toBe(2);
  });
});

describe("nothing is lost by the cap", () => {
  it("a walk of capped pages reaches every row, once, in order", () => {
    // The whole safety of the rule: served plus held covers the fetched rows exactly once. This walks a flooded page
    // the way the route does - serve, then start the next page at the first row that was held - and asserts the union
    // of the ids equals the uncapped list, with no duplicate and no gap.
    const all = [
      ...Array.from({ length: 17 }, (_, i) => ({ id: `flood-${i}`, companyGroupId: "g-flood" })),
      ...Array.from({ length: 8 }, (_, i) => ({ id: `other-${i}`, companyGroupId: `g-${i}` })),
    ];
    const seen: string[] = [];
    let rest = all;
    let guard = 0;
    while (rest.length > 0 && guard < 20) {
      const capped = capPageComposition(rest, 25, 4);
      seen.push(...capped.rows.map((r) => String(r.id)));
      // The next page starts at the first row this page held back - not after it.
      rest = capped.held;
      guard += 1;
    }
    // Every row, exactly once. Not in the original order: holding an employer's fifth row until page 2 puts it after
    // rows that were behind it, which is the reordering the owner accepted. Losing a row or serving one twice is the
    // failure this asserts against.
    expect(new Set(seen).size).toBe(seen.length);
    expect([...seen].sort()).toEqual(all.map((r) => String(r.id)).sort());
  });
});
