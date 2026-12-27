/**
 * The signed-in rows cache's safety rules, unit level.
 *
 * Ported from `sharedResponseCache.test.ts` when the guest cache was removed with the guest surface (owner, 13 Dec:
 * "login jaroori he"). The short-page rule outlived the cache it was written for, so its assertions moved here with it
 * rather than disappearing in the same commit as the guard - a guard and its test deleted together keep CI green.
 */
import { describe, expect, it } from "vitest";
import { isRowsEntrySafe, isShortRowsPage, type RowsEntry } from "@/lib/cache/sharedResponseCache";

const entry = (over: Partial<RowsEntry> = {}): RowsEntry => ({
  rows: [{ id: "a" }, { id: "b" }],
  hasNextPage: true,
  nextCursor: null,
  approximateTotalCount: 2,
  totalCountScope: "exact",
  pageSize: 2,
  ...over,
});

describe("signed-in rows cache safety", () => {
  it("a full page is storable", () => {
    expect(isRowsEntrySafe(entry())).toBe(true);
  });
  it("a short page that says nothing follows is never stored", () => {
    expect(isShortRowsPage(entry({ rows: [{ id: "a" }], pageSize: 25, hasNextPage: false }))).toBe(true);
    expect(isRowsEntrySafe(entry({ rows: [{ id: "a" }], pageSize: 25, hasNextPage: false }))).toBe(false);
  });
  it("a short page that says more follows is not an end-of-list, so it may be stored", () => {
    expect(isShortRowsPage(entry({ rows: [{ id: "a" }], pageSize: 25, hasNextPage: true }))).toBe(false);
    expect(isRowsEntrySafe(entry({ rows: [{ id: "a" }], pageSize: 25, hasNextPage: true }))).toBe(true);
  });
  it("one row for a page of one is a full page", () => {
    expect(isShortRowsPage(entry({ rows: [{ id: "a" }], pageSize: 1, hasNextPage: false }))).toBe(false);
  });
  it("an unknown page size cannot be judged short, and is not invented as one", () => {
    expect(isShortRowsPage(entry({ rows: [], pageSize: Number.NaN, hasNextPage: false }))).toBe(false);
    expect(isShortRowsPage(entry({ rows: [], pageSize: 0, hasNextPage: false }))).toBe(false);
  });
  it("per-user fields are still refused wherever they appear in the entry", () => {
    expect(isRowsEntrySafe(entry({ rows: [{ id: "a", matchScore: 71 }] }))).toBe(false);
    expect(isRowsEntrySafe(entry({ rows: [{ id: "a", nested: { salary_display: "x" } }] }))).toBe(false);
  });
});
