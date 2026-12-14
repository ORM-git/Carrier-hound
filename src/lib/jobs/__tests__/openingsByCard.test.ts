import { describe, expect, it } from "vitest";
import { cardKey, openingsByCard, type ListableJob } from "../openingsByCard";

const base: ListableJob = {
  id: "a",
  company: "Bosch Group",
  companyGroupId: "grp-bosch",
  title: "Senior Backend Engineer",
  location: "Bengaluru, IN",
  country: "IN",
};

describe("a card's openings count", () => {
  it("counts every requisition behind one card, whatever else differs", () => {
    const rows: ListableJob[] = [
      { ...base, id: "a", location: "Bengaluru, IN" },
      { ...base, id: "b", location: "Hyderabad, IN" },
      { ...base, id: "c", location: "Remote", country: "US" },
    ];
    const out = openingsByCard(rows);
    expect(out.get("a")).toMatchObject({ cardId: "a", count: 3, locations: ["Bengaluru, IN", "Hyderabad, IN", "Remote"] });
    expect(out.get("a")?.rows.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("dedupes locations and keeps first-seen order", () => {
    const rows: ListableJob[] = [
      { ...base, id: "a", location: "Bengaluru, IN" },
      { ...base, id: "b", location: "Bengaluru, IN " },
      { ...base, id: "c", location: "Hyderabad, IN" },
    ];
    expect(openingsByCard(rows).get("a")?.locations).toEqual(["Bengaluru, IN", "Hyderabad, IN"]);
  });

  it("says nothing extra for a single requisition", () => {
    const out = openingsByCard([{ ...base, id: "a" }]);
    expect(out.get("a")).toMatchObject({ cardId: "a", count: 1, locations: ["Bengaluru, IN"] });
  });

  it("never counts two employers' rows as one card", () => {
    const rows: ListableJob[] = [
      { ...base, id: "a" },
      { ...base, id: "b", company: "Siemens", companyGroupId: "grp-siemens", country: "DE" },
    ];
    const out = openingsByCard(rows);
    expect(out.get("a")?.count).toBe(1);
    expect(out.get("b")?.count).toBe(1);
  });

  it("keys the card on its first row in feed order", () => {
    const rows: ListableJob[] = [
      { ...base, id: "x", company: "Other", companyGroupId: "grp-x", title: "Designer" },
      { ...base, id: "a" },
      { ...base, id: "b", location: "Hyderabad, IN" },
    ];
    const out = openingsByCard(rows);
    expect([...out.keys()]).toEqual(["x", "a"]);
    expect(out.get("a")?.count).toBe(2);
  });

  it("falls back to the company name when the payload carries no company group", () => {
    expect(cardKey({ id: "a", company: "Bosch Group", title: "Senior Backend Engineer" })).toBe(
      cardKey({ id: "b", company: " bosch  group ", title: "senior backend engineer" }),
    );
  });
});

describe("a masked payload never groups two employers together", () => {
  it("keeps a row with no company group and a masked name on its own card", () => {
    const rows: ListableJob[] = [
      { id: "a", company: "Verified Employer", title: "Senior Backend Engineer", location: "Bengaluru, IN" },
      { id: "b", company: "Verified Employer", title: "Senior Backend Engineer", location: "Hyderabad, IN" },
    ];
    const out = openingsByCard(rows);
    expect(out.get("a")?.count).toBe(1);
    expect(out.get("b")?.count).toBe(1);
  });

  it("still groups by company group id when the name is masked", () => {
    const rows: ListableJob[] = [
      { id: "a", company: "Verified Employer", companyGroupId: "grp-bosch", title: "Senior Backend Engineer" },
      { id: "b", company: "Verified Employer", companyGroupId: "grp-bosch", title: "Senior Backend Engineer" },
    ];
    expect(openingsByCard(rows).get("a")?.count).toBe(2);
  });
});
