import { describe, it, expect } from "vitest";
import { composeLadderPage, WIDENING_RUNG_ORDER, type RungFetch } from "../wideningLadder";

const fetch = (rung: RungFetch["rung"], ids: string[], asked = 5): RungFetch => ({ rung, ids, asked });

describe("composeLadderPage", () => {
  it("keeps the rung order and never puts a widened row above a strict match", () => {
    const page = composeLadderPage({
      strictIds: ["s1", "s2"],
      rungFetches: [fetch("salary", ["w1", "s1"]), fetch("place", ["w2"])],
      need: 4,
      allRungsConsulted: false,
    });
    expect(page.rows).toEqual([
      { id: "s1", widenedBy: null },
      { id: "s2", widenedBy: null },
      { id: "w1", widenedBy: "salary" },
      { id: "w2", widenedBy: "place" },
    ]);
    expect(page.filled).toBe(true);
  });

  it("deduplicates: a row keeps the earliest rung that produced it", () => {
    const page = composeLadderPage({
      strictIds: [],
      rungFetches: [fetch("salary", ["w1", "w2"]), fetch("seniority", ["w2", "w3"])],
      need: 10,
      allRungsConsulted: false,
    });
    expect(page.rows).toEqual([
      { id: "w1", widenedBy: "salary" },
      { id: "w2", widenedBy: "salary" },
      { id: "w3", widenedBy: "seniority" },
    ]);
    expect(page.filled).toBe(false);
  });

  it("cuts at the page and stops asking for more", () => {
    const page = composeLadderPage({
      strictIds: ["s1"],
      rungFetches: [fetch("salary", ["w1", "w2", "w3"])],
      need: 2,
      allRungsConsulted: false,
    });
    expect(page.rows.map((r) => r.id)).toEqual(["s1", "w1"]);
    expect(page.filled).toBe(true);
    // A rung was cut off at its LIMIT, so there is more below this page.
    expect(page.endOfList).toBe(false);
  });

  it("reports the end of the list only when every rung was consulted and none had more", () => {
    const exhausted = composeLadderPage({
      strictIds: [],
      rungFetches: [fetch("salary", ["w1"], 5), fetch("place", [], 5), fetch("seniority", ["w2"], 5), fetch("other_countries", [], 5)],
      need: 10,
      allRungsConsulted: true,
    });
    expect(exhausted.endOfList).toBe(true);

    // One rung still had a full page: not the end, even though this page never filled.
    const more = composeLadderPage({
      strictIds: [],
      rungFetches: [fetch("salary", ["w1", "w2", "w3", "w4", "w5"], 5)],
      need: 10,
      allRungsConsulted: true,
    });
    expect(more.endOfList).toBe(false);
  });

  it("declares the rungs in the required order", () => {
    expect(WIDENING_RUNG_ORDER).toEqual([
      "role", "salary", "seniority", "place", "work_model", "date", "job_type", "other_countries",
    ]);
  });
});
