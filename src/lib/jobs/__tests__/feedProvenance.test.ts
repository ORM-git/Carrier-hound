import { describe, expect, it } from "vitest";
import {
  feedRelaxationNotice,
  isWidenedJob,
  joinLabels,
  relaxationsOnPage,
  widenedCardMarker,
  savedCategoriesCardMarker,
  savedCategoriesNotice,
} from "@/lib/jobs/feedProvenance";

const strict = { id: "a", tierProvenance: { tier: 0, relaxations: [] } };
const widenedByCategory = { id: "b", tierProvenance: { tier: 4, relaxations: ["category"] } };
const widenedByTwo = { id: "c", tierProvenance: { tier: 5, relaxations: ["work_model", "category"] } };
const noProvenance = { id: "d", tierProvenance: null };

describe("feed provenance", () => {
  it("treats a row without relaxations as an exact match", () => {
    expect(isWidenedJob(strict)).toBe(false);
    expect(isWidenedJob(noProvenance)).toBe(false);
    expect(isWidenedJob(widenedByCategory)).toBe(true);
  });

  it("has no notice when every row on the page is exact", () => {
    expect(feedRelaxationNotice([strict, noProvenance])).toBeNull();
    expect(feedRelaxationNotice([])).toBeNull();
  });

  it("names the category that was asked for when a category chip is active", () => {
    const notice = feedRelaxationNotice([strict, widenedByCategory], {
      categoryLabel: "Hospitality & Food Service",
    });
    expect(notice).not.toBeNull();
    expect(notice!.title).toContain("No exact Hospitality & Food Service matches");
    expect(notice!.detail).toContain("category");
    expect(notice!.detail).toContain("not all Hospitality & Food Service");
  });

  it("names every rung the page used, in the ladder's order", () => {
    const notice = feedRelaxationNotice([widenedByTwo, widenedByCategory]);
    expect(notice!.detail).toContain("work model and category");
    expect(relaxationsOnPage([widenedByTwo, widenedByCategory])).toEqual(["work_model", "category"]);
    expect(joinLabels(["category", "work model", "location"])).toBe("category, work model and location");
  });

  it("speaks plainly when no category chip is active", () => {
    const notice = feedRelaxationNotice([widenedByCategory]);
    expect(notice!.title).toBe("These are related roles");
    expect(notice!.detail).toContain("widened category");
  });

  it("gives each widened card a marker that says what and why, and none to an exact card", () => {
    expect(widenedCardMarker(strict)).toBeNull();
    const marker = widenedCardMarker(widenedByTwo)!;
    expect(marker.label).toBe("Related · work model and category");
    expect(marker.title).toContain("not an exact match");
  });
});

describe("the client's saved-category fallback says what it is", () => {
  const fallback = { kind: "saved_categories" as const, categories: ["engineering"] };

  it("names the category that was asked for and the substitution it made", () => {
    const notice = savedCategoriesNotice(fallback, { categoryLabel: "Hospitality & Food Service" })!;
    expect(notice.title).toBe("No exact Hospitality & Food Service matches right now");
    expect(notice.detail).toContain("saved categories (engineering)");
    expect(notice.detail).toContain("not empty");
  });

  it("marks every row from that fallback with the same vocabulary as the ladder", () => {
    const marker = savedCategoriesCardMarker(fallback)!;
    expect(marker.label).toBe("Related · saved engineering");
    expect(marker.title).toContain("fell back to your saved categories");
  });

  it("says nothing when there was no fallback", () => {
    expect(savedCategoriesNotice(null)).toBeNull();
    expect(savedCategoriesCardMarker(undefined)).toBeNull();
  });
});
