import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  EMPLOYER_ATS_SOURCE_TYPES,
  boardCompanySlug,
  isEmployerAtsSourceType,
  stripBoardTypeSuffix,
} from "../jobs/atsSourceTypes";
import { getSourcePriority } from "../jobs/highVolumeEnrichment";

// Aggregator feeds, plus the generic site scrapers. The 605 generic-scraper boards are
// single-employer careers pages and belong to the same defect class; they are out of scope here
// because their targets are page URLs, so their health, robots and expiry semantics differ.
const NON_EMPLOYER_ATS_SOURCE_TYPES = [
  "remotive",
  "arbeitnow",
  "remoteok",
  "weworkremotely",
  "jsonld",
  "htmllist",
  "careerspage",
  "embeddedjson",
  "jsonapi",
  "wpjobs",
  "custom_rss",
];

describe("employer ATS source types", () => {
  it("classifies every registered adapter as either an employer ATS or a known non-ATS type", () => {
    const registry = fs.readFileSync(
      path.resolve(__dirname, "../../../scripts/adapters/index.ts"),
      "utf8"
    );
    const keys = Array.from(registry.matchAll(/^\s{2}([a-z_]+):\s*new\s+\w+Adapter\(\)/gm)).map(
      (m) => m[1]
    );
    expect(keys.length).toBeGreaterThanOrEqual(30);

    const unclassified = keys.filter(
      (k) => !isEmployerAtsSourceType(k) && !NON_EMPLOYER_ATS_SOURCE_TYPES.includes(k)
    );
    expect(unclassified).toEqual([]);
  });

  it("never treats an aggregator feed or a generic site scraper as an employer ATS board", () => {
    for (const type of NON_EMPLOYER_ATS_SOURCE_TYPES) {
      expect(isEmployerAtsSourceType(type)).toBe(false);
    }
    expect(isEmployerAtsSourceType(undefined)).toBe(false);
    expect(isEmployerAtsSourceType(null)).toBe(false);
    expect(isEmployerAtsSourceType("")).toBe(false);
  });

  it("is case and padding insensitive", () => {
    expect(isEmployerAtsSourceType(" Oracle ")).toBe(true);
    expect(isEmployerAtsSourceType("CAREERPLUG")).toBe(true);
  });

  it("has no duplicates", () => {
    expect(new Set(EMPLOYER_ATS_SOURCE_TYPES).size).toBe(EMPLOYER_ATS_SOURCE_TYPES.length);
  });

  it("gives employer ATS boards priority 1 and feeds priority 2", () => {
    for (const type of EMPLOYER_ATS_SOURCE_TYPES) {
      expect(getSourcePriority(type, type)).toBe(1);
    }
    for (const type of NON_EMPLOYER_ATS_SOURCE_TYPES) {
      expect(getSourcePriority(type, type)).toBe(2);
    }
    expect(getSourcePriority("ats", "greenhouse")).toBe(1);
    expect(getSourcePriority("direct", "lever")).toBe(1);
    expect(getSourcePriority(undefined, "ashby")).toBe(1);
    expect(getSourcePriority("api", "adzuna")).toBe(2);
    expect(getSourcePriority("feed", "remotive")).toBe(2);
  });

  it("strips only a known trailing ATS label from a board name", () => {
    expect(stripBoardTypeSuffix("Acme (Greenhouse)")).toBe("Acme");
    expect(stripBoardTypeSuffix("Acme (CareerPlug)")).toBe("Acme");
    expect(stripBoardTypeSuffix("Acme (Softgarden)")).toBe("Acme");
    expect(stripBoardTypeSuffix("ACI Worldwide")).toBe("ACI Worldwide");
    // A real parenthetical is part of the name and stays.
    expect(stripBoardTypeSuffix("Acme (India)")).toBe("Acme (India)");
    expect(stripBoardTypeSuffix("Acme (Greenhouse) India")).toBe("Acme (Greenhouse) India");
    expect(stripBoardTypeSuffix(undefined)).toBe("");
  });

  it("uses the board target as the company slug when it is already a slug", () => {
    expect(boardCompanySlug("acme", "Acme Inc")).toBe("acme");
    expect(boardCompanySlug("acme-2", "Acme Inc")).toBe("acme-2");
    // Uppercase-only targets already are the board's slug today and must not change.
    expect(boardCompanySlug("AQR", "AQR")).toBe("AQR");
    expect(boardCompanySlug("InformaGroupPlc", "Informa")).toBe("InformaGroupPlc");
  });

  it("derives the slug from the name for a dotted target, and the by-name rescue finds the employer", () => {
    // 70 ashby boards carry a dotted target such as ambient.ai, so their slug changes from the
    // target to the name; the company that already exists for the board must still be found.
    expect(boardCompanySlug("ambient.ai", "Ambient")).toBe("ambient");
    expect(boardCompanySlug("iwoca.co.uk", "iwoca")).toBe("iwoca");
    expect(boardCompanySlug("rivet.dev/careers", "Rivet")).toBe("rivet");
  });

  it("falls back to the employer name for host- and path-shaped targets", () => {
    expect(boardCompanySlug("ebwg.fa.us2.oraclecloud.com:CX", "ACI Worldwide")).toBe(
      "aci-worldwide"
    );
    expect(boardCompanySlug("checkmarx/C0.008", "Checkmarx")).toBe("checkmarx");
    expect(boardCompanySlug("aparajitha.zohorecruit.in", "Aparajitha Corporate Services Private Limited")).toBe(
      "aparajitha-corporate-services-private-limited"
    );
    expect(boardCompanySlug("www.4basecare.com/careers", "4baseCare")).toBe("4basecare");
    expect(boardCompanySlug("", "Acme")).toBe("acme");
  });
});
