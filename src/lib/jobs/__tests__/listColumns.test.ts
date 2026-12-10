import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NON_PRO_LIST_COLUMNS, NON_PRO_LIST_SALARY_COLUMNS, nonProListColumns } from "@/lib/jobs/listColumns";

/**
 * The jobs list query is the hottest read in the product and the one that times out on sparse filter shapes, so the
 * non-Pro select list is pinned here: only what the mapper, the card and the client filters read.
 */
const cols = (s: string) => s.split(",").map((c) => c.trim());

/** Read by the non-Pro list mapper (route.ts) or by the card it feeds. */
const READ_BY_NON_PRO = [
  "id", // card key, save/apply handlers
  "title",
  "company", // multi-word queries re-rank on the company name in app code
  "location",
  "category",
  "remote",
  "remote_scope",
  "remote_eligibility",
  "country_code", // displayCountry, detectRoleCategory
  "country", // displayCountry fallback when country_code is null
  "job_type", // wireJobType
  "verified", // directSource
  "posted_at", // date, ordering, score recency
  "created_at", // fallback when posted_at is null
  "first_seen_at", // firstSeenAt
  "company_id", // opaque companyGroupId for non-Pro
  "role_category", // job level on the card
  "is_remote",
];

describe("non-Pro jobs list columns", () => {
  it("guest select carries only what the response reads", () => {
    const list = cols(nonProListColumns({ withSalary: false }));
    expect(list).not.toContain("*");
    // A guest response has salary "" and salary_display/salary_original null, so the amounts are never read.
    for (const c of NON_PRO_LIST_SALARY_COLUMNS) expect(list).not.toContain(c);
    // Stored keywords are derived from the locked description; non-Pro keywords come from the title instead.
    expect(list).not.toContain("top_keywords");
    // Source filters are WHERE-only.
    expect(list).not.toContain("source");
    expect(list).not.toContain("source_type");
  });

  it("covers every column the mapper and the card read", () => {
    const list = cols(nonProListColumns({ withSalary: false }));
    for (const c of READ_BY_NON_PRO) expect(list).toContain(c);
  });

  it("signed-in Free differs from guest only by the salary columns", () => {
    const guest = cols(nonProListColumns({ withSalary: false }));
    const free = cols(nonProListColumns({ withSalary: true }));
    expect(free.filter((c) => !guest.includes(c))).toEqual([...NON_PRO_LIST_SALARY_COLUMNS]);
    expect(guest.filter((c) => !free.includes(c))).toEqual([]);
  });

  it("is a plain comma list of column identifiers", () => {
    for (const withSalary of [false, true]) {
      const list = nonProListColumns({ withSalary });
      expect(list).toMatch(/^[a-z_]+(, [a-z_]+)*$/);
      expect(list).not.toMatch(/\*/);
      expect(list).not.toMatch(/\(/); // no embedded relation select
    }
    expect(NON_PRO_LIST_COLUMNS.length).toBeGreaterThan(0);
  });

  it("the search route uses this list for its non-Pro select", () => {
    const route = readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(route).toContain("nonProListColumns({ withSalary: Boolean(userId) })");
    // No second hardcoded non-Pro column list: the 26-column literal is what made every page wider than the card.
    expect(route).not.toMatch(/salary_text, source_type, source,/);
  });
});
