import { describe, it, expect } from "vitest";
import { shouldSkipVerifiedFirst, searchSkipVerifiedFirstEnabled, type SkipVerifiedFirstInput } from "@/lib/jobs/skipVerifiedFirst";

const base: SkipVerifiedFirstInput = { flagOn: true, sortBy: "match", isMultiWord: false, hasUnindexedFilter: true, excludedSkills: false, industryActive: false, cursor: null, hasCursorParam: false };
describe("shouldSkipVerifiedFirst", () => {
  it("strict true flag", () => { expect(searchSkipVerifiedFirstEnabled("true")).toBe(true); expect(searchSkipVerifiedFirstEnabled("1")).toBe(false); expect(searchSkipVerifiedFirstEnabled(undefined)).toBe(false); });
  it("first page of the slow shape skips", () => { expect(shouldSkipVerifiedFirst(base)).toBe(true); });
  it("each exclusion keeps the old query", () => {
    for (const o of [{ flagOn: false }, { sortBy: "date" }, { isMultiWord: true }, { hasUnindexedFilter: false }, { excludedSkills: true }, { industryActive: true }])
      expect(shouldSkipVerifiedFirst({ ...base, ...o })).toBe(false);
  });
  it("cursors: a 2-part cursor continues in the mode, a verified key (even null) keeps the old query", () => {
    expect(shouldSkipVerifiedFirst({ ...base, cursor: {}, hasCursorParam: true })).toBe(true);
    expect(shouldSkipVerifiedFirst({ ...base, cursor: { verified: true }, hasCursorParam: true })).toBe(false);
    expect(shouldSkipVerifiedFirst({ ...base, cursor: { verified: null }, hasCursorParam: true })).toBe(false);
    // A date-ordered page that also stepped a rung mints a 4-part cursor that says so in its third slot; it continues
    // in date order. Without this the walk flipped to the verified-first query at hop 2 and lost its anchor (22 Dec).
    expect(shouldSkipVerifiedFirst({ ...base, cursor: { dateOrder: true }, hasCursorParam: true })).toBe(true);
    expect(shouldSkipVerifiedFirst({ ...base, cursor: { dateOrder: true, rung: 1 } as any, hasCursorParam: true })).toBe(true);
  });
  it("the cursor's order comes before the flag and the filter shape, in both directions", () => {
    for (const o of [{ flagOn: false }, { hasUnindexedFilter: false }, { excludedSkills: true }, { industryActive: true }, { stableSessionActive: true }]) {
      expect(shouldSkipVerifiedFirst({ ...base, ...o, cursor: {}, hasCursorParam: true })).toBe(true);
      expect(shouldSkipVerifiedFirst({ ...base, ...o, cursor: { verified: true }, hasCursorParam: true })).toBe(false);
    }
  });
  it("stable-pagination session active keeps the old query (session handover cursors are 3-part verified-first)", () => {
    expect(shouldSkipVerifiedFirst({ ...base, stableSessionActive: true })).toBe(false);
    expect(shouldSkipVerifiedFirst({ ...base, stableSessionActive: false })).toBe(true);
  });
});
