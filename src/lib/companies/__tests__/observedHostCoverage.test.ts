import { describe, expect, it } from "vitest";
import { isAtsHost, isAtsImageUrl } from "../atsImageHosts";
import observed from "../../../../data/observed-apply-hosts.json";

/**
 * The deny-list must cover every host the corpus actually sees used by many employers (13 Dec 2026).
 *
 * The registry test next door only knows the ATS *types* we scheduled. Comeet reached fifty cards without being a
 * type at all, so the class that bit us is "a platform that appears in apply URLs", and the only way to catch it
 * before a screenshot is to derive the set from the URLs rather than from memory.
 *
 * `data/observed-apply-hosts.json` is that measurement: active jobs grouped by apply/source host, kept where the
 * host is used by at least `threshold_companies` distinct employers. That threshold is what separates a vendor from
 * one employer's own CDN - a company's own site is one company.
 *
 * Regenerate with `npx tsx scripts/report-observed-apply-hosts.ts` and commit the file.
 */
const THRESHOLD = (observed as { threshold_companies: number }).threshold_companies;
const HOSTS = (observed as { hosts: { host: string; companies: number; jobs: number }[] }).hosts;

describe("observed apply hosts are denied", () => {
  it("has a usable snapshot", () => {
    expect(HOSTS.length).toBeGreaterThan(0);
    expect(THRESHOLD).toBeGreaterThan(0);
    // A snapshot that quietly emptied would make this suite pass forever.
    expect(HOSTS.every((h) => h.companies >= THRESHOLD)).toBe(true);
  });

  it.each(HOSTS.map((h) => [h.host, h.companies, h.jobs] as const))(
    "denies %s (%i companies, %i jobs)",
    (host, companies) => {
      expect(companies).toBeGreaterThanOrEqual(THRESHOLD);
      expect(isAtsHost(host), `${host} is used by ${companies} employers and is not on the deny-list`).toBe(true);
      expect(isAtsImageUrl(`https://${host}/logo.png`)).toBe(true);
    }
  );

  it("still allows an employer's own host", () => {
    for (const host of ["sunbit.com", "redwoodmaterials.com", "accenture.com"]) {
      expect(isAtsHost(host)).toBe(false);
    }
  });
});
