import { describe, expect, it } from "vitest";
import { classifyTitleTrack } from "@/lib/jobs/preferenceExclusions";

/**
 * Every title below is a real active posting title from the corpus on 13 Dec 2026, with its count, so the list is
 * pinned to the data rather than to what a title might plausibly be called.
 *
 * The defect this pins: IC_TITLE_ILIKE was engineering-shaped, so go-to-market and service titles classified as
 * `unclear`, and the documented "unclear stays visible" rule returned them under BOTH role values - which made the
 * Manager and Individual contributor chips return the same rows on any pool carrying sales or service jobs.
 */
const IC_TITLES: Array<[string, number]> = [
  ["Account Executive", 1230],
  ["Customer Service Representative", 743],
  ["Sales Development Representative", 714],
  ["Business Development Representative", 694],
  ["Enterprise Account Executive", 660],
  ["Sales Representative", 457],
  ["Executive Assistant", 392],
  ["Sales Executive", 276],
  ["Personal Trainer", 5518],
  ["Deli Clerk", 1100],
  ["In-Store Shopper", 766],
  ["Starbucks Barista", 458],
  ["Cook", 410],
  ["Caregiver", 410],
  ["Physical Therapist", 1418],
  ["Medical Assistant", 316],
  ["Social Worker - Child Protection", 364],
  ["Entry-Level Freight Dispatcher", 287],
];

const MANAGER_TITLES = [
  "Engineering Manager",
  "Director of Sales",
  "Head of Marketing",
  "Vice President, Revenue",
  "Chief Executive Officer",
  "Team Lead, Support",
  "Sales Manager",
  "Customer Support Manager",
];

describe("classifyTitleTrack: the role chips must be able to tell the two apart", () => {
  for (const [title, count] of IC_TITLES) {
    it(`classifies "${title}" (${count} active) as an individual contributor`, () => {
      expect(classifyTitleTrack(title)).toBe("ic");
    });
  }

  for (const title of MANAGER_TITLES) {
    it(`classifies "${title}" as a manager`, () => {
      expect(classifyTitleTrack(title)).toBe("manager");
    });
  }

  it("keeps a title with no signal at all unclear rather than guessing", () => {
    for (const title of ["General Application", "", null]) {
      expect(classifyTitleTrack(title as string | null)).toBe("unclear");
    }
  });

  it("lets the manager signal win when a title carries both", () => {
    // "Chief Executive Officer" contains "executive", which is now an IC family; chief must still win.
    expect(classifyTitleTrack("Chief Executive Officer")).toBe("manager");
    expect(classifyTitleTrack("Sales Manager")).toBe("manager");
  });
});
