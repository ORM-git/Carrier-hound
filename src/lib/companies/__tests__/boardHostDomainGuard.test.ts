import { describe, expect, it } from "vitest";
import { isAtsHost } from "../atsImageHosts";
import { deriveCompanyDomain } from "../logoResolver";
import { extractDomainFromUrl, logoCandidatesFor } from "../../../components/CompanyLogo";

/**
 * A board host is never an employer's own domain (13 Dec 2026).
 *
 * Page 1 of the live feed rendered `https://unavatar.io/comeet.com?fallback=false` on 50 of 75 cards: the job's
 * apply URL was on comeet.com, the render-time fallback derived a domain from it, and the platform's own favicon
 * became the employer's logo. The pilot that found these had rejected board hosts in its own rule and the product
 * had no such list, which is how the two disagreed. These tests pin the one list both now read.
 */
const BOARD_HOSTS = [
  "www.comeet.com",
  "eofd.fa.us6.oraclecloud.com",
  "kaskaid-careers.careerplug.com",
  "scimplify.keka.com",
  "acme.greythr.com",
  "acme.freshteam.com",
  "jobs.lever.co",
  "job-boards.greenhouse.io",
  "jobs.ashbyhq.com",
  "apply.workable.com",
];

const EMPLOYER_HOSTS = ["sunbit.com", "redwoodmaterials.com", "stripe.com", "accenture.com", "example-employer.in"];

describe("the shared board-host list", () => {
  it.each(BOARD_HOSTS)("treats %s as a board host", (host) => {
    expect(isAtsHost(host)).toBe(true);
  });

  it.each(EMPLOYER_HOSTS)("leaves the employer host %s alone", (host) => {
    expect(isAtsHost(host)).toBe(false);
  });

  it("does not match a lookalike that merely contains a board brand", () => {
    expect(isAtsHost("notcomeet.com")).toBe(false);
    expect(isAtsHost("comeet.com.example.org")).toBe(false);
  });
});

describe("the render-time domain fallback", () => {
  it("yields no domain for a Comeet apply URL, so the card gets a tile", () => {
    expect(
      extractDomainFromUrl(
        "https://www.comeet.com/jobs/sunbit/37.001/sr_-manager-technical-accounting--financial-reporting/0A.478"
      )
    ).toBe("");
  });

  it("yields no unavatar candidate when the only host available is a board", () => {
    const { domain, candidates } = logoCandidatesFor({
      company: "Sunbit",
      applyUrl: "https://www.comeet.com/jobs/sunbit/37.001/role/0A.478",
      sourceUrl: "https://www.comeet.com/jobs/sunbit/37.001/role/0A.478",
      logoUrl: null,
      companyLogoUrl: null,
      domain: null,
    });
    expect(domain).toBe("");
    expect(candidates).toEqual([]);
  });

  it("still uses the employer's own host when the job has one", () => {
    const { domain, candidates } = logoCandidatesFor({
      company: "Sunbit",
      applyUrl: "https://sunbit.com/careers/123",
      logoUrl: null,
      companyLogoUrl: null,
      domain: null,
    });
    expect(domain).toBe("sunbit.com");
    expect(candidates).toEqual(["https://unavatar.io/sunbit.com?fallback=false"]);
  });
});

describe("deriveCompanyDomain refuses to hand out a board host", () => {
  it("ignores a stored board-host domain and falls through to nothing", () => {
    expect(deriveCompanyDomain({ domain: "comeet.com" } as any, [])).toBeNull();
  });

  it("ignores a job apply URL on a board host", () => {
    expect(
      deriveCompanyDomain({} as any, [
        { apply_url: "https://www.comeet.com/jobs/sunbit/37.001/role/0A.478", source_url: null } as any,
      ])
    ).toBeNull();
  });

  it("still returns the employer's own domain from a job URL", () => {
    expect(
      deriveCompanyDomain({} as any, [{ apply_url: "https://sunbit.com/careers/123", source_url: null } as any])
    ).toBe("sunbit.com");
  });

  it("skips a board host and takes the next usable candidate rather than giving up", () => {
    expect(
      deriveCompanyDomain({ domain: "keka.com" } as any, [
        { apply_url: "https://acme.com/jobs/1", source_url: null } as any,
      ])
    ).toBe("acme.com");
  });
});
