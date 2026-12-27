import { describe, expect, it } from "vitest";
import { ZERO_MATCH_DISPLAY } from "@/lib/matcher/scoring";
import { orderPageRows } from "../pageOrder";

// Owner, 13 Dec: a row is never absent because of its SCORE. The score decides position only, so a strict-pool row that
// scores exactly 0 stays on the page, prints 0, and sorts last inside its tier. These tests are at the ordering
// function because that is where the rule lives: an integration fixture cannot be trusted to reach the case, since the
// pool query can filter a zero row away before it ever arrives.
const row = (id: string, over: Record<string, unknown> = {}) => ({ id, posted_at: "2026-12-12T00:00:00Z", ...over });

describe("ordering a feed page", () => {
  it("keeps a strict-pool row that scores exactly 0, prints the zero floor for it, and sorts it last in its tier", () => {
    const zero = row("zero");
    const strong = row("strong");
    const scores = new Map<string, number>([[zero.id, 0], [strong.id, 75]]);
    const ordered = orderPageRows([zero, strong], {
      rawScoreOf: (r) => scores.get(String(r.id)) ?? null,
      tierOf: () => 0,
      pageTo: 24,
      pageSize: 25,
    });
    // Present, not dropped.
    expect(ordered.map((e) => e.row.id)).toEqual(["strong", "zero"]);
    // Printed as the zero floor, not null and not absent: the same remap every surface uses. Owner, 14 Dec: "zero to
    // nhi rakhna he 30 40 hi dedo" - the row still sorts last because its RAW score is 0, while the number it prints
    // is the floor. This is the ordering path, which clamps rather than remaps, so it is also the path that used to
    // read 50 for the same row; the clamp no longer carries a floor of its own.
    const zeroEntry = ordered.find((e) => e.row.id === "zero")!;
    expect(zeroEntry.raw).toBe(0);
    expect(zeroEntry.displayed).toBe(ZERO_MATCH_DISPLAY);
    // And it is last inside its tier even though both rows are tier 0.
    expect(ordered[ordered.length - 1].row.id).toBe("zero");
  });

  it("the tier decides across tiers, the number decides inside one", () => {
    const exactLow = row("exact-low");
    const exactHigh = row("exact-high");
    const broaderHigh = row("broader-high");
    const scores = new Map<string, number>([[exactLow.id, 70], [exactHigh.id, 80], [broaderHigh.id, 90]]);
    const tiers = new Map<string, number>([[exactLow.id, 0], [exactHigh.id, 0], [broaderHigh.id, 1]]);
    const ordered = orderPageRows([broaderHigh, exactLow, exactHigh], {
      rawScoreOf: (r) => scores.get(String(r.id)) ?? null,
      tierOf: (r) => tiers.get(String(r.id)) ?? 0,
      pageTo: 24,
      pageSize: 25,
    });
    // A broader 90 sits below an exact 70: the tier decides, and the card's broader-match pill explains it.
    expect(ordered.map((e) => e.row.id)).toEqual(["exact-high", "exact-low", "broader-high"]);
  });

  it("a row that cannot be scored keeps its place and prints nothing", () => {
    const unscored = row("unscored");
    const ordered = orderPageRows([row("a"), unscored], {
      rawScoreOf: (r) => (r.id === "unscored" ? null : 40),
      tierOf: () => 0,
      pageTo: 24,
      pageSize: 25,
    });
    const entry = ordered.find((e) => e.row.id === "unscored")!;
    expect(entry.raw).toBeNull();
    expect(entry.displayed).toBeNull();
    expect(ordered.map((e) => e.row.id)).toEqual(["a", "unscored"]);
  });

  it("does not score rows beyond the page window", () => {
    let calls = 0;
    const rows = Array.from({ length: 60 }, (_, i) => row(`r${i}`));
    const ordered = orderPageRows(rows, {
      rawScoreOf: () => { calls++; return 50; },
      tierOf: () => 0,
      pageTo: 0,
      pageSize: 25,
    });
    expect(calls).toBe(26); // pageTo + 1 + pageSize
    expect(ordered).toHaveLength(60); // and every row is still served
  });
});

describe("a page with no profile to score with", () => {
  // Owner, 13 Dec: the tier split is a rule about the page, not about the number on the card. A reader with no
  // onboarding answers and no resume has no score, and the exact matches must still come before the broader ones.
  const broader = row("broader", { posted_at: "2026-12-13T00:00:00Z" }); // newer, so a recency tie-break lifts it
  const exactOld = row("exact-old", { posted_at: "2026-12-10T00:00:00Z" });
  const exactNew = row("exact-new", { posted_at: "2026-12-11T00:00:00Z" });

  it("puts every exact match before every broader one, and keeps the pool's order inside each tier", () => {
    const ordered = orderPageRows([broader, exactOld, exactNew], {
      rawScoreOf: () => null,
      tierOf: (r) => (r.id === "broader" ? 1 : 0),
      pageTo: 24,
      pageSize: 25,
    });
    // Tier first: the broader row is last even though it is the newest row on the page.
    expect(ordered.map((e) => e.row.id)).toEqual(["exact-old", "exact-new", "broader"]);
    // Inside the tier the pool's order survives: nothing is invented in place of a number nobody printed. This is
    // the half that fails before the index tie-break existed.
    expect(ordered.map((e) => e.raw)).toEqual([null, null, null]);
    expect(ordered.map((e) => e.displayed)).toEqual([null, null, null]);
  });
});
