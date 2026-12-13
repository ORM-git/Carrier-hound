import { describe, expect, it } from "vitest";
import { categoryFilterSpec, matchesCategorySpec } from "../categoryTitleFallback";
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";

/**
 * The two slugs the taxonomy declares and ingestion never writes (13 Dec).
 *
 * `cyber-security` and `mobile-dev` are canonical slugs, but detectCategory never emits either: security titles land
 * in devops, mobile titles in engineering. So the strict value match returned nothing, and the never-empty widening
 * that keeps the feed from dead-ending filled the page with other categories' jobs - measured live on 13 Dec,
 * category=cyber-security answered 25 rows from ai, devops, engineering, other, product and program-management.
 *
 * The bridge answers those two URLs from the rows that exist, by whole-word title terms only. These tests pin both
 * halves: the rows that belong, and the ones that must never appear. Physical security is the false friend that
 * matters most - a "Security Officer" is a guard, not an infosec engineer - and "mobile" is a place name and a kind
 * of home before it is a platform.
 */
describe("cyber-security is answered from the rows that exist", () => {
  const spec = categoryFilterSpec("cyber-security")!;

  it("carries terms even though the general fallback is off", () => {
    expect(spec.terms.length).toBeGreaterThan(0);
    expect(spec.categories).toContain("cyber-security");
  });

  it.each([
    ["devops", "Senior Security Engineer"],
    ["devops", "Cyber Security Analyst"],
    ["devops", "Staff Security Engineer (Data Security Engineering)"],
    ["other", "Information Security Analyst"],
    ["engineering", "Application Security Engineer"],
    ["other", "Chief Information Security Officer (CISO)"],
  ])("%s / %s belongs", (category, title) => {
    expect(matchesCategorySpec({ category, title }, spec)).toBe(true);
  });

  it.each([
    // physical security: the guard family, which is not infosec whatever it is tagged
    ["devops", "Security Officer"],
    ["other", "Armed Security Floater"],
    ["devops", "Security Guard - Night Shift"],
    ["construction-trades", "Security Technician"],
    ["hospitality", "Security Concierge"],
    ["logistics", "Loss Prevention Officer"],
    ["other", "Door Supervisor"],
    // and a title with no security word at all
    ["devops", "Platform Engineer"],
  ])("%s / %s must not belong", (category, title) => {
    expect(matchesCategorySpec({ category, title }, spec)).toBe(false);
  });
});

describe("mobile-dev is answered from the rows that exist", () => {
  const spec = categoryFilterSpec("mobile-dev")!;

  it.each([
    ["engineering", "Mobile Developer"],
    ["engineering", "Senior Mobile Engineer (iOS), Global Payments"],
    ["engineering", "iOS Engineer"],
    ["engineering", "Android Developer"],
    ["other", "React Native Developer"],
    ["engineering", "Flutter Developer"],
  ])("%s / %s belongs", (category, title) => {
    expect(matchesCategorySpec({ category, title }, spec)).toBe(true);
  });

  it.each([
    // "mobile" is a place and a kind of home before it is a platform
    ["sales", "Mobile Home Sales Consultant"],
    ["operations", "Store Manager - Mobile, AL"],
    ["marketing", "Mobile Marketing Manager"],
    ["engineering", "Backend Engineer"],
    // and it is a qualifier on a clinical, trades, field-service or product role before it is a platform. Measured
    // live on 13 Dec: six of the 25 rows the chip served were these, because the old filter matched the bare word.
    ["healthcare", "Mobile Phlebotomist - PRN"],
    ["healthcare", "Mobile Nurse Practitioner/Physician Assistant"],
    ["healthcare", "CASAC-T Counselor/Case Manager - Mobile Medication Unit"],
    ["construction-trades", "Mobile Semi-Trailer Technician/Service Mechanic"],
    ["construction-trades", "Field Service Technician - Mobile"],
    ["product", "Sr Product Manager I - Fusus Mobile"],
    // "mobile app" alone was still a qualifier: a product manager and a designer of a mobile app are not mobile devs
    ["product", "Sr. Product Manager, Mobile App"],
    ["design", "Product Designer - Mobile App"],
  ])("%s / %s must not belong", (category, title) => {
    expect(matchesCategorySpec({ category, title }, spec)).toBe(false);
  });

  it.each([
    ["engineering", "Mobile App Developer"],
    ["engineering", "Mobile Application Engineer"],
    ["engineering", "Mobile App Engineer"],
    // The plural forms are here because they are the one way this term list could take reach away rather than noise
    // away: both matched the bare "mobile app" the list no longer carries, and a whole-word match does not reach them.
    ["engineering", "Mobile Apps Developer"],
    ["engineering", "Mobile Applications Engineer"],
  ])("%s / %s belongs, because the role phrase is in the title", (category, title) => {
    expect(matchesCategorySpec({ category, title }, spec)).toBe(true);
  });
});

describe("every other slug keeps the flag's answer", () => {
  // The bridge is two slugs wide on purpose. Turning the terms on generally is what padded pages with rows that
  // belong to another category, which is the defect CATEGORY_TITLE_FALLBACK_ENABLED=false fixed on 12 Dec.
  // Every canonical slug, not a sample: the risk this guards is the bridge quietly becoming the general fallback,
  // and a hand-written list stays green while a slug that is not on it grows terms. The two bridged slugs are the
  // only exceptions, and categorySpecAgreement.test.ts pins them as the written-down exception.
  it("every canonical slug except the two bridged ones carries no terms", () => {
    const bridged = new Set(["cyber-security", "mobile-dev"]);
    const offenders: string[] = [];
    for (const c of CANONICAL_CATEGORIES) {
      if (bridged.has(c.slug)) continue;
      const spec = categoryFilterSpec(c.slug);
      if (spec && spec.terms.length > 0) offenders.push(c.slug);
    }
    expect(offenders).toEqual([]);
    expect(CANONICAL_CATEGORIES.length).toBeGreaterThan(20);
  });

  it("a healthcare row whose title says Nurse is not healthcare by the spec, only by its value", () => {
    const spec = categoryFilterSpec("healthcare")!;
    expect(matchesCategorySpec({ category: "other", title: "Registered Nurse" }, spec)).toBe(false);
    expect(matchesCategorySpec({ category: "healthcare", title: "Anything At All" }, spec)).toBe(true);
  });
});
