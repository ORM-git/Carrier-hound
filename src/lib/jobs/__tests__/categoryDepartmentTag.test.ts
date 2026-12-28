import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * A department label is a hint, not a verdict.
 *
 * Owner, 14 Dec: three engineering roles sat under Marketing & Growth, each tagged marketing and each scoring 99% for
 * him. All three came from our rules, not from a board category - the boards carry no category - and the department
 * label the adapter passes as a tag was enough to win:
 *
 *   Coface "Software Engineer"                    department "Strategy and Marketing - 003", function "Engineering"
 *   Marrina "Frontend Engineer - SaaS Maintenance" departmentLabel "MARKETING"
 *   Forterro "Software Engineers - Join our Engineering Talent Community"  no department needed: the title's word
 *                                                                          "Community" matched the marketing rule
 *
 * So the rule is: a title that names a technical discipline is not outvoted by a department label that contradicts it,
 * and a word that names a community or a medium is not a discipline. The rows below are the cases, and the last two
 * are the ones that must not regress.
 */
describe("a department label against a technical title", () => {
  it("keeps Coface's Software Engineer in engineering, though the department says Strategy and Marketing", () => {
    expect(detectCategory("Software Engineer", ["Strategy and Marketing - 003"])).toBe("engineering");
  });

  it("keeps Marrina's Frontend Engineer in engineering, though the department label is MARKETING", () => {
    expect(detectCategory("REMOTE (INDIA):  Frontend Engineer - SaaS Maintenance", ["MARKETING"])).toBe("engineering");
  });

  it("does not put Forterro's talent-community role in marketing: 'community' is not a discipline", () => {
    const category = detectCategory("Software Engineers - Join our Engineering Talent Community", []);
    expect(category).not.toBe("marketing");
    // 15 Dec: it used to land in hr, on the word "talent", which was a different and smaller wrong. "Talent
    // Community" is a sourcing funnel rather than a job, so the hr branch no longer reads it as a discipline and the
    // row is now engineering, which is what the title says.
    expect(category).toBe("engineering");
  });

  it("does not let a recruitment-event label override the role", () => {
    expect(detectCategory("Customer Success Manager (Recruitment Event)")).toBe("customer-support");
    expect(detectCategory("Customer Success Manager")).toBe("customer-support");
  });
  it("preserves genuine recruitment roles when an event label is removed", () => {
    expect(detectCategory("Recruiting Coordinator")).toBe("hr");
    expect(detectCategory("Recruitment Manager (Recruitment Event)")).toBe("hr");
  });
  it("preserves a discipline inside a parenthetical containing an event label", () => {
    expect(detectCategory("Quality Inspector (Welding, Recruitment Event)")).toBe("construction-trades");
  });
  it("does not treat a community engineer as a marketing role", () => {
    expect(detectCategory("Community Engineer", [])).toBe("engineering");
  });

  it("still classifies a real community role as marketing", () => {
    expect(detectCategory("Community Manager", [])).toBe("marketing");
    expect(detectCategory("Head of Community", [])).toBe("marketing");
  });

  it("still lets a marketing title win on its own words", () => {
    expect(detectCategory("Content Marketing Manager", [])).toBe("marketing");
    expect(detectCategory("Growth Engineer", [])).toBe("marketing");
    expect(detectCategory("SEO Specialist", [])).toBe("marketing");
  });

  it("no longer lets a department tag decide a silent title", () => {
    // 15 Dec, reversed on the measurement: a department tag used to be enough when the title said nothing, and that
    // is how 6,108 active marketing rows ended up with no marketing word in their title (Physical Therapist,
    // Warehouse Worker, Paralegal, Zamboni Driver, Finance Officer). The tag is not a vote any more; a title that
    // names no discipline lands in 'other', which is the honest bucket for it. The trade is deliberate: precision
    // over recall, until the description can be read at ingest.
    expect(detectCategory("Programme Associate", ["Marketing"])).toBe("other");
  });
});
