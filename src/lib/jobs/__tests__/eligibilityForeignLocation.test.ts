import { describe, expect, it } from "vitest";
import { isJobEligible } from "../eligibility";

// Live, 11 Dec: signed in with Country: IN, /api/jobs/search served "Remote - Nicaragua" and "Remote - Honduras"
// rows under the line "Showing jobs eligible in India (+ worldwide remote)". Both rows carry country_code null and
// remote_eligibility "unknown", so their only country signal is the location text. hasForeignCountryRestriction only
// knows the names in COUNTRY_CODE_TO_NAME, and neither country was in it, so the rows read as remote-anywhere.
const remote = (location: string, over: Record<string, unknown> = {}) => ({
  location, country_code: null, country: null, remote: true, remote_scope: "remote", remote_eligibility: "unknown",
  ...over,
});

describe("a remote row whose country is only named in its location", () => {
  it("is not eligible for a reader in another country", () => {
    for (const location of ["Remote - Nicaragua", "Remote - Honduras", "Remote - Ecuador", "Remote - Czech Republic"]) {
      expect(isJobEligible(remote(location), ["IN"], { filterEnabled: true }), location).toBe(false);
    }
  });

  it("is still eligible for a reader in that country", () => {
    expect(isJobEligible(remote("Remote - Nicaragua"), ["NI"], { filterEnabled: true })).toBe(true);
    expect(isJobEligible(remote("Remote - Czech Republic"), ["CZ"], { filterEnabled: true })).toBe(true);
  });

  it("keeps genuinely unrestricted remote rows eligible", () => {
    for (const location of ["Remote - Global", "Remote - No Preference", "Remote", "Remote - Worldwide"]) {
      expect(isJobEligible(remote(location), ["IN"], { filterEnabled: true }), location).toBe(true);
    }
  });

  it("still drops a row that states another country in a known name", () => {
    expect(isJobEligible(remote("Remote - Brazil"), ["IN"], { filterEnabled: true })).toBe(false);
  });
});

describe("a country written as a short tail", () => {
  it("is not eligible for a reader in another country", () => {
    for (const location of ["Remote - US", "Remote - USA", "Remote - U.S.", "Remote - UK", "Remote - United States"]) {
      expect(isJobEligible(remote(location), ["IN"], { filterEnabled: true }), location).toBe(false);
    }
  });

  it("is eligible for a reader in that country", () => {
    expect(isJobEligible(remote("Remote - US"), ["US"], { filterEnabled: true })).toBe(true);
    expect(isJobEligible(remote("Remote - USA"), ["US"], { filterEnabled: true })).toBe(true);
    expect(isJobEligible(remote("Remote - UK"), ["GB"], { filterEnabled: true })).toBe(true);
  });

  it("leaves region words unknown so they keep passing", () => {
    for (const location of ["Remote", "Remote - Global", "Remote - Worldwide", "Remote - Anywhere", "Remote - APAC", "Remote - EMEA", "Remote - LATAM"]) {
      expect(isJobEligible(remote(location), ["IN"], { filterEnabled: true }), location).toBe(true);
    }
  });
});

describe("a state or a country code as the tail (live fixture spellings)", () => {
  it("drops a foreign tail for an India reader", () => {
    for (const location of ["Remote - DE", "Remote - CA", "Remote - FR", "Remote - Texas", "Remote - California"]) {
      expect(isJobEligible(remote(location), ["IN"], { filterEnabled: true }), location).toBe(false);
    }
  });

  it("keeps a US state job for a US reader, including the ambiguous ones", () => {
    for (const location of ["Remote - CA", "Remote - DE", "Remote - TX", "Remote - New Mexico", "Remote - California", "Remote - Texas"]) {
      expect(isJobEligible(remote(location), ["US"], { filterEnabled: true }), location).toBe(true);
    }
  });

  it("keeps a Canadian job for a Canadian reader", () => {
    expect(isJobEligible(remote("Remote - CA"), ["CA"], { filterEnabled: true })).toBe(true);
  });

  it("treats a tail it cannot settle as unknown, so the row passes", () => {
    for (const location of ["Remote - No Preference", "Remote - Select locations", "Remote - East Coast"]) {
      expect(isJobEligible(remote(location), ["IN"], { filterEnabled: true }), location).toBe(true);
    }
  });
});
