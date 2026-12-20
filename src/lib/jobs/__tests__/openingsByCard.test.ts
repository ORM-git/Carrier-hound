import { describe, expect, it } from "vitest";
import { cardKey, listedCardRows, openingsByCard, type ListableJob } from "../openingsByCard";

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

describe("the fold carries an opened row through (owner, 19 Dec, via main)", () => {
  // One shared fixture type for every row in this block. Without it each array infers its own union of "masked row
  // without salary" and "open row with salary", and the type check fails on the first property that only one member
  // has (keeper, 19 Dec: "Property 'salary' does not exist").
  type FoldRow = ListableJob & {
    comp_masked?: boolean | null;
    postedAt?: string | null;
    date?: string | null;
    salary?: string | null;
    applyUrl?: string | null;
    description?: string | null;
  };
  const base: FoldRow = {
    id: "base",
    company: "Insightec",
    companyGroupId: "grp-insightec",
    title: "Clinical Application Specialist",
    country: "ES",
    postedAt: "2026-12-19T09:48:08Z",
    comp_masked: true,
  };

  it("a group whose first row is masked and whose second row is open renders ONE card, and that card is open", () => {
    const rows: FoldRow[] = [
      { ...base, id: "newer-masked", postedAt: "2026-12-19T09:48:08Z" },
      { ...base, id: "older-open", postedAt: "2026-12-19T09:43:26Z", comp_masked: false, company: "Insightec", salary: "EUR 60k" },
    ];
    const { jobs } = listedCardRows(rows);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].comp_masked).toBe(false);
    expect(jobs[0].company).toBe("Insightec");
    expect(jobs[0].salary).toBe("EUR 60k");
  });

  it("draws one card when the same row is handed in twice", () => {
    // Live, 20 Dec 2026, degraded read: two cards at the top of the page were the same posting on every visible field,
    // because the route appended a row the page already held. Masked rows never fold (a masked company identifies
    // nobody), so the same id twice was two identical cards. The id is the identity: one row, one card.
    const rows: FoldRow[] = [
      { ...base, id: "dup", postedAt: "2026-12-19T09:48:08Z" },
      { ...base, id: "dup", postedAt: "2026-12-19T09:48:08Z" },
      { ...base, id: "other", title: "Something Else", postedAt: "2026-12-19T09:00:00Z" },
    ];
    const { jobs } = listedCardRows(rows);
    expect(jobs.map((j) => j.id)).toEqual(["dup", "other"]);
  });

  it("keeps the group's position and its newest posted date, not the open row's", () => {
    const rows: FoldRow[] = [
      { ...base, id: "first-in-feed", postedAt: "2026-12-19T09:48:08Z", date: "1h ago" },
      { ...base, id: "second-open", postedAt: "2026-12-19T09:43:26Z", date: "1h ago", comp_masked: false },
      { ...base, id: "other-role", title: "Something Else", companyGroupId: "grp-other", postedAt: "2026-12-19T09:00:00Z" },
    ];
    const { jobs } = listedCardRows(rows);
    // The card is still the group's first row, so it sits where that row sat in the feed.
    expect(jobs.map((j) => j.id)).toEqual(["first-in-feed", "other-role"]);
    expect(jobs[0].postedAt).toBe("2026-12-19T09:48:08Z");
  });

  it("does not copy the apply link or the description onto the card", () => {
    const rows: FoldRow[] = [
      { ...base, id: "masked", postedAt: "2026-12-19T09:48:08Z" },
      { ...base, id: "open", postedAt: "2026-12-19T09:43:26Z", comp_masked: false, applyUrl: "https://secret.example/apply", description: "BODY" },
    ];
    const { jobs } = listedCardRows(rows);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].applyUrl ?? "").toBe("");
    expect(jobs[0].description ?? "").toBe("");
  });

  it("a group with no open row is unchanged: one card, still masked", () => {
    const rows: FoldRow[] = [
      { ...base, id: "a", postedAt: "2026-12-19T09:48:08Z" },
      { ...base, id: "b", postedAt: "2026-12-19T09:43:26Z" },
    ];
    const { jobs } = listedCardRows(rows);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].comp_masked).toBe(true);
  });
});
