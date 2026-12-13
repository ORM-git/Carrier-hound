import { describe, expect, it } from "vitest";
import { collapseIdenticalPostings, postingKey } from "../identicalPostings";

// Owner, 13 Dec: "Video Editor Intern" at Mensa Brands, three cards on one phone screen, three different ids.
// The corpus holds one posting as three rows, so the collapse has to be by what the posting IS, not by its id.
const row = (id: string, title: string, company: string, posted_at: string) => ({ id, title, company, posted_at });

describe("the key", () => {
  it("folds case, punctuation and whitespace, and the three Mensa rows share it", () => {
    const a = row("205b4405", "Video Editor Intern", "Mensa Brands", "2026-12-02T00:00:00Z");
    const b = row("d2625908", "Video Editor  Intern", "Mensa Brands", "2026-12-02T00:00:00Z");
    const c = row("d19ad03a", "Video Editor intern", "Mensa Brands", "2026-12-02T00:00:00Z");
    expect(postingKey(a)).toBe(postingKey(b));
    expect(postingKey(b)).toBe(postingKey(c));
  });

  it("keeps different companies apart even for an identical title", () => {
    expect(postingKey(row("1", "Deli Clerk", "Albertsons", "x")))
      .not.toBe(postingKey(row("2", "Deli Clerk", "Kroger", "x")));
  });

  it("has no key for a row with no title: unknown is not a match", () => {
    expect(postingKey({ id: "x", title: null, company: "Acme" })).toBeNull();
    expect(postingKey({ id: "x", title: "   ", company: "Acme" })).toBeNull();
  });
});

describe("the collapse", () => {
  it("keeps one row for the three Mensa ids and reports how many it folded", () => {
    const rows = [
      row("205b4405", "Video Editor Intern", "Mensa Brands", "2026-12-02T00:00:00Z"),
      row("other", "Account Executive", "Someone Else", "2026-12-01T00:00:00Z"),
      row("d2625908", "Video Editor  Intern", "Mensa Brands", "2026-12-03T00:00:00Z"),
      row("d19ad03a", "Video Editor intern", "Mensa Brands", "2026-12-01T00:00:00Z"),
    ];
    const { rows: kept, collapsed } = collapseIdenticalPostings(rows);
    // The freshest of the three survives, in the position the ranker gave IT - nothing is moved into the slot a
    // folded row held, because that slot was earned by a different row's score.
    expect(kept.map((r) => r.id)).toEqual(["other", "d2625908"]);
    expect(collapsed).toBe(2);
  });

  it("keeps the survivor in the position the list gave it, so the ranking order is untouched", () => {
    const rows = [
      row("first", "Deli Clerk", "Albertsons", "2026-12-01T00:00:00Z"),
      row("middle", "Barista", "Albertsons", "2026-12-01T00:00:00Z"),
      row("fresh", "Deli Clerk", "Albertsons", "2026-12-05T00:00:00Z"),
    ];
    const { rows: kept } = collapseIdenticalPostings(rows);
    // The freshest Deli Clerk survives in its own ranked slot; the folded rows leave no hole behind them.
    expect(kept.map((r) => r.id)).toEqual(["middle", "fresh"]);
  });

  it("breaks a posted_at tie on the lowest id, so the survivor cannot change between requests", () => {
    const same = "2026-12-02T00:00:00Z";
    const forward = collapseIdenticalPostings([row("b", "Deli Clerk", "Albertsons", same), row("a", "Deli Clerk", "Albertsons", same)]);
    const backward = collapseIdenticalPostings([row("a", "Deli Clerk", "Albertsons", same), row("b", "Deli Clerk", "Albertsons", same)]);
    expect(forward.rows.map((r) => r.id)).toEqual(["a"]);
    expect(backward.rows.map((r) => r.id)).toEqual(["a"]);
  });

  it("leaves a list with no repeats exactly as it was", () => {
    const rows = [row("1", "Deli Clerk", "Albertsons", "x"), row("2", "Barista", "Albertsons", "x")];
    const { rows: kept, collapsed } = collapseIdenticalPostings(rows);
    expect(kept).toEqual(rows);
    expect(collapsed).toBe(0);
  });
});
