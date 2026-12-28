// @vitest-environment jsdom
/**
 * SPEC 20 (29 Dec 2026), defect 1: the category step can record that it was ANSWERED without recording a pick.
 *
 * The defect: the skip button wrote `DEMO_DEFAULT_CATEGORY` "the same way a pick is", so a default nobody chose was
 * stored as an answer and the next visit seeded it into the feed as a filter - a badge reading one over a category the
 * reader never picked. The step still has to leave a cookie behind (the gate at middleware.ts:911 splits on its
 * presence, and no cookie means "send them back to the picker"), so the answer is a sentinel that is not a taxonomy
 * value, plus one helper every reader goes through.
 */
import { afterEach, describe, expect, it } from "vitest";
import {
  DEMO_CATEGORY_COOKIE,
  DEMO_CATEGORY_NO_PICK,
  DEMO_DEFAULT_CATEGORY,
  demoCategoryOrDefault,
  demoCategoryPick,
  readCookieValue,
  writeDemoCategoryCookie,
} from "../demoCategoryCookie";
import { MAIN_CATEGORY_PILLS, MORE_CATEGORIES } from "@/components/CategoryPillBar";

const stored = () => readCookieValue(document.cookie, DEMO_CATEGORY_COOKIE);

afterEach(() => {
  document.cookie = `${DEMO_CATEGORY_COOKIE}=; path=/; max-age=0`;
});

describe("SPEC 20: the sentinel, and the writer that no longer coerces", () => {
  it("the sentinel is not a value any category list can produce", () => {
    // The card's own condition: a future category must not be able to collide with the no-pick value.
    const ids = [...MAIN_CATEGORY_PILLS, ...MORE_CATEGORIES].map((c) => c.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids).not.toContain(DEMO_CATEGORY_NO_PICK);
  });

  it("handed no real category, the writer stores the sentinel and never the default", () => {
    writeDemoCategoryCookie("");
    expect(stored()).toBe(DEMO_CATEGORY_NO_PICK);
    expect(stored()).not.toBe(DEMO_DEFAULT_CATEGORY);
  });

  it("handed a real pick, it stores the pick unchanged", () => {
    writeDemoCategoryCookie("healthcare");
    expect(stored()).toBe("healthcare");
    expect(demoCategoryPick(stored())).toBe("healthcare");
  });

  it("the sentinel is never a value a reader can see: the pick helper answers nothing for it", () => {
    expect(demoCategoryPick(DEMO_CATEGORY_NO_PICK)).toBe("");
    expect(demoCategoryPick("")).toBe("");
    expect(demoCategoryPick(null)).toBe("");
    expect(demoCategoryPick(undefined)).toBe("");
    // And the demo window still opens on the default, which is the outcome the skip button exists for.
    expect(demoCategoryOrDefault(DEMO_CATEGORY_NO_PICK)).toBe(DEMO_DEFAULT_CATEGORY);
  });
});
