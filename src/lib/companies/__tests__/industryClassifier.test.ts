import { describe, it, expect } from "vitest";
import { classifyCompanyIndustry, domainLabel, normalizeKey, scoreIndustries } from "../industryClassifier";
import { INDUSTRY_IDS, INDUSTRY_LABELS, isIndustryId, normalizeIndustryIds } from "../industryTaxonomy";

// The classifier is the whole product decision behind the Industry filter and the Industry match bar, so these
// tests pin the rules that make it trustworthy: closed list, deterministic, confident-or-nothing, and the audit
// trail naming the word that decided the row.

describe("taxonomy", () => {
  it("is a closed list with a label for every id and no duplicates", () => {
    expect(new Set(INDUSTRY_IDS).size).toBe(INDUSTRY_IDS.length);
    for (const id of INDUSTRY_IDS) expect(INDUSTRY_LABELS[id]).toBeTruthy();
    expect(INDUSTRY_IDS.length).toBeGreaterThanOrEqual(20);
    expect(INDUSTRY_IDS.length).toBeLessThanOrEqual(25);
  });

  it("rejects values that are not in the list, including the old company-type ids", () => {
    expect(isIndustryId("healthcare")).toBe(true);
    expect(isIndustryId("MNC_BIGTECH")).toBe(false);
    expect(isIndustryId("HealthCare")).toBe(false);
    expect(normalizeIndustryIds(["healthcare", "nope", "healthcare", "MNC_BIGTECH"])).toEqual(["healthcare"]);
  });
});

describe("domain handling", () => {
  it("reads the registrable label, including two-label public suffixes", () => {
    expect(domainLabel("https://www.acme.co.in/careers")).toBe("acme");
    expect(domainLabel("careers.acme.io")).toBe("acme");
    expect(domainLabel("acme.com")).toBe("acme");
    expect(domainLabel("acme")).toBeNull();
    expect(domainLabel(null)).toBeNull();
  });

  it("normalises a name to one key", () => {
    expect(normalizeKey("Pine Labs")).toBe("pinelabs");
    expect(normalizeKey("pine-labs.io")).toBe("pinelabsio");
  });
});

describe("classifier", () => {
  it("answers a curated employer by name", () => {
    const r = classifyCompanyIndustry({ name: "Razorpay" });
    expect(r.industry).toBe("banking-fintech");
    expect(r.confidence).toBe("high");
    expect(r.reason).toBe("override");
    expect(r.matchedTerm).toBe("razorpay");
  });

  it("reads the domain when the name says nothing", () => {
    const r = classifyCompanyIndustry({ name: "Acme", domain: "acmepharma.com" });
    expect(r.industry).toBe("pharma-biotech");
    expect(r.matchedField).toBe("domain");
  });

  it("lets the domain outvote the description (a description names customers)", () => {
    const r = classifyCompanyIndustry({
      name: "Acme",
      domain: "acmelogistics.com",
      description: "We help hospitals and clinics move patients faster. Our software is used by pharma teams.",
    });
    expect(r.industry).toBe("logistics");
  });

  it("returns no industry rather than a guess when two sectors tie", () => {
    // Two sectors with identical evidence: the answer is "no industry", not whichever one the sort happened to
    // reach first.
    const r = classifyCompanyIndustry({ name: "Media Health" });
    expect(r.industry).toBeNull();
    expect(r.reason).toBe("ambiguous");
  });

  it("returns no industry on a name with no evidence", () => {
    const r = classifyCompanyIndustry({ name: "Adthena" });
    expect(r.industry).toBeNull();
    expect(r.reason).toBe("no-evidence");
  });

  it("does not let a generic word inside a brand name decide the sector", () => {
    // "factory" is a generic word: it must not match inside a compound name, or a digital agency becomes a factory.
    expect(classifyCompanyIndustry({ name: "Appsfactory" }).industry).not.toBe("manufacturing");
    expect(classifyCompanyIndustry({ name: "Remedy Product Studio" }).industry).not.toBe("media-entertainment");
  });

  it("never answers from a weight-1 term alone", () => {
    const r = classifyCompanyIndustry({ name: "Allen Control Systems", domain: "allencontrolsystems.com" });
    expect(r.industry).not.toBe("it-services");
  });

  it("is deterministic: same input, same answer, and the winner is the top score", () => {
    const input = { name: "Cyber Health Systems", domain: "cyberhealth.io" };
    const a = classifyCompanyIndustry(input);
    const b = classifyCompanyIndustry(input);
    expect(a).toEqual(b);
    const { scores } = scoreIndustries(input);
    const top = [...scores].sort((x, y) => y.score - x.score)[0];
    expect(top.industry).toBe(a.industry);
  });

  it("names the word that decided the row, for the audit CSV", () => {
    const r = classifyCompanyIndustry({ name: "Sunrise Dental Care" });
    expect(r.industry).toBe("healthcare");
    expect(r.matchedTerm).toBeTruthy();
    expect(["name", "domain", "description"]).toContain(r.matchedField);
  });
});
