import { describe, it, expect } from "vitest";
import { draftFromPreferences, preferencesFromDraft, normalizeCity, groupCounts } from "../model";

const prefs = (o: Record<string, unknown> = {}) =>
  ({
    roles: [],
    categories: [],
    employmentTypes: [],
    locations: [],
    remotePreference: "any",
    dailyDigestOptIn: false,
    onboardingCompleted: true,
    updatedAt: "2026-12-12T00:00:00.000Z",
    ...o,
  }) as never;

describe("saved city (Preferences Location section)", () => {
  it("round-trips through the draft", () => {
    const d = draftFromPreferences(prefs({ city: "Pune" }));
    expect(d.city).toBe("Pune");
    expect(preferencesFromDraft(prefs(), d).city).toBe("Pune");
  });

  it("writes the city only when it changed, so an untouched save never names the column", () => {
    // No saved city and none typed: the column is not part of the write at all, so a schema without it still saves.
    const bare = prefs();
    expect("city" in preferencesFromDraft(bare, draftFromPreferences(bare))).toBe(false);
    // A saved city carried through an unrelated edit stays as it was.
    const committed = prefs({ city: "Pune" });
    expect(preferencesFromDraft(committed, draftFromPreferences(committed)).city).toBe("Pune");
    // Clearing it is a real write, not a no-op.
    expect(preferencesFromDraft(committed, { ...draftFromPreferences(committed), city: "" }).city).toBe("");
  });

  it("normalizes what the query can use: no LIKE wildcards, collapsed, capped", () => {
    expect(normalizeCity("  %pune_  ")).toBe("pune");
    expect(normalizeCity("New   Delhi")).toBe("New Delhi");
    expect(normalizeCity("x".repeat(120)).length).toBe(80);
    expect(normalizeCity(undefined)).toBe("");
  });

  it("counts the city as one Location value", () => {
    const d = draftFromPreferences(prefs({ countryCode: "IN", city: "Pune" }));
    // Country (India) + city = 2 Location values.
    expect(groupCounts(d, true, true).basic).toBe(2);
  });
});
