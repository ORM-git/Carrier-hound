import { describe, expect, it } from "vitest";
import {
  LEGACY_MASKED_COMPANY_LABEL,
  MASKED_COMPANY_PLACEHOLDER,
  companyLabel,
  isMaskedCompany,
  radarCompanyName,
} from "./radarCompanies";

// Two spellings are the mask: the label the routes emit, and the one the jobs_public view still substitutes (issue
// 4493). Radar reads company from the view, so a module that knew only the new label would put "Verified Employer" back
// into every company list it exists to keep clean.
const MASK_SPELLINGS = [MASKED_COMPANY_PLACEHOLDER, LEGACY_MASKED_COMPANY_LABEL];

describe("radarCompanyName", () => {
  it("keeps a real employer name", () => expect(radarCompanyName(" Acme ")).toBe("Acme"));

  it("drops either spelling of the mask, blanks and non-strings", () => {
    for (const v of [...MASK_SPELLINGS, "", "  ", null, undefined, 5]) expect(radarCompanyName(v)).toBeNull();
  });

  it("keeps a name that merely contains a mask word", () => {
    // The filter is the whole value, not a substring: a company really called "Verified Employer Ltd" is a company.
    expect(radarCompanyName("Verified Employer Ltd")).toBe("Verified Employer Ltd");
  });
});

describe("isMaskedCompany", () => {
  it("is true for either spelling, including with surrounding spaces", () => {
    for (const v of MASK_SPELLINGS) expect(isMaskedCompany(` ${v} `)).toBe(true);
  });

  it("is false for a real name, a blank and a non-string", () => {
    for (const v of ["Acme", "", "  ", null, undefined, 5]) expect(isMaskedCompany(v)).toBe(false);
  });
});

it("companyLabel prints the employer, or says that it is hidden, for either spelling", () => {
  expect(companyLabel(" Acme ")).toBe("Acme");
  for (const v of [...MASK_SPELLINGS, "", null]) expect(companyLabel(v)).toBe(MASKED_COMPANY_PLACEHOLDER);
});
