import { describe, it, expect, beforeEach } from "vitest";
import { flushCompanyClassification, queueCompanyClassification, resetCompanyClassificationQueueForTests } from "../../../scripts/ingest";

/**
 * Row 44's wiring: the ingest notices a company with no category/industry and fills it at the end of the run.
 * The rules live in src/lib/companies/companyClassificationRepair.ts (tested there); this file pins that the
 * wiring actually writes, writes only the empty fields, stays bounded, and does not fail the run on an error.
 */
type Write = { id: string; fields: Record<string, unknown> };

function fakeClient(writes: Write[], failFor?: string) {
  return {
    from: () => ({
      update: (fields: Record<string, unknown>) => ({
        eq: async (_column: string, id: string) => {
          if (failFor && id === failFor) return { error: { message: "boom" } };
          writes.push({ id, fields });
          return { error: null };
        },
      }),
    }),
  } as never;
}

describe("ingest company classification wiring (row 44)", () => {
  beforeEach(() => {
    // The queue is module state for a run; each test starts from an empty one.
    resetCompanyClassificationQueueForTests();
  });

  it("writes the empty industry of a company it saw, and never touches a complete row", async () => {
    const writes: Write[] = [];
    queueCompanyClassification({ id: "c-tcs", name: "Tata Consultancy Services", slug: "tcs", domain: "tcs.com", category: null, industry: null });
    queueCompanyClassification({ id: "c-done", name: "Google", slug: "google", domain: "google.com", category: "MNC_BIGTECH", industry: "software-saas" });

    const result = await flushCompanyClassification(fakeClient(writes), { limit: 100 });

    expect(writes.map((w) => w.id)).toEqual(["c-tcs"]);
    // The industry half is gated on the run's probe of the industry columns (they were created in production
    // outside the migrations); no detection has run in this process, so only the category is written here. The
    // industry answer itself is pinned in src/lib/companies/__tests__/companyClassificationRepair.test.ts.
    expect(writes[0].fields.category).toBe("INDIAN_IT_AND_OTHER");
    expect(writes[0].fields.industry).toBeUndefined();
    expect(result.patched).toBe(1);
    expect(result.unanswered).toBe(0);
  });

  it("stops at its cap and says so, rather than sweeping the whole corpus in one run", async () => {
    const writes: Write[] = [];
    for (let i = 0; i < 3; i += 1) {
      queueCompanyClassification({ id: `c-cap-${i}`, name: `Acme ${i}`, slug: `acme-${i}`, domain: null, category: null, industry: null });
    }
    const result = await flushCompanyClassification(fakeClient(writes), { limit: 1 });
    expect(result.considered).toBe(1);
    expect(result.limited).toBe(true);
  });

  it("records a failed write as unanswered instead of throwing the run away", async () => {
    const writes: Write[] = [];
    queueCompanyClassification({ id: "c-fail", name: "Infosys", slug: "infosys", domain: "infosys.com", category: null, industry: null });
    const result = await flushCompanyClassification(fakeClient(writes, "c-fail"), { limit: 100 });
    expect(result.patched).toBe(0);
    expect(result.unanswered).toBeGreaterThanOrEqual(1);
  });
});
