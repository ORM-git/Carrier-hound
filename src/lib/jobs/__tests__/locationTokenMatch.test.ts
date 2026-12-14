import { describe, expect, it } from "vitest";
import { locationMatchesFilter, locationMatchesPatterns } from "../locationFilter";

/**
 * Owner, 14 Dec: the pool clause is `location.ilike.%pattern%`, so a registry alias matches inside a longer word. Live
 * on the deadline answer, 5 of 5 runs: a reader who filtered San Francisco was served a Sales Advisor in Mansfield,
 * Massachusetts, because the San Francisco entry carries the alias "sf" and "Man-sf-ield" contains it.
 *
 * Both directions are asserted, because the cheap fix - deleting short aliases - would take San Francisco with it.
 */
describe("location patterns match at token boundaries", () => {
  it("still matches the city and its metro aliases", () => {
    expect(locationMatchesFilter("San Francisco, CA, US", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("Oakland, CA", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("Mountain View, CA, US", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("SF, NY, Seattle, Remote", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("San Francisco surroundings", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("South San Francisco, CA", "San Francisco")).toBe(true);
  });

  it("does not match an alias inside a longer word", () => {
    // The live defect: "sf" inside "Mansfield".
    expect(locationMatchesFilter("Mansfield, MA, United States", "San Francisco")).toBe(false);
    // The same shape with another short alias, so the rule is the boundary and not a special case for "sf".
    expect(locationMatchesPatterns("Newark, DE", ["new"])).toBe(false);
    expect(locationMatchesPatterns("Gurugram", ["gurugram"])).toBe(true);
  });

  it("matches a whole word, never a fragment of one", () => {
    expect(locationMatchesPatterns("Remote - Berlin", ["berlin"])).toBe(true);
    expect(locationMatchesPatterns("Berlin Heights, OH", ["berlin"])).toBe(true);
    expect(locationMatchesPatterns("Berlindale, OH", ["berlin"])).toBe(false);
    expect(locationMatchesPatterns("", ["berlin"])).toBe(false);
    expect(locationMatchesPatterns(null, ["berlin"])).toBe(false);
  });

  it("keeps the remote branch", () => {
    expect(locationMatchesFilter("Remote (Worldwide)", "remote")).toBe(true);
    expect(locationMatchesFilter("Berlin, Germany", "remote")).toBe(false);
  });

  it("the known limit is asserted, not hidden: a metro alias cannot tell two cities of one name apart", () => {
    // The registry has no state for a metro alias, so the "oakland" alias matches Oakland, Kentucky as well as
    // Oakland, California. Fixing that needs a state-aware alias list, not a smarter matcher - and a silent guess
    // would be the same wrong-city answer this predicate exists to remove.
    expect(locationMatchesFilter("Oakland, KY", "San Francisco")).toBe(true);
    expect(locationMatchesFilter("Oakland, CA", "San Francisco")).toBe(true);
  });
});
