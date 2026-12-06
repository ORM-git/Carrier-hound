import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { gaps, isCovered, MATRIX, parseMatrix, PROPOSED_MIN_LIVE_JOBS, surfaces, table } from "../../../scripts/check-country-options";
import known from "../../../scripts/fixtures/country-options-known-gaps.json";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";

// Row 13 CI check: every country the UI offers vs the covered list. Today's gaps are pinned; any change fails.
const covered = parseMatrix(readFileSync(MATRIX, "utf8"));
const surf = surfaces();

describe("row 13: country options vs covered inventory", () => {
  it("no new and no silently fixed mismatch (gaps equal the pinned list)", () => {
    const now = gaps(surf, covered);
    const added = now.filter((g) => !known.gaps.includes(g));
    const removed = known.gaps.filter((g) => !now.includes(g));
    if (added.length || removed.length) {
      throw new Error(`country options drifted from the pinned gaps.\nNEW: ${added.join(", ") || "none"}\nGONE: ${removed.join(", ") || "none"}\n\n${table(surf, covered)}`);
    }
  });
  it("prints the table: country, offered, covered, last known job count source", () => {
    const t = table(surf, covered);
    expect(t.split("\n")[0]).toBe(`| Country | Name | Offered on | Covered (>= ${PROPOSED_MIN_LIVE_JOBS} live, PROPOSED) | Last known job count source |`);
    expect(t).toMatch(/\| US \| United States \| .*filters dropdown.* \| yes \(13194 live\) \| docs\/country-coverage-matrix\.md owner export/);
    console.log(t);
  });
});

describe("row 13: the inputs are what the UI really uses (pins)", () => {
  it("matrix parses (US live 13194; > 50 coded rows)", () => {
    expect(covered.get("US")?.liveJobs).toBe(13194);
    expect(covered.size).toBeGreaterThan(50);
  });
  it("each full surface renders SUPPORTED_COUNTRIES; the onboarding picker adds the whole dictionary", () => {
    for (const f of ["src/components/jobs/JobFilterBar.tsx", "src/components/jobs/PreferencesSheet.tsx"]) expect(readFileSync(f, "utf8")).toContain("{SUPPORTED_COUNTRIES.map((c) => (");
    expect(readFileSync("src/components/jobs/PhoneVideoFilters.tsx", "utf8")).toContain("SUPPORTED_COUNTRIES.map((c) => [c.code, c.name])");
    const modal = readFileSync("src/components/onboarding/CountryPickerModal.tsx", "utf8");
    expect(modal).toContain("for (const item of SUPPORTED_COUNTRIES)");
    expect(modal).toContain("for (const [code, name] of Object.entries(COUNTRY_CODE_TO_NAME))");
  });
  it("drawer pills and popular row are parsed from source", () => {
    expect(surf.find((s) => s.id === "filters drawer pills")!.codes).toEqual(["US", "GB", "CA", "DE", "IN"]);
    expect(surf.find((s) => s.id === "onboarding popular row")!.codes).toEqual(["IN", "US", "GB", "CA", "DE", "AU", "SG", "FR", "AE", "NL"]);
  });
});

describe("row 13: owner SQL", () => {
  const sql = readFileSync("docs/proposed/row13_country_live_counts.READONLY.sql", "utf8");
  it("is SELECT-only", () => expect(sql.replace(/--.*$/gm, "")).not.toMatch(/\b(insert|update|delete|create|alter|drop|truncate|grant)\b/i));
  it("offered VALUES list equals SUPPORTED_COUNTRIES and the threshold equals PROPOSED_MIN_LIVE_JOBS", () => {
    const values = Array.from(/VALUES\n([\s\S]*?)\),\nlive AS/.exec(sql)![1].matchAll(/'([A-Z]{2})'/g), (m) => m[1]);
    expect(values).toEqual(SUPPORTED_COUNTRIES.map((c) => c.code).filter(Boolean));
    expect(sql).toContain(`>= ${PROPOSED_MIN_LIVE_JOBS} AS meets_proposed_threshold`);
    expect(sql).toContain(`PROPOSED THRESHOLD: ${PROPOSED_MIN_LIVE_JOBS} live jobs`);
  });
});

describe("row 13: mutation tests", () => {
  const add = (id: string, code: string) => surf.map((s) => (s.id === id ? { ...s, codes: [...s.codes, code] } : s));
  const drop = (id: string, code: string) => surf.map((s) => (s.id === id ? { ...s, codes: s.codes.filter((c) => c !== code) } : s));
  it("offering a country with no live row is caught", () => {
    expect(gaps(add("filters drawer pills", "ZZ"), covered)).toContain("filters drawer pills|offered-not-covered|ZZ");
  });
  it("dropping a covered country from a full picker is caught", () => {
    expect(gaps(drop("filters dropdown", "FR"), covered)).toContain("filters dropdown|covered-not-offered|FR");
  });
  it("a missing matrix row is never treated as covered (no fabricated default)", () => {
    expect(isCovered(undefined)).toBe(false);
    expect(isCovered({ code: "X", liveJobs: PROPOSED_MIN_LIVE_JOBS - 1, freshest: "" })).toBe(false);
    expect(isCovered({ code: "X", liveJobs: PROPOSED_MIN_LIVE_JOBS, freshest: "" })).toBe(true);
  });
});
