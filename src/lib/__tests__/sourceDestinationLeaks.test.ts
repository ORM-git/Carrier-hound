/** Fixture tests for scripts/analysis/source-destination-leaks.ts (row 37). Repo adapter fixtures + synthetic corpus; no network. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { adapterFixtureRows, DEFAULT_DENYLIST, opaqueSlug, scan, scanRow, type DestRow } from "../../../scripts/analysis/source-destination-leaks";

const ROOT = path.join(__dirname, "../../..");
const rows: Array<DestRow & { fixture_expect: string[] }> = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/analysis/fixtures/source-destination-corpus.json"), "utf8")).rows;
const labels = (r: DestRow) => scanRow(r, DEFAULT_DENYLIST).map((l) => `${l.field}:${l.kind}:${l.token}`).sort();

describe("row 37 source/destination separation", () => {
  it("each synthetic row reports exactly its labelled leaks", () => {
    for (const r of rows) expect(labels(r), r.id).toEqual([...r.fixture_expect].sort());
  });

  it("clean case, vendor-in-title case and URL-in-description case", () => {
    expect(labels(rows.find((r) => r.id === "clean")!)).toEqual([]);
    expect(labels(rows.find((r) => r.id === "vendor-in-title")!)).toEqual(["title:vendor_name:greenhouse"]);
    expect(labels(rows.find((r) => r.id === "url-in-description")!)).toContain("description:url_fragment:boards.greenhouse.io");
  });

  it("token matches only: substrings and ordinary words do not match", () => {
    expect(labels(rows.find((r) => r.id === "substring-not-token")!)).toEqual([]); // "Workdays", "Greenhouses"
    expect(labels(rows.find((r) => r.id === "clean")!)).toEqual([]); // "Join our team", "lever of impact"
  });

  it("a board slug counts only when opaque; a plain employer-name slug is not a leak", () => {
    expect(opaqueSlug("acme-labs-2")).toBe(true);
    expect(opaqueSlug("stripe")).toBe(false);
    expect(opaqueSlug(null)).toBe(false);
    expect(labels(rows.find((r) => r.id === "clean-plain-slug")!)).toEqual([]);
  });

  it("every finding carries the matched token, which really occurs in the field", () => {
    for (const r of rows) for (const l of scanRow(r, DEFAULT_DENYLIST)) expect(String(r[l.field]).toLowerCase()).toContain(l.token.toLowerCase().split(" ")[0]);
  });

  it("synthetic totals by field are stable", () => {
    const s = scan(rows, DEFAULT_DENYLIST);
    expect({ rowsWithLeak: s.rowsWithLeak, leaks: s.leaks.length, byField: s.byField }).toEqual({ rowsWithLeak: 5, leaks: 7, byField: { title: 1, company: 1, location: 1, description: 4 } });
  });

  it("the denylist is configurable and required", () => {
    const r = rows.find((x) => x.id === "clean")!;
    expect(scanRow(r, { version: "t", vendorNames: ["acme labs"], urlFragments: [] }).map((l) => l.field)).toEqual(["company"]);
    expect(() => scan(rows, {} as never)).toThrow(/denylist/);
  });
});

describe("raw adapter fixtures in scripts/fixtures", () => {
  it("maps 28 rows from greenhouse, python canary, lever and ashby and finds no leak", () => {
    const fx = adapterFixtureRows(ROOT);
    expect(fx.length).toBe(28);
    expect(new Set(fx.map((r) => r.source))).toEqual(new Set(["greenhouse", "lever", "ashby"]));
    expect(scan(fx, DEFAULT_DENYLIST)).toMatchObject({ rowsWithLeak: 0, byField: { title: 0, company: 0, location: 0, description: 0 } });
  });
});
