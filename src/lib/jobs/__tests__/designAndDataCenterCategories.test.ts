import { describe, expect, it } from "vitest";
import { detectCategory } from "../../../../scripts/utils/sanitizer";

/**
 * Two collisions inside a category (13 Dec), both visible to a reader who picks a filter.
 *
 * 1. "design" held two unrelated disciplines. An engineering title that happens to contain the word "design" was
 *    classified as visual design, while the same discipline without that word went to engineering:
 *    "Structural Design Engineer" -> design, "Site Civil Engineer - Steel Structures" -> engineering. Measured on
 *    jobs_public: 3,606 of 13,328 active design rows carry an engineering-design title.
 *
 * 2. "data center" is a building. 1,132 active rows in `data` are data-center technicians and facilities roles, and
 *    the phrase appears in 1,769 rows across ten categories.
 *
 * The false friends are pinned here too, because both rules are narrow on purpose: a place-word blacklist would take
 * "site reliability" and "data warehouse" with it, and a design-word guard that ignored the discipline would move
 * "Product Designer" and "UX Designer" out of the category readers expect them in.
 */
describe("design holds one discipline, and data center is a building", () => {
  describe("engineering design goes to engineering", () => {
    const engineering: string[] = [
      "Structural Design Engineer",
      "Structural Design Engineer II",
      "Civil Structural Design Engineer - Nuclear",
      "Structural Design Engineer (Entry-Level)",
      "Senior Structural Design Engineer - Mid-Level - Chicago Office",
      "Hardware Design Engineer",
      "PCB Design Engineer",
      "VLSI Design Engineer",
      "Mechanical Design Engineer",
      "Electrical Design Engineer",
      "Semiconductor Design Engineer",
      "HVAC Design Engineer",
      "Piping Design Engineer",
    ];
    for (const title of engineering) {
      it(`${title} -> engineering`, () => {
        expect(detectCategory(title)).toBe("engineering");
      });
    }
  });

  describe("visual and product design stay in design", () => {
    const design: string[] = [
      "Product Designer",
      "Senior Product Designer",
      "UI/UX Designer",
      "UX Designer",
      "Visual Designer",
      "Graphic Designer",
      "Senior Production Designer - Advertising",
      "Digital Marketing Designer",
      "Interaction Designer",
      "Motion Designer",
      "Brand Designer",
    ];
    for (const title of design) {
      it(`${title} -> design`, () => {
        expect(detectCategory(title)).toBe("design");
      });
    }
  });

  describe("a data center is a facility", () => {
    const facility: string[] = [
      "Data Center Technician",
      "Critical Facilities Technician - Data Center (Night Shift)",
      "Data Center Operations Manager",
      "Data Centre Engineer",
    ];
    for (const title of facility) {
      it(`${title} -> operations`, () => {
        expect(detectCategory(title)).toBe("operations");
      });
    }
  });

  describe("the data rules it must not take", () => {
    const data: string[] = [
      "Data Engineer",
      "Senior Data Engineer",
      "Data Warehouse Engineer",
      "Data Analyst",
      "Data Scientist",
      "Big Data Engineer",
    ];
    for (const title of data) {
      it(`${title} is not operations`, () => {
        expect(detectCategory(title)).not.toBe("operations");
      });
    }
  });

  describe("the devops rows the place-word rule would have broken", () => {
    it("Site Reliability Engineer stays devops", () => {
      expect(detectCategory("Site Reliability Engineer")).toBe("devops");
    });
    it("Senior Site Reliability Engineer stays devops", () => {
      expect(detectCategory("Senior Site Reliability Engineer")).toBe("devops");
    });
  });
});

describe("the two rows the guard used to drop to 'other'", () => {
  // Named because the keeper traced them: the design branch skipped on any engineering discipline word, and the
  // engineering branch needs the word "design", so these two left design and landed in 'other'. Requiring the design
  // word in the engineering-design rule keeps both where they were.
  it("Director, UX - Hardware stays design", () => {
    expect(detectCategory("Director, UX - Hardware")).toBe("design");
  });
  it("Master - Elektro- und Informationstechnik Analog Chipdesign stays design", () => {
    expect(detectCategory("Master - Elektro- und Informationstechnik Analog Chipdesign")).toBe("design");
  });
  it("neither title reaches 'other'", () => {
    expect(detectCategory("Director, UX - Hardware")).not.toBe("other");
    expect(detectCategory("Master - Elektro- und Informationstechnik Analog Chipdesign")).not.toBe("other");
  });
});

describe("a discipline named at a data center keeps its own branch", () => {
  it("Construction Project Safety Advisor - Data Center is construction-trades", () => {
    expect(detectCategory("Construction Project Safety Advisor - Data Center")).toBe("construction-trades");
  });
  it("Recruiter, Data Center Infrastructure is not claimed by the facility rule", () => {
    // It is devops today through the existing 'infrastructure' branch, which is not this rule's business. What this
    // pins is that the facility rule does not take a title whose real discipline is named: the role list it requires
    // has no "recruiter" in it.
    expect(detectCategory("Recruiter, Data Center Infrastructure")).not.toBe("operations");
  });
});
