import { describe, expect, it } from "vitest";
import { isAtsHost, isAtsImageUrl } from "../atsImageHosts";
import { EMPLOYER_ATS_SOURCE_TYPES } from "../../jobs/atsSourceTypes";

/**
 * Every scheduled ATS must have a covering host keyword (13 Dec 2026).
 *
 * The deny-list is hand-written, so it can only be as complete as whoever last added a vendor. Measured on main: the
 * list had no entry for `keka.com`, `gem.com`, `careerplug.com`, `comeet.com` or `manatal.com`, and covered Paylocity
 * only on the exact host `recruiting.paylocity.com`. End to end, `isAtsImageUrl` on a Keka-hosted image returned
 * false, so a board platform's own thumbnail was accepted as the employer's logo - 2,289 boards whose vendor domain
 * the list did not deny.
 *
 * This test derives the required set from the registry instead: every type in EMPLOYER_ATS_SOURCE_TYPES needs a
 * vendor host that the list denies, and adding a vendor to the registry without covering its host fails here rather
 * than on a screenshot.
 */
const VENDOR_HOST: Record<string, string> = {
  greenhouse: "boards.greenhouse.io",
  lever: "jobs.lever.co",
  ashby: "jobs.ashbyhq.com",
  smartrecruiters: "jobs.smartrecruiters.com",
  recruitee: "acme.recruitee.com",
  workable: "apply.workable.com",
  breezy: "acme.breezy.hr",
  teamtailor: "acme.teamtailor.com",
  personio: "acme.jobs.personio.de",
  bamboohr: "acme.bamboohr.com",
  join: "join.com",
  gem: "jobs.gem.com",
  keka: "abcoffee.keka.com",
  zoho_recruit: "acme.zohorecruit.com",
  jazzhr: "acme.applytojob.com",
  rippling: "ats.rippling.com",
  eightfold: "acme.eightfold.ai",
  oracle: "acme.fa.us6.oraclecloud.com",
  pinpoint: "acme.pinpointhq.com",
  icims: "acme.icims.com",
  successfactors: "acme.successfactors.com",
  kula: "kula.ai",
  comeet: "www.comeet.com",
  paylocity: "careers.paylocity.com",
  manatal: "app.manatal.com",
  careerplug: "acme.careerplug.com",
  softgarden: "acme.softgarden.io",
  greythr: "acme.greythr.com",
  freshteam: "acme.freshteam.com",
  recruiterbox: "acme.recruiterbox.com",
};

describe("every scheduled ATS has a covering host keyword", () => {
  it("has a vendor host recorded for every type in the registry", () => {
    const unmapped = EMPLOYER_ATS_SOURCE_TYPES.filter((t) => !VENDOR_HOST[t]);
    // The message names the vendor, so the fix is one line rather than an investigation.
    expect(unmapped, `add a VENDOR_HOST entry for: ${unmapped.join(", ")}`).toEqual([]);
  });

  it.each(EMPLOYER_ATS_SOURCE_TYPES)("denies a %s board host", (type) => {
    const host = VENDOR_HOST[type];
    expect(host, `no vendor host mapped for ${type}`).toBeTruthy();
    expect(isAtsHost(host)).toBe(true);
    // The real shape of the bug: a board's own image must not be accepted as the employer's logo.
    expect(isAtsImageUrl(`https://${host}/careers/content/images/logo.png`)).toBe(true);
  });

  it("has no vendor host mapped that the registry does not have", () => {
    const stale = Object.keys(VENDOR_HOST).filter((t) => !(EMPLOYER_ATS_SOURCE_TYPES as readonly string[]).includes(t));
    expect(stale, `remove VENDOR_HOST entries for retired types: ${stale.join(", ")}`).toEqual([]);
  });
});
