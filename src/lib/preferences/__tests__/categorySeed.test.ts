// The rule the seed exists for: the reader's own request wins, and a saved function the picker does not know is never
// sent. Written against the request as it arrived, because the page's URL-sync effect rewrites the URL after mount.
import { describe, expect, it } from "vitest";
import { categoryFromRequest, savedCategorySeed } from "@/lib/preferences/categorySeed";

describe("the saved job function is seeded only when the request named none", () => {
  it("does not seed over a category the request named", () => {
    expect(savedCategorySeed("?category=marketing", ["sales"])).toBe("");
  });

  it("reads every alias the page restores from", () => {
    for (const search of ["?category=marketing", "?categories=marketing", "?cat=marketing"]) {
      expect(categoryFromRequest(search)).toBe("marketing");
      expect(savedCategorySeed(search, ["sales"])).toBe("");
    }
  });

  it("seeds the first saved category when the request names none", () => {
    expect(savedCategorySeed("", ["sales"])).toBe("sales");
    expect(savedCategorySeed("?country=IN", ["sales", "marketing"])).toBe("sales");
  });

  it("skips a saved value the picker does not know, and seeds the next one it does", () => {
    expect(savedCategorySeed("", ["not-a-category"])).toBe("");
    expect(savedCategorySeed("", ["not-a-category", "sales"])).toBe("sales");
    expect(savedCategorySeed("", ["", "  ", "sales"])).toBe("sales");
  });

  it("seeds nothing when the row carries no categories at all", () => {
    expect(savedCategorySeed("", null)).toBe("");
    expect(savedCategorySeed("", undefined)).toBe("");
    expect(savedCategorySeed("", [])).toBe("");
    expect(savedCategorySeed("", "sales")).toBe("");
  });
});
