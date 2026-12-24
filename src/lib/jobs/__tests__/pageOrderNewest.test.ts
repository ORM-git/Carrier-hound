import { describe, expect, it } from "vitest";
import { compareByPostedAtDesc } from "../pageOrder";

const rows = [
  { id: "a", postedAt: "2026-12-20T00:00:00Z" },
  { id: "b", postedAt: "2026-12-23T00:00:00Z" },
  { id: "c", postedAt: null, created_at: null },
  { id: "d", postedAt: "2026-12-22T00:00:00Z" },
];

describe("Most recent orders by date", () => {
  it("newest first, and a row with no date last rather than first", () => {
    const ordered = [...rows].sort(compareByPostedAtDesc);
    expect(ordered.map((r) => r.id)).toEqual(["b", "d", "a", "c"]);
  });

  it("a date-less row is not treated as the newest thing in the list", () => {
    const pair = [{ id: "x", postedAt: null }, { id: "y", postedAt: "2026-01-01T00:00:00Z" }];
    expect([...pair].sort(compareByPostedAtDesc).map((r) => r.id)).toEqual(["y", "x"]);
  });

  it("falls back to created_at when posted_at is absent, which the feed does", () => {
    const pair = [
      { id: "p", postedAt: null, created_at: "2026-12-01T00:00:00Z" },
      { id: "q", postedAt: null, created_at: "2026-12-19T00:00:00Z" },
    ];
    expect([...pair].sort(compareByPostedAtDesc).map((r) => r.id)).toEqual(["q", "p"]);
  });

  it("equal dates break by id descending, so the order is stable across requests", () => {
    const pair = [{ id: "1", postedAt: "2026-12-01T00:00:00Z" }, { id: "2", postedAt: "2026-12-01T00:00:00Z" }];
    expect([...pair].sort(compareByPostedAtDesc).map((r) => r.id)).toEqual(["2", "1"]);
  });
});
