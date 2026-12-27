import { describe, expect, it } from "vitest";
import { CATEGORY_TITLE_FALLBACK_TERMS, TERM_LIST_CATEGORY_SLUGS } from "@/lib/jobs/categoryTitleFallback";

/**
 * A canonical chip expands into group slugs ("mobile-dev" into mobile, ios, android, flutter, react-native).
 * Those members used to fall through to the raw `title.ilike.%slug%` else, which is how the live API served
 * "Agentic AI Engineer (Engineering, Web&Mobile Team)" under mobile-dev, "Data Center Technician" under
 * data-analytics and "Senior Product Marketing Manager - AI Security" under cyber-security.
 *
 * A member now has to appear in the term list, so the match is a whole phrase instead of a substring.
 */
const matches = (slug: string, title: string) =>
  (CATEGORY_TITLE_FALLBACK_TERMS[slug] ?? []).some((term) =>
    new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(title)
  );

describe("the slugs a chip expands into have a term list", () => {
  it.each(["data", "data-science", "analytics", "business-intelligence", "bi", "security", "infosec", "appsec", "mobile", "ios", "android", "flutter", "react-native"])(
    "%s is in the term-list set",
    (slug) => {
      expect(TERM_LIST_CATEGORY_SLUGS.has(slug)).toBe(true);
    }
  );

  it.each([
    ["mobile", "Agentic AI Engineer (Engineering, Web&Mobile Team)"],
    ["data", "Data Center Technician - Afton, TX"],
    ["security", "Senior Product Marketing Manager - AI Security"],
    ["mobile", "Senior Mobile SDK Engineer"],
    ["mobile", "Clinical Partnerships Manager - Mobile, AL"],
    ["data", "Data Collector"],
    ["security", "Security Guard - Full time - ADESA Franklin"],
  ])("no longer matches %s on the noise title: %s", (slug, title) => {
    expect(matches(slug, title)).toBe(false);
  });

  it.each([
    ["mobile", "Senior Software Engineer, Android"],
    ["mobile", "iOS Developer (x,f,m)"],
    ["mobile", "Senior Mobile React Native Developer"],
    ["data", "Principal Data Engineer"],
    ["data", "Staff Data Scientist"],
    ["security", "Staff Product Security Engineer"],
    ["security", "Senior Cybersecurity Analyst"],
    ["security", "Cyber Defense & Response Engineer"],
  ])("still matches %s on the real title: %s", (slug, title) => {
    expect(matches(slug, title)).toBe(true);
  });

  it("keeps every member phrase-only, with no bare slug word that would match a place or a department", () => {
    for (const slug of ["data", "mobile", "security"]) {
      expect(CATEGORY_TITLE_FALLBACK_TERMS[slug]).not.toContain(slug);
    }
  });
});
