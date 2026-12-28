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

/**
 * Row 516: the split rule cut compound names that are one word. Measured on the live corpus, 28 Dec 2026: 14,570 of
 * 734,148 active titles carry a camel-case run (1.98%), and the frequent ones are brand and acronym vocabulary -
 * DevOps 1,978, PhD 549, SaaS 471, iOS 423, ServiceNow 364, DevSecOps 301, PsyD 301, GenAI 210, DrHouse 200,
 * eDiscovery 185, SetSales 163, eCommerce 131, HRtechX 131, TikTok 129, NetSuite 128, IoT 121, RevOps 114, SoC 114,
 * PoC 109, TypeScript 103. "JavaScript" does not reach that cut, so the example that started the row is not one of the
 * frequent ones and a dictionary built from the head would not have fixed it.
 *
 * The rule now requires the LEADING run to be three or more lower-case letters as well as the trailing one, which is
 * what separates a word that ends and starts again from a one- or two-letter prefix.
 */
describe("a compound name is one word, and the rule tells it from two", () => {
  // The corpus's own frequent shapes, each as it must print.
  const WHOLE = [
    "DevOps", "PhD", "SaaS", "iOS", "ServiceNow", "DevSecOps", "PsyD", "GenAI", "DrHouse", "eDiscovery",
    "SetSales", "eCommerce", "HRtechX", "TikTok", "NetSuite", "IoT", "RevOps", "SoC", "PoC", "TypeScript",
    "JavaScript", "InDesign", "WordPress", "PowerPoint", "SharePoint", "LinkedIn", "GitHub",
  ];
  for (const name of WHOLE) {
    it(`leaves ${name} whole`, () => {
      expect(cleanJobTitle(name)).toBe(name);
    });
  }

  it("still splits two words that meet, which is the half the rule exists for", () => {
    expect(cleanJobTitle("TestEngineer")).toBe("Test Engineer");
    expect(cleanJobTitle("SeniorAssociate")).toBe("Senior Associate");
    // A listed compound followed by another word splits at the second boundary, not inside the first.
    expect(cleanJobTitle("JavaScriptDeveloper")).toBe("JavaScript Developer");
  });

  it("tells a short prefix from a short acronym by which half blocks the split", () => {
    // "eCommerce" has a one-letter LEADING run: a prefix, so there is no word boundary to find.
    expect(cleanJobTitle("eCommerce")).toBe("eCommerce");
    // "iOS" has a one-letter leading run too, and no three-letter trailing run either: both halves refuse it.
    expect(cleanJobTitle("iOS")).toBe("iOS");
    // "SoC"/"PoC" have no trailing run at all; "PhD"/"PsyD" no three-letter one. None of them relies on the new half.
    for (const name of ["SoC", "PoC", "PhD", "PsyD"]) expect(cleanJobTitle(name)).toBe(name);
  });
});
