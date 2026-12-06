import { describe, expect, it } from "vitest";
import { remoteEligibilityDecision as decide } from "../remoteEligibilityDecision";

// Every case mirrors a branch of the migration CASE in 20261001_filter_upgrades.sql section 7.
describe("remoteEligibilityDecision (checklist #19, mirrors 20261001 section 7)", () => {
  it("code 1: non-remote is unknown with no countries", () => {
    expect(decide({ remote_scope: "onsite", location: "Bengaluru", country_code: "IN" })).toEqual(
      { code: 1, remote_eligibility: "unknown", eligible_countries: [] }
    );
    expect(decide({ remote: false }).code).toBe(1);
  });

  it("code 2: region phrases stay unknown even with a country code", () => {
    expect(decide({ remote: true, location: "Remote - Europe", country_code: "DE" })).toEqual(
      { code: 2, remote_eligibility: "unknown", eligible_countries: [] }
    );
    expect(decide({ remote: true, location: "EMEA" }).code).toBe(2);
  });

  it("code 3: explicit US restrictions map to country_restricted [US]", () => {
    expect(decide({ remote: true, location: "US Only" })).toEqual(
      { code: 3, remote_eligibility: "country_restricted", eligible_countries: ["US"] }
    );
    expect(decide({ remote: true, location: "Anywhere in the US" }).code).toBe(3);
    expect(decide({ remote: true, location: "United States (worldwide not accepted)" }).code).toBe(3);
    expect(decide({ remote: true, location: "Remote", country_code: "US" }).code).toBe(3);
    expect(decide({ remote: true, location: "Remote", country: "United States" }).code).toBe(3);
  });

  it("code 4: explicit India restrictions map to country_restricted [IN]", () => {
    expect(decide({ remote: true, location: "India Only" })).toEqual(
      { code: 4, remote_eligibility: "country_restricted", eligible_countries: ["IN"] }
    );
    expect(decide({ remote: true, location: "Remote", country_code: "IN" }).code).toBe(4);
    expect(decide({ remote: true, location: "Anywhere in India" }).code).toBe(4);
  });

  it("code 5: genuine worldwide needs explicit evidence and no qualifier", () => {
    expect(decide({ remote: true, location: "Worldwide" })).toEqual(
      { code: 5, remote_eligibility: "worldwide", eligible_countries: ["*"] }
    );
    expect(decide({ remote: true, location: "Work from anywhere in the world" }).code).toBe(5);
    // worldwide evidence with a country qualifier is NOT worldwide: falls through to code 6
    expect(decide({ remote: true, location: "Worldwide, US preferred", country_code: "US" }).code).toBe(3);
    expect(decide({ remote: true, location: "Worldwide (Germany)" }).code).toBe(7);
    // 'global' alone is not worldwide
    expect(decide({ remote: true, location: "Global" }).code).toBe(7);
  });

  it("code 6: any other explicit country code", () => {
    expect(decide({ remote: true, location: "Remote", country_code: "DE" })).toEqual(
      { code: 6, remote_eligibility: "country_restricted", eligible_countries: ["DE"] }
    );
  });

  it("code 7: plain remote alone is unknown, never worldwide (#857)", () => {
    expect(decide({ remote: true, location: "Remote" })).toEqual(
      { code: 7, remote_eligibility: "unknown", eligible_countries: [] }
    );
    expect(decide({ remote: true }).code).toBe(7);
  });
});
