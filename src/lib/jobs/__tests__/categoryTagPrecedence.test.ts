import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

// The tag a board attaches to a row is a department label, and a department label is not a role. On 28 Dec the
// customer-success rows were landing in hr because the board tagged them "Recruitment", and a
// "Staff Software Engineer (SmartRecruiters)" was landing in hr because the title carried the board's name in a
// parenthetical. Both are the same defect: metadata outvoting the title.
//
// The rule is not "the tag never counts" and it is not "drop every parenthetical". Both were measured:
//   - the tag still decides when the title names no role (Coordinator, Office Manager, People Operations Lead are
//     operations on the title alone, and an HR Coordinator is genuinely hr);
//   - dropping every parenthetical costs a real role word - "Quality Inspector (Welding, Recruitment Event)" came
//     back qa-testing instead of construction-trades.
// So: the title wins when it names a specific role, the tag keeps the vote when the title names a generic bucket, and
// a parenthetical that carries a specialisation stays.

describe("a department tag cannot outvote a role the title names", () => {
  it.each([
    ["Customer Success Manager (Recruitment Event)", "Recruitment", "customer-support"],
    ["Customer Success Manager", "Recruitment", "customer-support"],
    ["Software Engineer", "Human Resources", "engineering"],
  ])("%s with tag %s -> %s", (title, tag, expected) => {
    expect(detectCategory(title, [tag])).toBe(expected);
  });

  // Doc row 549. The board's name in a parenthetical is metadata, not a role and not a specialisation.
  it("a trailing parenthetical naming a job board is metadata", () => {
    expect(detectCategory("Staff Software Engineer (SmartRecruiters)")).toBe("engineering");
  });

  // LinkedIn and Indeed are absent on purpose: the source-policy audit treats either name in active code as an
  // active path for a blocked source. Listing them here reds test_activation_preflight.
  it.each([
    "smartrecruiters",
    "greenhouse",
    "lever",
    "workday",
    "ashby",
    "naukri",
    "foundit",
    "instahyre",
    "cutshort",
  ])("a title suffixed with (%s) classifies on the title", (board) => {
    expect(detectCategory(`Data Analyst (${board})`)).toBe("data");
  });
});

describe("the tag keeps its vote when the title names only a generic bucket", () => {
  it.each([
    ["Coordinator", "Human Resources"],
    ["Office Manager", "Human Resources"],
    ["People Operations Lead", "Human Resources"],
  ])("%s with tag %s stays hr", (title, tag) => {
    expect(detectCategory(title, [tag])).toBe("hr");
  });

  it.each([
    ["Recruiter", "Human Resources"],
    ["Recruiting Coordinator", "Recruitment"],
  ])("a real recruitment role, %s with tag %s, stays hr", (title, tag) => {
    expect(detectCategory(title, [tag])).toBe("hr");
  });
});

describe("a parenthetical that carries a specialisation is a role word and stays", () => {
  it("Quality Inspector (Welding, Recruitment Event) stays construction-trades, with and without the tag", () => {
    expect(detectCategory("Quality Inspector (Welding, Recruitment Event)")).toBe("construction-trades");
    expect(detectCategory("Quality Inspector (Welding, Recruitment Event)", ["Recruitment"])).toBe(
      "construction-trades",
    );
  });

  it("a customer-success title with an event label and no tag stays customer-support", () => {
    expect(detectCategory("Customer Success Manager (Recruitment Event)")).toBe("customer-support");
  });
});

describe("titles that already answered keep their answer", () => {
  it.each([
    ["Marketing Manager", "Sales", "marketing"],
    ["Affiliate Partnerships Manager", undefined, "marketing"],
    ["Enterprise Security Sales Specialist", undefined, "sales"],
    ["Platform Partnerships Manager", undefined, "sales"],
  ])("%s (tag %s) stays %s", (title, tag, expected) => {
    expect(detectCategory(title, tag ? [tag] : [])).toBe(expected);
  });
});
