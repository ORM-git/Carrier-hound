import { describe, expect, it } from "vitest";
import { cleanJobTitle, COMPOUND_WORDS } from "../jobTitle";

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

/**
 * Capitals mark a code only when they stand out. A title that is all capitals gives no such sign, and stripping by
 * capitals there left "SENIOR_DATA_ENGINEER" as "ENGINEER".
 */
describe("a title in all capitals keeps its words", () => {
  it.each([
    ["SENIOR_DATA_ENGINEER", "SENIOR DATA ENGINEER"],
    ["SW_ENGINEER", "SW ENGINEER"],
    ["SAP_CONSULTANT", "SAP CONSULTANT"],
    ["TÉCNICO_DE_CALIDAD", "TÉCNICO DE CALIDAD"],
    ["DATA_ENGINEER_(m/w/d)", "DATA ENGINEER (m/w/d)"],
    ["HEAD_of_SALES", "HEAD of SALES"],
  ])("%s", (raw, shown) => {
    expect(cleanJobTitle(raw)).toBe(shown);
  });

  it("still drops a part with a digit from the ends", () => {
    expect(cleanJobTitle("ECT2_TEST_ENGINEER_EAL1")).toBe("TEST ENGINEER");
  });

  it("keeps a code of letters alone, because nothing tells it from a word", () => {
    expect(cleanJobTitle("SENIOR_DATA_ENGINEER_VM")).toBe("SENIOR DATA ENGINEER VM");
  });

  it("changes nothing when there is no underscore", () => {
    expect(cleanJobTitle("SENIOR DATA ENGINEER")).toBe("SENIOR DATA ENGINEER");
    expect(cleanJobTitle("ENGINEER")).toBe("ENGINEER");
  });
});

describe("a title that is not all capitals still loses the codes at its ends", () => {
  it.each([
    ["Process Quality Technician_VM", "Process Quality Technician"],
    ["采购工程师_VM", "采购工程师"],
    ["SENIOR DATA ENGINEER_VM", "SENIOR DATA ENGINEER"],
  ])("%s", (raw, shown) => {
    expect(cleanJobTitle(raw)).toBe(shown);
  });

  it("takes one word in capitals at an end for a code, and keeps it inside the title", () => {
    expect(cleanJobTitle("SENIOR_Data_Engineer")).toBe("Data Engineer");
    expect(cleanJobTitle("Data_SENIOR_Engineer")).toBe("Data SENIOR Engineer");
  });
});

/**
 * COMPOUND_WORDS is a stopgap (row 516). This list is written out by hand and does not come from the constant, so an entry
 * that is lost from the constant turns a cell red. It holds each entry that the split broke before the list existed.
 */
const SPLIT_BEFORE_THE_LIST = [
  ["JavaScript", "Java Script"],
  ["TypeScript", "Type Script"],
  ["WordPress", "Word Press"],
  ["PowerPoint", "Power Point"],
  ["YouTube", "You Tube"],
  ["SharePoint", "Share Point"],
  ["PyTorch", "Py Torch"],
  ["TensorFlow", "Tensor Flow"],
  ["PowerShell", "Power Shell"],
  ["HubSpot", "Hub Spot"],
  ["BigQuery", "Big Query"],
  ["QuickBooks", "Quick Books"],
  ["SolidWorks", "Solid Works"],
  ["PeopleSoft", "People Soft"],
  ["NetSuite", "Net Suite"],
  ["OpenShift", "Open Shift"],
  ["CloudFormation", "Cloud Formation"],
];

describe("a listed compound name stays whole", () => {
  it("no entry of the constant is split", () => {
    for (const word of COMPOUND_WORDS) expect(cleanJobTitle(`Senior ${word} Developer`)).toContain(word);
  });

  it.each(SPLIT_BEFORE_THE_LIST)("%s does not become %s", (word, split) => {
    expect(cleanJobTitle(`${word} Developer`)).not.toContain(split);
    expect(cleanJobTitle(`${word} Developer`)).toBe(`${word} Developer`);
  });

  it("the boundary between a compound and the next word still splits", () => {
    expect(cleanJobTitle("JavaScriptDeveloper")).toBe("JavaScript Developer");
    expect(cleanJobTitle("SeniorJavaScriptDeveloper_VM")).toBe("Senior JavaScript Developer");
  });

  it("the title keeps its own letters", () => {
    for (const title of ["javaScript Developer", "JAVASCRIPT Developer", "javascript developer"]) {
      expect(cleanJobTitle(title)).toBe(title);
    }
  });

  it("a run that is not listed still splits", () => {
    expect(cleanJobTitle("SeniorAssociate")).toBe("Senior Associate");
  });

  it("a listed name inside other words does not stop their split", () => {
    expect(cleanJobTitle("HappyTorch")).toBe("Happy Torch");
    expect(cleanJobTitle("OpenAirport")).toBe("Open Airport");
  });
});
