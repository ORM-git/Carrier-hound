import { describe, expect, it } from "vitest";
import { orderPageRows } from "../pageOrder";

/**
 * 27 Dec 2026: the ranking guard. At the same number, a row whose score rests on fewer stated factors must never
 * outrank one that stated all four. It is a tie-break and nothing else: the number stays the sort key, so the card
 * still prints the number that ordered the list, and a page with no counts orders exactly as it did before.
 */
const row = (id: string, posted: string) => ({ id, posted_at: posted });

describe("the stated-factor guard in the page order", () => {
  it("puts the fully stated row first when the number is equal", () => {
    const thin = row("thin", "2026-12-26T00:00:00Z");
    const full = row("full", "2026-12-25T00:00:00Z");
    const stated: Record<string, number> = { thin: 1, full: 4 };
    const ordered = orderPageRows([thin, full], {
      rawScoreOf: () => 68,
      tierOf: () => 0,
      statedFactorsOf: (r) => stated[r.id],
      pageTo: 1,
      pageSize: 2,
    });
    expect(ordered.map((e) => e.row.id)).toEqual(["full", "thin"]);
  });

  it("does not touch the order when the numbers differ", () => {
    const lower = row("lower", "2026-12-26T00:00:00Z");
    const higher = row("higher", "2026-12-25T00:00:00Z");
    const stated: Record<string, number> = { lower: 4, higher: 1 };
    const scores: Record<string, number> = { lower: 60, higher: 68 };
    const ordered = orderPageRows([lower, higher], {
      rawScoreOf: (r) => scores[r.id],
      tierOf: () => 0,
      statedFactorsOf: (r) => stated[r.id],
      pageTo: 1,
      pageSize: 2,
    });
    expect(ordered.map((e) => e.row.id)).toEqual(["higher", "lower"]);
  });

  it("keeps the old order exactly when the caller has no counts", () => {
    const older = row("older", "2026-12-20T00:00:00Z");
    const newer = row("newer", "2026-12-26T00:00:00Z");
    const ordered = orderPageRows([older, newer], {
      rawScoreOf: () => 68,
      tierOf: () => 0,
      pageTo: 1,
      pageSize: 2,
    });
    expect(ordered.map((e) => e.row.id)).toEqual(["newer", "older"]);
  });

  it("tier still comes before the count", () => {
    const exactThin = { ...row("exact-thin", "2026-12-20T00:00:00Z"), tier: 0 };
    const broaderFull = { ...row("broader-full", "2026-12-26T00:00:00Z"), tier: 1 };
    const ordered = orderPageRows([broaderFull, exactThin], {
      rawScoreOf: () => 68,
      tierOf: (r) => (r as { tier: number }).tier,
      statedFactorsOf: (r) => (r.id === "broader-full" ? 4 : 1),
      pageTo: 1,
      pageSize: 2,
    });
    expect(ordered.map((e) => e.row.id)).toEqual(["exact-thin", "broader-full"]);
  });
});
