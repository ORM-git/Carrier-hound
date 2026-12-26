import { describe, expect, it } from "vitest";
import { companyLabel, radarCompanyName } from "./radarCompanies";

describe("radarCompanyName", () => {
  it("keeps a real employer name", () => expect(radarCompanyName(" Acme ")).toBe("Acme"));
  it("drops the masked placeholder, blanks and non-strings", () => {
    for (const v of ["Verified Employer", "", "  ", null, undefined, 5]) expect(radarCompanyName(v)).toBeNull();
  });
});

it("companyLabel prints the employer, or says that it is hidden", () => {
  expect(companyLabel(" Acme ")).toBe("Acme");
  for (const v of ["Verified Employer", "", null]) expect(companyLabel(v)).toBe("Company hidden");
});
