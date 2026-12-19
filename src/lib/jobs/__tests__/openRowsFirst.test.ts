// Owner, 19 Dec 2026: "starting ka 5 blur nhi hona chyiye uska sara details dikhana chyiye". The route opens the first
// five of page one; the page then sorts the merged multi-page list, caps it per company and orders it by category, and a
// restored Back snapshot carries the masks it was saved with. Measured on a467bcb5: a 75-row list put three masked rows
// above the open five while the same reader's 25-row list put them first. These pin the invariant that fixes it - open
// rows first, and only ever a reorder.
import fs from "node:fs";
import path from "node:path";
import { openRowIdsForPage } from "../openRows";
import { describe, expect, it } from "vitest";
import { openRowsFirst } from "@/lib/jobs/openRows";

/** The row shape the helper accepts: an id plus the optional mask flag LiveJob carries (`boolean | null`). Annotated
 * rather than inferred, because a mixed literal - a lean row beside an open one - makes T collapse to the constraint
 * and the return type loses `id`. That is the type error CI caught twice while a local tsc said the file was clean. */
type Row = { id: string; comp_masked?: boolean | null };
const open = (id: string): Row => ({ id, comp_masked: false });
const masked = (id: string): Row => ({ id, comp_masked: true });

describe("open rows are the first rows a reader sees", () => {
  it("lifts the open rows above the masked ones, which is the shape that was measured", () => {
    const rows = [masked("a"), masked("b"), masked("c"), open("d"), open("e"), masked("f")];
    expect(openRowsFirst(rows).map((r) => r.id)).toEqual(["d", "e", "a", "b", "c", "f"]);
  });

  it("keeps the order each group already had", () => {
    const rows = [masked("m1"), open("o1"), masked("m2"), open("o2"), masked("m3"), open("o3")];
    expect(openRowsFirst(rows).map((r) => r.id)).toEqual(["o1", "o2", "o3", "m1", "m2", "m3"]);
  });

  it("does not touch a list that has nothing to move, and does not copy it", () => {
    const allOpen = [open("a"), open("b")];
    const allMasked = [masked("a"), masked("b")];
    expect(openRowsFirst(allOpen)).toBe(allOpen);
    expect(openRowsFirst(allMasked)).toBe(allMasked);
    expect(openRowsFirst([])).toEqual([]);
  });

  // Main, 19 Dec 2026: the six cases above all pass if the helper ever turns a masked row open, so the invariant that
  // matters most - this only ever reorders, it never unmasks - rested on the code and not on a test. Getting it wrong
  // is the paywall leak, not a cosmetic ordering bug.
  it("never unmasks a row, in either direction", () => {
    const allMasked = [masked("a"), masked("b"), masked("c")];
    const out = openRowsFirst(allMasked);
    expect(out).toBe(allMasked);
    expect(out.every((r) => r.comp_masked === true)).toBe(true);

    // The all-masked list cannot catch a helper that flips rows open on the way through: with nothing open the helper
    // returns early. A mixed list is the shape where the loop actually runs, so this is the half that bites.
    const mixed = [masked("m1"), open("o1"), masked("m2")];
    const maskById = new Map(mixed.map((r) => [r.id, r.comp_masked]));
    const reordered = openRowsFirst(mixed);
    expect(reordered.map((r) => r.id)).toEqual(["o1", "m1", "m2"]);
    for (const row of reordered) expect(row.comp_masked).toBe(maskById.get(row.id));
  });

  it("reorders without mutating the list it was given", () => {
    const rows = [masked("a"), open("b")];
    const before = rows.map((r) => r.id);
    openRowsFirst(rows);
    expect(rows.map((r) => r.id)).toEqual(before);
  });

  it("treats a row with no comp_masked field as masked, because the server only opens a row it said it opened", () => {
    const rows: Row[] = [{ id: "lean" }, open("opened")];
    expect(openRowsFirst(rows).map((r) => r.id)).toEqual(["opened", "lean"]);
  });

  // A helper nobody calls fixes nothing, and this one has to run AFTER every other ordering to mean anything. Asserted
  // on the source because the alternative is a full page render for a property that is about call order.
  it("is applied in the jobs page after the category ordering, as the last step before the list is returned", () => {
    const page = fs.readFileSync(path.join(__dirname, "..", "..", "..", "app", "jobs", "page.tsx"), "utf8");
    const categoryAt = page.indexOf("result = orderByExactCategory(result, selectedCategory);");
    const openAt = page.indexOf("result = openRowsFirst(result);");
    const returnAt = page.indexOf("return result;", categoryAt);
    expect(categoryAt).toBeGreaterThan(-1);
    expect(openAt).toBeGreaterThan(categoryAt);
    expect(returnAt).toBeGreaterThan(openAt);
  });
});

describe("the five open rows are five distinct roles (owner, 19 Dec, via main)", () => {
  const rows = [
    { id: "a", role: "insightec/clinical application specialist" },
    { id: "b", role: "insightec/clinical application specialist" }, // same role as a: one card, not two
    { id: "c", role: "ramp/field and events marketing manager" },
    { id: "d", role: "ace/verkoopmedewerker" },
    { id: "e", role: "onezero/techops manager" },
    { id: "f", role: "insightec/clinical application specialist" }, // a third row of that role, further down
    { id: "g", role: "other/engineer" },
  ];
  const roleKey = (row: { role: string }) => row.role;

  it("without a role key the second row of a role spends one of the five", () => {
    expect(openRowIdsForPage(rows, { enabled: true, page: 1 })).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("with a role key the five are the first row of five different roles", () => {
    expect(openRowIdsForPage(rows, { enabled: true, page: 1, roleKey })).toEqual(["a", "c", "d", "e", "g"]);
  });

  it("a page that cannot fill five roles opens what it has", () => {
    expect(openRowIdsForPage(rows.slice(0, 2), { enabled: true, page: 1, roleKey })).toEqual(["a"]);
  });

  it("page two and a disabled gate still open nothing", () => {
    expect(openRowIdsForPage(rows, { enabled: true, page: 2, roleKey })).toEqual([]);
    expect(openRowIdsForPage(rows, { enabled: false, page: 1, roleKey })).toEqual([]);
  });
});
