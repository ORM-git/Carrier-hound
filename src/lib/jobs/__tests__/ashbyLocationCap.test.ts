import { describe, expect, it } from "vitest";
import { capAshbyLocation, LOCATION_MAX_BYTES } from "../../../../scripts/adapters/ashby";

/**
 * Row: The Flex, 1 Jan 2027. Ashby's board listed 281 secondary locations on each of six postings, the adapter joined
 * every one of them into `location`, and the value came to 2,813 bytes. `jobs_active_match_covering_idx` includes
 * `location` in a btree whose tuple limit is 2,704 bytes, so the six inserts were refused with "index row size 2928
 * exceeds btree version 4 maximum 2704" - six real postings missing from the site, and the shard exiting non-zero over
 * a place list.
 *
 * The cap keeps the primary location and as many secondaries as fit inside LOCATION_MAX_BYTES. These tests pin the cap,
 * the order it keeps, and that it never splits a character or a place name.
 */

const bytes = (value: string) => new TextEncoder().encode(value).length;

/** The real shape of the failing rows: a short primary and a board-wide footprint as secondaries. */
const FLEX_SECONDARIES = [
  "Ottawa", "Vienna", "Czech Republic", "Italy", "Port of Spain", "Tallinn", "Panama City", "Asunción", "Belfast",
  "Canberra", "Liechtenstein", "Portland", "Australia", "Warsaw", "Salt Lake City", "Mexico City", "Brussels",
  "Copenhagen", "Helsinki", "Lisbon", "Madrid", "Oslo", "Stockholm", "Zurich", "Dublin", "Amsterdam", "Berlin",
];

describe("capAshbyLocation", () => {
  it("leaves an ordinary board exactly as the join produced it", () => {
    expect(capAshbyLocation("London", ["Paris", "Milan"])).toEqual({
      location: "London; Paris; Milan",
      keptSecondaries: 2,
      droppedSecondaries: 0,
    });
  });

  it("says Unspecified when the board carries no location at all", () => {
    expect(capAshbyLocation("", [])).toEqual({ location: "Unspecified", keptSecondaries: 0, droppedSecondaries: 0 });
  });

  it("caps the Flex shape: primary kept, secondaries kept in board order until the budget runs out", () => {
    const secondaries = Array.from({ length: 281 }, (_, i) => FLEX_SECONDARIES[i % FLEX_SECONDARIES.length] + ` ${i}`);
    const before = ["London", ...secondaries].join("; ");
    expect(bytes(before)).toBeGreaterThan(2704); // the value that made the insert fail

    const capped = capAshbyLocation("London", secondaries);
    expect(bytes(capped.location)).toBeLessThanOrEqual(LOCATION_MAX_BYTES);
    expect(capped.location.startsWith("London; ")).toBe(true);
    expect(capped.keptSecondaries).toBeGreaterThan(0);
    expect(capped.keptSecondaries + capped.droppedSecondaries).toBe(secondaries.length);
    // Kept in the order the board listed them, never reordered.
    expect(capped.location.split("; ").slice(1)).toEqual(secondaries.slice(0, capped.keptSecondaries));
  });

  it("never splits a character or a place name, including accented ones", () => {
    const primary = "BIOATLÁNTICA, S. DE R.L.";
    const secondaries = Array.from({ length: 60 }, (_, i) => `Asunción ${i} – Ñandú`);
    const capped = capAshbyLocation(primary, secondaries);
    expect(bytes(capped.location)).toBeLessThanOrEqual(LOCATION_MAX_BYTES);
    const parts = capped.location.split("; ");
    expect(parts[0]).toBe(primary);
    for (const part of parts) {
      expect(part).not.toMatch(/\uFFFD/);
      expect([primary, ...secondaries]).toContain(part);
    }
  });

  it("cuts a primary that is longer than the whole budget, and only then", () => {
    const longPrimary = "Remote".repeat(200);
    const capped = capAshbyLocation(longPrimary, ["Paris"]);
    expect(bytes(capped.location)).toBeLessThanOrEqual(LOCATION_MAX_BYTES);
    expect(longPrimary.startsWith(capped.location)).toBe(true);
    expect(capped.keptSecondaries).toBe(0);
    expect(capped.droppedSecondaries).toBe(1);
  });

  it("is never over the btree limit the covering index enforces", () => {
    const worst = capAshbyLocation("X".repeat(400), Array.from({ length: 500 }, (_, i) => `Place ${i}`));
    expect(bytes(worst.location)).toBeLessThanOrEqual(LOCATION_MAX_BYTES);
    expect(bytes(worst.location)).toBeLessThan(2704);
  });
});
