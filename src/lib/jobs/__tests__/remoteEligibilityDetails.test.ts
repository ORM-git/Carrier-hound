import { describe, expect, it } from "vitest";
import { extractRemoteEligibilityDetails as extract, extractorVersion, type RemoteEligibilityDetails } from "../remoteEligibilityDetails";

const codes = (r: RemoteEligibilityDetails) => r.allowedCountries.map((c) => c.code);
const nothing = (r: RemoteEligibilityDetails) => {
  expect(r.scope).toBe("unknown");
  expect([r.allowedCountries, r.worldwide, r.timezones, r.conflicts]).toEqual([[], [], [], []]);
};

describe("extractRemoteEligibilityDetails (offline, unwired)", () => {
  it("extracts a country from a remote location label, with provenance", () => {
    const r = extract({ location: "Remote - United States" });
    expect(r.extractorVersion).toBe(extractorVersion);
    expect(r.scope).toBe("countries");
    expect(r.allowedCountries).toEqual([
      { code: "US", evidence: { sourceField: "location", sourceText: "Remote - United States", matched: "United States", rule: "location_remote_label" } },
    ]);
  });

  it("extracts exactly the countries named, from location and from an eligibility sentence", () => {
    expect(codes(extract({ location: "Remote (US or Canada)" }))).toEqual(["US", "CA"]);
    const r = extract({ description: "We build tools. Candidates must be based in the U.S. or Canada." });
    expect(codes(r)).toEqual(["US", "CA"]);
    expect(r.allowedCountries[0].evidence).toEqual({ sourceField: "description", sourceText: "Candidates must be based in the U.S. or Canada.", matched: "U.S.", rule: "description_eligibility_statement" });
  });

  it("sets worldwide scope from explicit wording without expanding it into a country list", () => {
    for (const input of [{ location: "Remote - Worldwide" }, { location: "Anywhere" }, { description: "This role is fully remote and open to candidates worldwide." }, { description: "You can work from anywhere." }]) {
      const r = extract(input);
      expect(r.scope, JSON.stringify(input)).toBe("worldwide");
      expect(r.allowedCountries).toEqual([]);
      expect(r.worldwide).toHaveLength(1);
    }
    expect(extract({ location: "Remote - Worldwide" }).worldwide[0]).toEqual({ sourceField: "location", sourceText: "Remote - Worldwide", matched: "Worldwide", rule: "location_remote_label" });
  });

  it("keeps bare Remote unknown, not worldwide", () => {
    for (const input of [{ location: "Remote" }, { location: "Remote", description: "" }, { location: null, description: null }, {}]) nothing(extract(input));
    expect(extract({ location: "Remote" }).ambiguous).toEqual([]);
  });

  it("keeps a region-only phrase ambiguous and never expands it", () => {
    const r = extract({ location: "Remote - EMEA" });
    nothing(r);
    expect(r.ambiguous).toEqual([{ reason: "region", evidence: { sourceField: "location", sourceText: "Remote - EMEA", matched: "EMEA", rule: "location_remote_label" } }]);
    // Countries named next to the region are taken; the region itself is still only evidence.
    const named = extract({ location: "Remote - Europe (Germany, Spain)" });
    expect(codes(named)).toEqual(["DE", "ES"]);
    expect(named.ambiguous.map((a) => [a.reason, a.evidence.matched])).toEqual([["region", "Europe"]]);
  });

  it("extracts explicit UTC/GMT offsets as a window, a single offset, or an overlap requirement", () => {
    const window = extract({ description: "You must work within UTC-5 to UTC+1." });
    expect(window.timezones).toEqual([
      { kind: "window", fromOffsetMinutes: -300, toOffsetMinutes: 60, evidence: { sourceField: "description", sourceText: "You must work within UTC-5 to UTC+1.", matched: "UTC-5 to UTC+1", rule: "description_timezone_statement" } },
    ]);
    expect(extract({ location: "Remote (GMT+5:30)" }).timezones.map((t) => [t.kind, t.offsetMinutes])).toEqual([["offset", 330]]);
    const overlap = extract({ description: "At least 4 hours of overlap with UTC-3 is required." });
    expect(overlap.timezones.map((t) => [t.kind, t.overlapHours, t.offsetMinutes, t.evidence.matched])).toEqual([["overlap", 4, -180, "4 hours of overlap with UTC-3"]]);
    // Timezones never add a country.
    expect([window.allowedCountries, overlap.allowedCountries, window.scope]).toEqual([[], [], "unknown"]);
  });

  it("keeps a timezone name without an explicit offset ambiguous", () => {
    const r = extract({ description: "Must be available during EST business hours. Our team works in Central European Time." });
    expect(r.timezones).toEqual([]);
    expect(r.ambiguous.map((a) => [a.reason, a.evidence.matched])).toEqual([["timezone_name", "EST"], ["timezone_name", "Central European Time"]]);
    // Overlap hours with a named zone: the hours are kept, the zone stays unresolved.
    const o = extract({ description: "Requires 3 hours overlap with PST." });
    expect(o.timezones.map((t) => [t.kind, t.overlapHours, t.offsetMinutes])).toEqual([["overlap", 3, null]]);
    expect(o.ambiguous.map((a) => [a.reason, a.evidence.matched])).toEqual([["timezone_name", "PST"]]);
  });

  it("reports conflicting country and timezone statements instead of collapsing them", () => {
    const r = extract({ location: "Remote - US", description: "Applicants must be located in Canada. Hours: UTC-8 to UTC-5. Hours: UTC+0 to UTC+2." });
    expect(codes(r)).toEqual(["US", "CA"]);
    expect(r.conflicts.map((c) => [c.domain, c.evidence.map((e) => e.matched)])).toEqual([
      ["countries", ["US", "Canada"]],
      ["timezones", ["UTC-8 to UTC-5", "UTC+0 to UTC+2"]],
    ]);
    const mixed = extract({ location: "Remote - Worldwide", description: "Candidates must reside in Germany." });
    expect(mixed.scope).toBe("conflicting");
    expect(mixed.conflicts.map((c) => [c.domain, c.evidence.map((e) => e.matched)])).toEqual([["countries", ["Worldwide", "Germany"]]]);
    // The same country stated twice is agreement, not a conflict.
    expect(extract({ location: "Remote - USA", description: "You must be based in the United States." }).conflicts).toEqual([]);
  });

  it("never takes an allowed country from HQ, office, job city, company prose or a timezone", () => {
    nothing(extract({ location: "Berlin, Germany", description: "Our headquarters is in Germany. We have offices in London and Toronto. We are a global company serving customers worldwide." }));
    nothing(extract({ location: "Remote - London" }));
    nothing(extract({ location: "Remote - Toronto", description: "The team is spread across Spain and France." }));
    const state = extract({ location: "Remote - San Francisco, CA" });
    nothing(state);
    expect(state.ambiguous.map((a) => [a.reason, a.evidence.matched])).toEqual([["country_code_collision", "CA"]]);
    // "anywhere in" a country is that country, not worldwide; "New Mexico" is not Mexico.
    const anywhere = extract({ description: "Work from anywhere in the US." });
    expect([anywhere.scope, codes(anywhere), anywhere.worldwide]).toEqual(["countries", ["US"], []]);
    nothing(extract({ location: "Remote - New Mexico" }));
  });

  it("does not count an excluded or negated country as allowed", () => {
    const r = extract({ description: "We are unable to hire candidates located in Canada." });
    expect(r.allowedCountries).toEqual([]);
    expect(r.ambiguous.map((a) => [a.reason, a.evidence.matched])).toEqual([["negated_or_excluded", "Canada"]]);
  });

  it("negative control: worldwide from bare Remote, EMEA expanded to countries, or dropped ambiguous evidence fails", () => {
    const bare = extract({ location: "Remote" });
    const emea = extract({ location: "Remote - EMEA" });
    const checkBare = (r: RemoteEligibilityDetails) => nothing(r);
    const checkEmea = (r: RemoteEligibilityDetails) => {
      expect(r.allowedCountries).toEqual([]);
      expect(r.ambiguous.map((a) => a.evidence.matched)).toEqual(["EMEA"]);
    };
    checkBare(bare);
    checkEmea(emea);
    const ev = { sourceField: "location" as const, sourceText: "Remote - EMEA", matched: "EMEA", rule: "location_remote_label" as const };
    expect(() => checkBare({ ...bare, scope: "worldwide", worldwide: [{ ...ev, sourceText: "Remote", matched: "Remote" }] })).toThrow();
    expect(() => checkEmea({ ...emea, scope: "countries", allowedCountries: [{ code: "DE", evidence: ev }, { code: "GB", evidence: ev }] })).toThrow();
    expect(() => checkEmea({ ...emea, ambiguous: [] })).toThrow();
  });
});
