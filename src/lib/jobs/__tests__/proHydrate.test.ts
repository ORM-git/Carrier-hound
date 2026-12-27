import { describe, it, expect } from "vitest";
import { hydrateProPage } from "@/lib/jobs/proHydrate";

// Owner, 11 Dec: a Pro page came back with 19 cards where 25 rows were ranked, because hydration drops a row whose
// detail fetch misses and nothing refilled the page. Free never takes this path, so the paying account saw fewer jobs.
const row = (i: number) => ({ id: `r${i}` });
const ranked = Array.from({ length: 60 }, (_, i) => row(i));

describe("Pro page hydration", () => {
  it("refills the page from the pool when hydration misses rows", async () => {
    const pageRows = ranked.slice(0, 25);
    const missing = new Set(["r0", "r3", "r7", "r11", "r18", "r24"]);
    const hydrate = async (ids: string[]) =>
      new Map(ids.filter((id) => !missing.has(id)).map((id) => [id, { id, lean: true }]));

    const out = await hydrateProPage({ pageRows, refillRows: ranked.slice(25), hydrate, idOf: (r: any) => r.id });
    expect(out.rows.length).toBe(25);
    expect(out.dropped).toBe(6);
    expect(out.refilled).toBe(6);
    expect(out.rows.map((r) => r.id)).not.toContain("r0");
    expect(out.rows.slice(0, 3).map((r) => r.id)).toEqual(["r1", "r2", "r4"]);
    expect(out.rows.slice(-6).map((r) => r.id)).toEqual(["r25", "r26", "r27", "r28", "r29", "r30"]);
  });

  it("does not invent rows when the pool itself is short", async () => {
    const short = ranked.slice(0, 10);
    const hydrate = async (ids: string[]) => new Map(ids.map((id) => [id, { id, lean: true }]));
    const out = await hydrateProPage({ pageRows: short, refillRows: [], hydrate, idOf: (r: any) => r.id });
    expect(out.rows.length).toBe(10);
    expect(out.refilled).toBe(0);
  });

  it("keeps a full page untouched when hydration answers for every row", async () => {
    const pageRows = ranked.slice(0, 25);
    const hydrate = async (ids: string[]) => new Map(ids.map((id) => [id, { id, lean: true }]));
    const out = await hydrateProPage({ pageRows, refillRows: ranked.slice(25), hydrate, idOf: (r: any) => r.id });
    expect(out.rows.map((r: any) => r.id)).toEqual(pageRows.map((r) => r.id));
    expect(out.dropped).toBe(0);
    expect(out.refilled).toBe(0);
  });

  // Owner, 11 Dec review: page 2 refilled from the top of the ranked list, so a page-2 miss pulled in a page-1 row and
  // the count still looked right. The refill source is the rows AFTER the page, never the whole list.
  it("refills a page-2 miss from the rows after the page, never from page 1", async () => {
    const pageRows = ranked.slice(25, 50);
    const missing = new Set(["r30"]);
    const hydrate = async (ids: string[]) =>
      new Map(ids.filter((id) => !missing.has(id)).map((id) => [id, { id, lean: true }]));
    const out = await hydrateProPage({ pageRows, refillRows: ranked.slice(50), hydrate, idOf: (r: any) => r.id });
    const ids = out.rows.map((r: any) => r.id);
    expect(out.rows.length).toBe(25);
    expect(ids).not.toContain("r30");
    // Nothing from page 1.
    for (const early of ["r0", "r1", "r2"]) expect(ids).not.toContain(early);
    expect(ids).toContain("r50");
  });

  // Owner, 11 Dec review: tail rows are appended to the page but are not in the ranked pool, so they were neither kept
  // nor merged - a tail row that survived would render "Untitled Position" over "Verified Employer".
  it("keeps tail rows on the page and merges their card columns", async () => {
    const pageRows = [...ranked.slice(0, 25).map((r) => ({ ...r, title: `Job ${r.id}`, company: "Co" }))];
    const tailRows = ["t1", "t2", "t3"].map((id) => ({ id, title: `Tail ${id}`, company: "Tail Co", leanBase: true }));
    const all = [...pageRows, ...tailRows];
    const hydrate = async (ids: string[]) => new Map(ids.map((id) => [id, { id, lean: true, applyUrl: "https://x.test/a" }]));
    const out = await hydrateProPage({ pageRows: all, refillRows: [], hydrate, idOf: (r: any) => r.id });
    expect(out.rows.length).toBe(28);
    const tail = out.rows.filter((r: any) => String(r.id).startsWith("t"));
    expect(tail.length).toBe(3);
    // The card columns come from the row itself, not from the narrow detail fetch.
    for (const row of tail as any[]) {
      expect(row.title).toBe(`Tail ${row.id}`);
      expect(row.company).toBe("Tail Co");
    }
  });
});
