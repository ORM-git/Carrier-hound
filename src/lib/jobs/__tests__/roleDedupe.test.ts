import { describe, expect, it } from "vitest";
import { collapseDuplicateRoles, roleKeyFor } from "@/lib/jobs/roleDedupe";

/**
 * Row: the list repeated a posting. Live on d1ff6df167c3 at 07:38 IST, /api/jobs/recommended page 1 served three rows
 * for one role - eeba72cf, ed112402, 8ffbabac - identical in every field the payload carries except the id. These are
 * those rows, with the fields the collapse reads.
 */
const threeCopies = [
  { id: "eeba72cf-d89e-45ca-a568-626f242663cd", company: "Verified Employer", title: "Product Manager* – Artificial Intelligence", location: "Unspecified", comp_masked: true, directSource: true, description: "..." },
  { id: "ed112402-7043-40e2-93cb-d1c8f39e7571", company: "Verified Employer", title: "Product Manager* – Artificial Intelligence", location: "Unspecified", comp_masked: true, directSource: true, description: "..." },
  { id: "8ffbabac-4315-4601-a5be-12ac359cd5af", company: "Verified Employer", title: "Product Manager* – Artificial Intelligence", location: "Unspecified", comp_masked: true, directSource: true, description: "..." },
];

describe("one card per role", () => {
  it("collapses the three copies of one role that the live feed served to a single row", () => {
    const collapsed = collapseDuplicateRoles(threeCopies);
    expect(collapsed).toHaveLength(1);
    expect(threeCopies.map((row) => row.id)).toContain(collapsed[0].id);
  });

  it("keeps two genuine roles with the same title in two cities", () => {
    // The failure that matters more than a duplicate slipping through: the migration's role key carries the location
    // for exactly this. A key without it would answer one row here.
    const rows = [
      { id: "a", company: "Acme", title: "Product Manager", location: "Bengaluru", comp_masked: true },
      { id: "b", company: "Acme", title: "Product Manager", location: "Pune", comp_masked: true },
    ];
    expect(collapseDuplicateRoles(rows)).toHaveLength(2);
    expect(roleKeyFor(rows[0])).not.toBe(roleKeyFor(rows[1]));
  });

  it("keeps the row the reader can already see, not the first one served", () => {
    const rows = [
      { id: "masked-first", company: "Acme", title: "Designer", location: "Pune", comp_masked: true },
      { id: "open-second", company: "Acme", title: "Designer", location: "Pune", comp_masked: false },
    ];
    const collapsed = collapseDuplicateRoles(rows);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0].id).toBe("open-second");
  });

  it("prefers a direct source, then a description, when neither row is open", () => {
    const rows = [
      { id: "board", company: "Acme", title: "Designer", location: "Pune", comp_masked: true, directSource: false, description: "" },
      { id: "direct", company: "Acme", title: "Designer", location: "Pune", comp_masked: true, directSource: true, description: "" },
      { id: "described", company: "Acme", title: "Designer", location: "Pune", comp_masked: true, directSource: false, description: "A role" },
    ];
    expect(collapseDuplicateRoles(rows)[0].id).toBe("direct");
    expect(collapseDuplicateRoles([rows[0], rows[2]])[0].id).toBe("described");
  });

  it("serves the same role set whatever order the page arrives in, which is what lets the two paths agree", () => {
    // The recommended route and the search route collapse their own page before either builds a payload. Order is the
    // one thing they do not share, so the property that makes them agree is that the collapsed set does not depend on it.
    const rows = [...threeCopies, { id: "bengaluru", company: "Verified Employer", title: "Product Manager* – Artificial Intelligence", location: "Bengaluru", comp_masked: true }];
    const keys = (list: typeof rows) => collapseDuplicateRoles(list).map((row) => roleKeyFor(row)).sort();
    expect(keys(rows)).toEqual(keys([...rows].reverse()));
    expect(keys(rows)).toHaveLength(2);
  });

  it("takes the migration's key shape, with an empty location as unspecified", () => {
    // public.jobs_role_key is company::title::location with a NULL location read as 'unspecified'. Same shape here, so
    // the audit view and this collapse cannot disagree about what one role is.
    expect(roleKeyFor({ company: "Acme Inc.", title: "Sr. Engineer (Remote)", location: null })).toBe("acme-inc::sr-engineer-remote::unspecified");
    expect(roleKeyFor({ company: "Acme Inc.", title: "Sr. Engineer (Remote)", location: "  " })).toBe("acme-inc::sr-engineer-remote::unspecified");
    expect(roleKeyFor({ company: "Acme Inc.", title: "Sr. Engineer (Remote)", location: "New Delhi" })).toBe("acme-inc::sr-engineer-remote::new-delhi");
  });
});
