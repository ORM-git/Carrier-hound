import { describe, expect, it } from "vitest";
import { oracleLocations } from "../../../../scripts/adapters/oracle";
import nokia from "../../../../scripts/adapters/fixtures/oracle-nokia-cx1-technical-writer.json";
import texasInstruments from "../../../../scripts/adapters/fixtures/oracle-texas-instruments-cx-page1.json";

type Req = { Title?: string; PrimaryLocation?: string; workLocation?: { TownOrCity?: string | null }[] };

function requisitions(fixture: unknown): Req[] {
  const items = (fixture as { items?: { requisitionList?: Req[] }[] }).items ?? [];
  return items.flatMap((item) => item.requisitionList ?? []);
}

describe("oracleLocations", () => {
  it("keeps the city when PrimaryLocation is country-only and workLocation names the town", () => {
    // Live Nokia CX_1 response, 2026-12-13: PrimaryLocation "India", workLocation[0].TownOrCity "Bangalore".
    const writers = requisitions(nokia).filter((r) => (r.Title ?? "").includes("Technical Writer - NSP"));
    expect(writers.length).toBeGreaterThan(0);
    for (const req of writers) {
      expect(oracleLocations(req)).toContain("Bangalore, India");
    }
  });

  it("leaves a city-level PrimaryLocation untouched", () => {
    // Texas Instruments publishes "Bengaluru, Karnataka, India" and TownOrCity "Bengaluru".
    const india = requisitions(texasInstruments).filter((r) => (r.PrimaryLocation ?? "").includes("India"));
    expect(india.length).toBeGreaterThan(0);
    for (const req of india) {
      expect(oracleLocations(req)).toEqual([req.PrimaryLocation]);
    }
  });

  it("falls back to the country when there is no workLocation town", () => {
    expect(oracleLocations({ PrimaryLocation: "India" })).toEqual(["India"]);
  });

  it("keeps secondary locations alongside the town", () => {
    const locs = oracleLocations({
      PrimaryLocation: "India",
      workLocation: [{ TownOrCity: "Pune" }],
      secondaryLocations: [{ Name: "Mumbai, Maharashtra, India" }],
    } as never);
    expect(locs).toEqual(["Pune, India", "Mumbai, Maharashtra, India"]);
  });
});
