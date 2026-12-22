import { describe, expect, it } from "vitest";
import { cleanJobTitle } from "../jobTitle";

/**
 * The titles below are the ones the reader walk found on live, 22 Dec, verbatim. They are the fixtures, not invented
 * examples: a rule that only works on a made-up slug is not a fix.
 */
describe("a scraped requisition string becomes the role a reader can read", () => {
  it("strips the leading requisition code and the trailing site word the scraper appended", () => {
    // The site word ("Kadi") is a place name, not a code, so it survives: dropping it needs a site list, and eating a
    // real title word is worse than leaving one place name on the end.
    expect(cleanJobTitle("ECT2_Embedded-IoT-TestEngineer_Kadi")).toBe("Embedded IoT Test Engineer Kadi");
  });

  it("strips a trailing requisition code", () => {
    expect(cleanJobTitle("Business_Coordination_Specialist_EAL1")).toBe("Business Coordination Specialist");
  });

  it("strips codes from both ends and keeps the interior one, because it is part of the role", () => {
    expect(cleanJobTitle("IN_RBIC_BPS Co-ordinator and Industrial Engineer_VDS_IN")).toBe(
      "BPS Co-ordinator and Industrial Engineer"
    );
  });

  it("keeps an acronym a role really uses", () => {
    expect(cleanJobTitle("BGSW_SAP_Sr.FICO_Consultant")).toBe("SAP Sr.FICO Consultant");
  });

  it("leaves a title that carries no scrape artefact exactly as it is", () => {
    for (const title of [
      "Senior Software Engineer",
      "DevOps Engineer",
      "Co-ordinator, Clinical Operations",
      "QA Lead",
      "Backend Engineer (Node.js)",
    ]) {
      expect(cleanJobTitle(title)).toBe(title);
    }
  });

  it("splits a camel-case run but not an acronym", () => {
    expect(cleanJobTitle("TestEngineer")).toBe("Test Engineer");
    expect(cleanJobTitle("DevOps Engineer")).toBe("DevOps Engineer");
  });

  it("returns an empty or missing title untouched rather than inventing one", () => {
    expect(cleanJobTitle("")).toBe("");
    expect(cleanJobTitle(undefined as unknown as string)).toBe("");
  });
});
