import { describe, expect, it } from "vitest";
import { knownCities, metroOf, resolveCity, writeOutcome } from "../cityResolve";

const IN = { countryCode: "IN" } as const;

describe("resolveCity: the evidence order and the honest null", () => {
  it("reads the location field first, and Gurgaon and Gurugram are one city", () => {
    expect(resolveCity({ ...IN, location: "Gurgaon, Haryana" })).toEqual({ city: "gurugram", source: "location", metro: "delhi-ncr", status: "resolved" });
    expect(resolveCity({ ...IN, location: "Gurugram" })).toEqual({ city: "gurugram", source: "location", metro: "delhi-ncr", status: "resolved" });
    // The owner's own example of a variant spelling in the wild.
    expect(resolveCity({ ...IN, location: "Gurgaon-2" }).city).toBe("gurugram");
  });

  it("treats the other alias pairs as one place each", () => {
    expect(resolveCity({ ...IN, location: "Bengaluru, Karnataka" }).city).toBe("bengaluru");
    expect(resolveCity({ ...IN, location: "Bangalore" }).city).toBe("bengaluru");
    expect(resolveCity({ ...IN, location: "Bombay" }).city).toBe("mumbai");
    expect(resolveCity({ ...IN, location: "Cochin" }).city).toBe("kochi");
    expect(resolveCity({ ...IN, location: "Madras" }).city).toBe("chennai");
    expect(resolveCity({ ...IN, location: "Poona" }).city).toBe("pune");
    expect(resolveCity({ ...IN, location: "Baroda" }).city).toBe("vadodara");
    expect(resolveCity({ ...IN, location: "Mysore" }).city).toBe("mysuru");
    expect(resolveCity({ ...IN, location: "Trivandrum" }).city).toBe("thiruvananthapuram");
  });

  it("keeps NCR members as their own cities inside one metro instead of one NCR bucket", () => {
    expect(resolveCity({ ...IN, location: "Noida" })).toEqual({ city: "noida", source: "location", metro: "delhi-ncr", status: "resolved" });
    expect(resolveCity({ ...IN, location: "Greater Noida" }).city).toBe("noida");
    expect(resolveCity({ ...IN, location: "New Delhi" }).city).toBe("delhi");
    expect(resolveCity({ ...IN, location: "Faridabad" }).city).toBe("faridabad");
    expect(resolveCity({ ...IN, location: "Ghaziabad" }).city).toBe("ghaziabad");
    // "Delhi NCR" is the metro, not Delhi the city: no city, metro recorded, explicitly unresolved.
    expect(resolveCity({ ...IN, location: "Delhi NCR" })).toEqual({ city: null, source: null, metro: "delhi-ncr", status: "unresolved" });
    expect(metroOf("gurugram")).toBe("delhi-ncr");
  });

  it("does not read a metro qualifier as a second city - the shape most Indian location strings take", () => {
    // QA, 12 Dec: "Gurugram, Delhi NCR" came back multi with no city, so a Gurugram job dropped out of a Gurugram
    // filter. The word Delhi inside "Delhi NCR" names the region; it is not competing with the city beside it.
    expect(resolveCity({ ...IN, location: "Gurugram, Delhi NCR" })).toEqual({ city: "gurugram", source: "location", metro: "delhi-ncr", status: "resolved" });
    expect(resolveCity({ ...IN, location: "Gurgaon, Delhi NCR" }).city).toBe("gurugram");
    expect(resolveCity({ ...IN, location: "Noida, Delhi NCR" }).city).toBe("noida");
    expect(resolveCity({ ...IN, location: "Faridabad, Delhi NCR, India" }).city).toBe("faridabad");
    expect(resolveCity({ ...IN, location: "New Delhi, Delhi NCR" }).city).toBe("delhi");
    // The qualifier rule must not swallow a genuinely two-city posting.
    expect(resolveCity({ ...IN, location: "Mumbai / Delhi NCR" })).toEqual({ city: null, source: null, metro: null, status: "multi" });
    expect(resolveCity({ ...IN, location: "Gurugram, Delhi NCR / Mumbai" }).status).toBe("multi");
    // And the title path takes the same rule.
    expect(resolveCity({ ...IN, location: "", title: "Engineer - Gurugram, Delhi NCR" }).city).toBe("gurugram");
  });

  it("refuses to pick one city from a multi-location posting", () => {
    expect(resolveCity({ ...IN, location: "Pune / Bengaluru" })).toEqual({ city: null, source: null, metro: null, status: "multi" });
    expect(resolveCity({ ...IN, location: "Mumbai, Hyderabad, Chennai" }).status).toBe("multi");
  });

  it("uses the title when the location says nothing, and says the title was the source", () => {
    expect(resolveCity({ ...IN, location: "", title: "Account Manager - Gurgaon Based" })).toEqual({ city: "gurugram", source: "title", metro: "delhi-ncr", status: "resolved" });
  });

  it("lets a description decide only when it labels the place", () => {
    const labelled = "About the role. Location: Pune. You will work with the platform team.";
    expect(resolveCity({ ...IN, title: "Senior Engineer", description: labelled })).toEqual({ city: "pune", source: "description", metro: null, status: "resolved" });
    expect(resolveCity({ ...IN, title: "Senior Engineer", description: "The role is based in Bengaluru." }).city).toBe("bengaluru");
  });

  it("never lets a bare description mention become a city - the HQ and relocation trap", () => {
    expect(resolveCity({ ...IN, title: "Backend Engineer", description: "Our Gurugram office is one of five worldwide." }).status).toBe("unresolved");
    expect(resolveCity({ ...IN, title: "Backend Engineer", description: "Relocation to Bangalore possible after a year." }).status).toBe("unresolved");
    expect(resolveCity({ ...IN, title: "Backend Engineer", description: "Clients in Mumbai and Delhi." }).status).toBe("unresolved");
    // A labelled place that also says the role is spread out is not one city either.
    expect(resolveCity({ ...IN, title: "Engineer", description: "Location: Pune. This role is remote anywhere in India." }).status).not.toBe("resolved");
  });

  it("keeps remote as its own axis rather than a city", () => {
    expect(resolveCity({ ...IN, location: "Remote - India", remote: true })).toEqual({ city: null, source: null, metro: null, status: "remote" });
    expect(resolveCity({ ...IN, location: "", remote: true })).toEqual({ city: null, source: null, metro: null, status: "remote" });
    // A remote row that still names a city keeps the city: "Remote - Bengaluru" is Bengaluru hiring.
    expect(resolveCity({ ...IN, location: "Remote - Bengaluru", remote: true })).toEqual({ city: "bengaluru", source: "location", metro: null, status: "resolved" });
  });

  it("does not touch another country, so the pass cannot leak outside India", () => {
    expect(resolveCity({ countryCode: "US", location: "Austin, TX" })).toEqual({ city: null, source: null, metro: null, status: "unresolved" });
    expect(resolveCity({ countryCode: "GB", location: "London" }).city).toBe(null);
    expect(resolveCity({ countryCode: null, location: "Pune" }).city).toBe(null);
  });

  it("matches on word boundaries, so a place name inside another word is not a hit", () => {
    expect(resolveCity({ ...IN, location: "Indore" }).city).toBe("indore");
    expect(resolveCity({ ...IN, location: "Gurugram" }).city).toBe("gurugram");
    expect(resolveCity({ ...IN, location: "Pune" }).city).toBe("pune");
  });

  it("publishes the city list the browse and the backfill both read", () => {
    const cities = knownCities();
    expect(cities.length).toBeGreaterThan(20);
    expect(cities.filter((c) => c.metro === "delhi-ncr").map((c) => c.id).sort()).toEqual(["delhi", "faridabad", "ghaziabad", "gurugram", "noida"]);
  });
});

describe("a run that wrote nothing is not a success", () => {
  it("a dry run is not a failure, whatever the counters say", () => {
    expect(writeOutcome(false, 10, 0)).toBe("skip");
    expect(writeOutcome(false, 0, 0)).toBe("skip");
  });
  it("an apply run with nothing to write is not a failure", () => {
    expect(writeOutcome(true, 0, 0)).toBe("skip");
  });
  it("an apply run where every update failed is a failure", () => {
    expect(writeOutcome(true, 10, 0)).toBe("failed");
    expect(writeOutcome(true, 1, 0)).toBe("failed");
  });
  it("an apply run that wrote something is a success", () => {
    expect(writeOutcome(true, 10, 10)).toBe("ok");
    expect(writeOutcome(true, 10, 1)).toBe("ok");
  });
});
