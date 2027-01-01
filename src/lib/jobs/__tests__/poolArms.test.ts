import { describe, expect, it } from "vitest";
import { mergePoolArms, poolPlacesLost } from "@/lib/jobs/poolArms";

const row = (id: string, posted_at: string | null) => ({ id, posted_at });

describe("mergePoolArms", () => {
  it("collapses a row that both arms returned", () => {
    // The remote arm and the country arm both carry this one: a remote job with a saved country code.
    const merged = mergePoolArms([[row("both", "2026-12-10T00:00:00Z")], [row("both", "2026-12-10T00:00:00Z")]], 1000);
    expect(merged.map((r) => r.id)).toEqual(["both"]);
  });

  it("orders the merged list by posted_at DESC NULLS LAST then id DESC, not by arm", () => {
    const merged = mergePoolArms(
      [[row("a", "2026-12-01T00:00:00Z"), row("c", null)], [row("b", "2026-12-05T00:00:00Z"), row("d", "2026-12-01T00:00:00Z")]],
      1000
    );
    expect(merged.map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("cuts to the bound after ordering, not before", () => {
    const merged = mergePoolArms([[row("old", "2026-01-01T00:00:00Z")], [row("new", "2026-12-01T00:00:00Z")]], 1);
    expect(merged.map((r) => r.id)).toEqual(["new"]);
  });
});

describe("poolPlacesLost", () => {
  const live = { rowsRead: 500, readLimit: 500, kept: 240, ineligible: 260, poolSize: 500 };

  it("counts the places a full read gave to ineligible rows", () => {
    // The live read on ded65e382, location=Remote in India: 260 rows of a pool of at most 500 were ineligible.
    expect(poolPlacesLost(live)).toBe(260);
  });

  it("is zero when the read saw every match, however many were dropped", () => {
    expect(poolPlacesLost({ ...live, rowsRead: 499 })).toBe(0);
  });

  it("is zero when the overfetch covered the dropped rows", () => {
    expect(poolPlacesLost({ rowsRead: 600, readLimit: 600, kept: 500, ineligible: 100, poolSize: 500 })).toBe(0);
    expect(poolPlacesLost({ rowsRead: 600, readLimit: 600, kept: 560, ineligible: 40, poolSize: 500 })).toBe(0);
  });

  it("does not blame eligibility for rows another filter dropped", () => {
    expect(poolPlacesLost({ ...live, kept: 100, ineligible: 30 })).toBe(30);
    expect(poolPlacesLost({ ...live, kept: 100, ineligible: 0 })).toBe(0);
  });
});
