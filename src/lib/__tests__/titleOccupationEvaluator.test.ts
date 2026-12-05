/** Fixture tests for scripts/analysis/title-occupation-evaluator.ts (row 24). Repo fixture titles + synthetic corpus. */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { coverageOf, evaluateTitle, fixtureTitles, loadMap, type OccupationMap } from "../../../scripts/analysis/title-occupation-evaluator";

const ROOT = path.join(__dirname, "../../..");
const map = loadMap();
const cases: Array<{ title: string; core: string | null; code: string | null }> = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/analysis/fixtures/title-occupation-corpus.json"), "utf8")).cases;
const ev = (t: unknown) => evaluateTitle(t, map);

describe("row 24 title normalization + occupation code", () => {
  it("every synthetic case gets its expected core title and code", () => {
    for (const c of cases) {
      const r = ev(c.title);
      expect(r.coreTitle, c.title).toBe(c.core);
      expect(r.occupation?.code ?? null, c.title).toBe(c.code);
    }
  });

  it("seniority-strip case", () => {
    expect(ev("Sr. Backend Engineer II")).toMatchObject({ coreTitle: "backend engineer", stripped: { seniority: ["sr", "ii"] }, occupation: { code: "15-1252", system: "SOC-2018", validated: false } });
    expect(ev("Lead").coreTitle).toBe("lead"); // a lone seniority word is the whole title: never stripped to nothing
  });

  it("location-suffix case: only a trailing segment made of known location terms", () => {
    expect(ev("QA Engineer, Berlin")).toMatchObject({ coreTitle: "qa engineer", stripped: { location: "Berlin" } });
    expect(ev("Data Scientist | Germany / France")).toMatchObject({ coreTitle: "data scientist", stripped: { location: "Germany / France" } });
    expect(ev("Engineer - Payments").stripped.location).toBeNull(); // not a location: kept
    expect(ev("Remote Canada Engineer")).toMatchObject({ coreTitle: "remote canada engineer", stripped: { location: null } }); // no separator: not guessed
  });

  it("bracketed-noise case", () => {
    expect(ev("Backend Engineer (m/w/d) [Req #4411]")).toMatchObject({ coreTitle: "backend engineer", stripped: { brackets: ["m/w/d", "Req #4411"] } });
  });

  it("unmapped case: null code with a reason", () => {
    expect(ev("Product Manager")).toMatchObject({ coreTitle: "product manager", occupation: null, reason: 'core title "product manager" is not in row24-title-occupation-map-v1' });
    expect(ev("   ")).toMatchObject({ coreTitle: null, occupation: null, reason: "no title stated" });
  });

  it("synthetic coverage counts are stable", () => {
    expect(coverageOf(cases.map((c) => ev(c.title)))).toEqual({ titles: 10, changedByNormalization: 6, bracketsStripped: 1, locationStripped: 3, seniorityStripped: 2, mapped: 6, unmapped: 4 });
  });
});

describe("honesty rule + mutation guards", () => {
  it("only codes the table defines can be emitted, always unvalidated", () => {
    const defined = new Set(map.occupations.map((o) => o.code));
    for (const t of [...cases.map((c) => c.title), ...fixtureTitles(ROOT)]) {
      const o = ev(t).occupation;
      if (o) { expect(defined.has(o.code)).toBe(true); expect(o.validated).toBe(false); }
    }
  });

  it("no near-match inference: a title outside the table stays null even when it shares words", () => {
    for (const t of ["Senior Payments Engineer", "Machine Learning Research Scientist", "Data Engineering Lead", "Software"]) expect(ev(t).occupation, t).toBeNull();
  });

  it("an empty table maps nothing (no built-in fallback code)", () => {
    const emptyMap: OccupationMap = { ...map, occupations: [] };
    expect(evaluateTitle("Software Engineer", emptyMap)).toMatchObject({ occupation: null, reason: expect.stringContaining("not in") });
  });

  it("non-string titles and a missing table are refused, not defaulted", () => {
    for (const t of [null, undefined, 42, {}]) expect(ev(t)).toMatchObject({ coreTitle: null, occupation: null, reason: "no title stated" });
    expect(() => evaluateTitle("Software Engineer", undefined as never)).toThrow(/map is required/);
  });
});

describe("raw adapter fixture titles in scripts/fixtures", () => {
  it("28 titles: 2 seniority strips, 3 mapped, 25 unmapped (canary titles carry location prefixes, which are not stripped)", () => {
    const titles = fixtureTitles(ROOT);
    expect(coverageOf(titles.map(ev))).toEqual({ titles: 28, changedByNormalization: 2, bracketsStripped: 0, locationStripped: 0, seniorityStripped: 2, mapped: 3, unmapped: 25 });
  });
});
