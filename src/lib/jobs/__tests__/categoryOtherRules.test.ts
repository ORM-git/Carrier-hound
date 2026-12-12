import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * The families the rules left in 'other' (12 Dec).
 *
 * Measured on a 30,000-row random sample of the bucket (239,130 of 669,053 active rows), the branches above moved
 * 0.14% of it: 'other' is unclassified, not a near-miss pile. These five families were the largest unambiguous ones,
 * and their branches sit after every existing one, so they only run where the classifier was about to answer 'other'.
 *
 * Two things are pinned here. First, the rows these rules exist for. Second, the rows they must NOT take: a title
 * with no domain in it ("Manager", "Analyst", "General Manager") stays 'other', because a wrong category is worse
 * than an honest one - and "Personal Trainer" stays too, because the taxonomy has no wellness slug and inventing one
 * is the owner's decision, not a classifier's.
 */
describe("the other bucket's families now classify", () => {
  const cases: Array<[string, string]> = [
    // behavioral health and the social-care family
    ["Board Certified Behavior Analyst (BCBA)", "healthcare"],
    ["Registered Behavior Technician (RBT)", "healthcare"],
    // "Behavior Technician", not just "Behavioral": the first version wrote `behaviou?ral?`, whose `al?` means "a"
    // plus an optional "l", so it required the "al" and missed the far more common plain form. 4,814 rows in the
    // bucket are titled exactly that, and the fixture above passed because "RBT" and "registered behavior" also
    // matched the same branch - a fixture that proved the branch rather than the phrase.
    ["Behavior Technician", "healthcare"],
    ["ABA Behavior Technician in Brentwood, NY", "healthcare"],
    ["Direct Support Professional (DSP)", "healthcare"],
    ["Social Worker - Child Protection", "healthcare"],
    ["Speech Language Pathologist", "healthcare"],
    ["Auxiliaire de vie H/F", "healthcare"],
    ["Case Manager I", "healthcare"],
    // grocery and store crew
    ["Meat - Seafood Clerk", "retail"],
    ["In-Store Shopper", "retail"],
    ["BOH Team Member", "retail"],
    ["Shift Leader", "retail"],
    ["Bakery Clerk", "retail"],
    // field and maintenance trades
    ["Subaru Service Technician", "construction-trades"],
    ["Maintenance Supervisor", "construction-trades"],
    ["Concrete Superintendent", "construction-trades"],
    ["Commercial Roofing Technician", "construction-trades"],
    // travel and food service
    ["Global Travel Advisor", "hospitality"],
    ["Food Service Worker", "hospitality"],
    ["Freelance Bike Tour Guide", "hospitality"],
    // account management
    ["Territory Account Manager, Enterprise AV", "sales"],
    ["Future Territory Account Manager", "sales"],
  ];
  it.each(cases)("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });
});

describe("a title with no domain in it stays other", () => {
  it.each(["Manager", "Assistant Manager", "General Manager", "Analyst", "Senior Executive", "Team Lead", "General Application"])(
    "%s",
    (title) => {
      expect(detectCategory(title)).toBe("other");
    },
  );

  it("Personal Trainer stays other: there is no wellness category to put it in", () => {
    // 5,515 rows, the single biggest title in the bucket. Mapping it to retail or hospitality would be a guess, and a
    // new chip is the owner's call. When he makes it, this test changes with the taxonomy.
    expect(detectCategory("Personal Trainer")).toBe("other");
    expect(detectCategory("Certified Personal Trainer")).toBe("other");
  });

  it("a school superintendent is not a construction superintendent", () => {
    expect(detectCategory("School Superintendent")).not.toBe("construction-trades");
  });

  it("a cloud service technician is not a field service technician", () => {
    expect(detectCategory("Cloud Service Technician")).not.toBe("construction-trades");
  });
});

describe("no existing branch moves", () => {
  // The new branches are appended, so every title the classifier already had an answer for keeps it.
  it.each([
    ["Senior Software Engineer", "engineering"],
    ["DevOps Engineer", "devops"],
    ["Product Manager", "product"],
    ["Data Analyst", "data"],
    ["Registered Nurse", "healthcare"],
    ["Account Executive", "sales"],
    ["Warehouse Associate", "logistics"],
    ["Teacher", "education"],
    ["Chef de Partie", "hospitality"],
    ["Health Policy Design Lead", "design"],
  ])("%s -> %s", (title, expected) => {
    expect(detectCategory(title)).toBe(expected);
  });
});
