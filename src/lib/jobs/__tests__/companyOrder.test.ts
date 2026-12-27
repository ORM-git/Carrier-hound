import { describe, it, expect } from "vitest";
import { rankByCompany } from "@/lib/jobs/companyOrder";

// The cap used to be a page filter: keep three rows per company, append the rest to the end of the page. That moved a
// company's fourth row below rows that are older than it, and once the page became a keyset slice the moved row could
// fall past the cursor and never be served. The fix is to put the company rank into the order itself: a company's
// fourth job sorts below every other company's first job, so it is on a later page by construction and nothing is
// deferred, dropped or reordered inside a rank.

const job = (id: string, company_id: string | null, hoursAgo: number) => ({
  id,
  company_id,
  posted_at: new Date(Date.UTC(2026, 11, 13, 6, 0) - hoursAgo * 3600e3).toISOString(),
});

describe("rankByCompany", () => {
  it("puts a company's fourth job below every other company's first job", () => {
    // Date order: A's four newest rows come first, which is exactly the page a reader complains about.
    const rows = [
      job("a1", "A", 1), job("a2", "A", 2), job("a3", "A", 3), job("a4", "A", 4),
      job("b1", "B", 5), job("b2", "B", 6), job("c1", "C", 7), job("c2", "C", 8),
    ];
    expect(rankByCompany(rows).map((r) => r.id)).toEqual(["a1", "b1", "c1", "a2", "b2", "c2", "a3", "a4"]);
  });

  it("gives a row with no company_id its own rank instead of burying it behind the third", () => {
    // 2,619 rows in a 90-day engineering pool have no company_id. One shared partition would rank them all after the
    // third and push the rest to ranks four and beyond, which is the same silent loss in a different disguise.
    const rows = [job("n1", null, 1), job("n2", null, 2), job("n3", null, 3), job("n4", null, 4)];
    expect(rankByCompany(rows).map((r) => r.id)).toEqual(["n1", "n2", "n3", "n4"]);
  });

  it("keeps the incoming order inside a rank, so the caller's sort is still the tiebreak", () => {
    // The route hands in date order, or verified-first then date. Rows of equal rank must come back in that order.
    const rows = [job("a1", "A", 1), job("b1", "B", 2), job("a2", "A", 3), job("b2", "B", 4)];
    expect(rankByCompany(rows).map((r) => r.id)).toEqual(["a1", "b1", "a2", "b2"]);
  });

  it("returns every row exactly once", () => {
    const rows = Array.from({ length: 40 }, (_, i) => job(`j${i}`, `co${i % 7}`, i));
    const out = rankByCompany(rows);
    expect(out).toHaveLength(rows.length);
    expect(new Set(out.map((r) => r.id)).size).toBe(rows.length);
  });

  it("fills a page with distinct companies when the pool holds enough of them", () => {
    // The live shape: one company holds 19 of the first 50 rows and 24 companies share the page.
    const rows = [
      ...Array.from({ length: 19 }, (_, i) => job(`big${i}`, "BIG", i)),
      ...Array.from({ length: 31 }, (_, i) => job(`o${i}`, `co${i}`, 20 + i)),
    ];
    const page = rankByCompany(rows).slice(0, 30);
    expect(new Set(page.map((r) => r.company_id)).size).toBe(30);
  });
});
