import { describe, expect, it } from "vitest";
import { parseResumeText, splitEducationLine } from "../parser";

/**
 * Owner report 9 Dec, tested live on the Pro account with a real PDF: a single education line
 * became EXPERIENCE Position #3 ("B.Tech" at "Computer Science and Engineering"), the education
 * block itself was wrong, and the review screen showed it. The line below is that line.
 */
const OWNER_EDUCATION_LINE = "B.Tech, Computer Science and Engineering, VIT Vellore, 2014 - 2018. CGPA 8.6/10";

const RESUME = [
  "Priya Sharma",
  "priya.sharma@example.com | +91 98765 43210",
  "Bengaluru, Karnataka, India",
  "",
  "Summary",
  "Product manager with 8 years building consumer products.",
  "",
  "Experience",
  "Senior Product Manager, Acme Corp, 2019 - Present",
  "Led the payments platform and grew activation by 18%.",
  "Product Manager, Beta Ltd, 2016 - 2019",
  "Shipped the mobile app and owned the roadmap.",
  "",
  "Education",
  OWNER_EDUCATION_LINE,
  "",
  "Skills",
  "Python, SQL, GitHub, GitHub Actions",
].join("\n");

describe("resume section boundaries (owner report 9 Dec)", () => {
  it("a degree line is never a job", () => {
    const { profile } = parseResumeText(RESUME);
    expect(profile.experience).toHaveLength(2);
    for (const exp of profile.experience) {
      const text = `${exp.role} ${exp.company}`.toLowerCase();
      expect(text).not.toContain("b.tech");
      expect(text).not.toContain("computer science");
      expect(text).not.toContain("vit");
      expect(exp.startDate).not.toBe("2014");
    }
  });

  it("the education block reads the line: degree, institution and the END year", () => {
    const { profile } = parseResumeText(RESUME);
    expect(profile.education).toHaveLength(1);
    const edu = profile.education[0];
    expect(edu.degree).toBe("B.Tech, Computer Science and Engineering");
    expect(edu.institution).toBe("VIT Vellore");
    expect(edu.year).toBe("2018");
    // The old code stripped only the years, leaving a dangling ", - ." in the degree field.
    expect(edu.degree).not.toMatch(/,\s*[-–—]\s*\./);
    expect(edu.degree).not.toContain("CGPA");
    expect(edu.needsReview).toBe(false);
  });

  it("splitEducationLine handles the line on its own", () => {
    expect(splitEducationLine(OWNER_EDUCATION_LINE)).toEqual({
      degree: "B.Tech, Computer Science and Engineering",
      institution: "VIT Vellore",
      year: "2018",
    });
    expect(splitEducationLine("Master of Science in Data Science, IIT Madras, 2020")).toEqual({
      degree: "Master of Science in Data Science",
      institution: "IIT Madras",
      year: "2020",
    });
  });

  it("a resume with no headings still reads its jobs (unchanged behaviour)", () => {
    const flat = ["Senior Engineer, Acme Corp, 2019 - 2021", "Built the billing service."].join("\n");
    const { profile } = parseResumeText(flat);
    expect(profile.experience).toHaveLength(1);
    expect(profile.experience[0].startDate).toBe("2019");
    expect(profile.experience[0].endDate).toBe("2021");
  });

  it("a degree line without an education heading stays a position flagged for review", () => {
    // Changed in QA2 round 5 (9 Dec), old assertion: toHaveLength(0). The owner's decision is that the
    // experience loop never silently drops a line: a degree line that also names an organisation and
    // carries dates is ambiguous, so it stays as a position with needsReview set for the user to correct.
    // A phantom position is visible and fixable; a vanished job leaves nothing to notice.
    const noHeading = ["Rahul Verma", "B.Sc Computer Science, Delhi University, 2015 - 2018"].join("\n");
    const { profile } = parseResumeText(noHeading);
    expect(profile.experience).toHaveLength(1);
    expect(profile.experience[0].needsReview).toBe(true);
  });
});

/**
 * QA2, 9 Dec: the first version of the degree guard deleted real positions on resumes that DO have
 * headings, because a bare "master" and a bare "be" matched job lines. These three cases are the ones
 * the original five missed, which is why they all passed on a tree that dropped a Scrum Master job.
 */
const RESUME_WITH_MASTER_AND_BE = [
  "Ravi Kumar",
  "",
  "Experience",
  "Scrum Master, Acme Corp, 2021 - 2023",
  "Ran three teams and the release calendar.",
  "Master Data Analyst, Beta Ltd, 2018 - 2021",
  "Owned the vendor master and the reporting layer.",
  "Support Engineer (be part of a 24x7 rota), Acme Corp, 2020 - 2022",
  "Handled tier two tickets.",
  "",
  "Education",
  "B.Tech, Computer Science and Engineering, VIT Vellore, 2014 - 2018",
  "",
  "Skills",
  "SQL, Jira",
].join("\n");

/**
 * Row 183: the parser knew the Languages heading only to end the block above it, so a resume's own languages were kept
 * nowhere but the raw text. They are read now, and only they: Interests, Hobbies and References share the heading entry
 * that makes Languages a section at all, so a list built from that entry would call a hobby a language.
 */
describe("languages are read, and only languages (row 183)", () => {
  const RESUME_WITH_LANGUAGES = [
    "Priya Sharma",
    "priya.sharma@example.com",
    "Education",
    OWNER_EDUCATION_LINE,
    "Languages",
    "English, Hindi, Marathi",
    "Interests",
    "Cricket, Classical music",
    "References",
    "Available on request",
  ].join("\n");

  it("the Languages block gives its three languages", () => {
    const { profile } = parseResumeText(RESUME_WITH_LANGUAGES);
    expect(profile.languages).toEqual(["English", "Hindi", "Marathi"]);
  });

  it("Interests and References do not enter the list", () => {
    const { profile } = parseResumeText(RESUME_WITH_LANGUAGES);
    const kept = profile.languages ?? [];
    expect(kept).not.toContain("Cricket");
    expect(kept).not.toContain("Classical music");
    expect(kept).not.toContain("Available on request");
  });
});

describe("degree guard does not delete real positions (QA2, 9 Dec)", () => {
  it("a job title containing Master stays a position", () => {
    const { profile } = parseResumeText(RESUME_WITH_MASTER_AND_BE);
    const roles = profile.experience.map((e) => e.role);
    expect(roles.some((r) => /scrum master/i.test(r))).toBe(true);
    expect(roles.some((r) => /master data analyst/i.test(r))).toBe(true);
  });

  it("a job line containing the word be stays a position", () => {
    const { profile } = parseResumeText(RESUME_WITH_MASTER_AND_BE);
    const roles = profile.experience.map((e) => e.role);
    expect(roles.some((r) => /support engineer/i.test(r))).toBe(true);
  });

  it("a bullet containing master does not become an education entry", () => {
    const { profile } = parseResumeText(RESUME_WITH_MASTER_AND_BE);
    for (const edu of profile.education) {
      expect(edu.degree.toLowerCase()).not.toContain("vendor");
      expect(edu.degree.toLowerCase()).not.toContain("scrum");
      expect(edu.degree.toLowerCase()).not.toContain("data analyst");
    }
    expect(profile.education).toHaveLength(1);
    expect(profile.education[0].degree).toContain("B.Tech");
    expect(profile.education[0].year).toBe("2018");
  });
});

/**
 * QA2, 9 Dec, second round: uppercase two-letter short forms next to punctuation were treated as degrees,
 * so "Mechanical Engineer (ME), Acme Corp", "Business Analyst (BA)", "BA, Acme Corp" and "Marketing
 * Associate (MA)" were dropped as positions, with no education entry and no review flag. These are QA2's
 * exact strings. Every one of them must stay a position.
 */
const makeResume = (firstRole: string) =>
  [
    "Anita Rao",
    "",
    "Experience",
    firstRole,
    "Delivered the quarterly programme.",
    "Analyst, Beta Ltd, 2016 - 2019",
    "Built the reporting layer.",
    "",
    "Education",
    "B.Tech, Computer Science and Engineering, VIT Vellore, 2012 - 2016",
    "",
    "Skills",
    "SQL, Excel",
  ].join("\n");

describe("two-letter designations are not degrees (QA2, 9 Dec round 2)", () => {
  const cases = [
    "Mechanical Engineer (ME), Acme Corp, 2018 - 2020",
    "Business Analyst (BA), Acme Corp, 2019 - 2021",
    "BA, Acme Corp, 2019 - 2021",
    "Marketing Associate (MA), Acme Corp, 2019 - 2021",
  ];

  for (const role of cases) {
    it(`keeps "${role}" as a position`, () => {
      const { profile } = parseResumeText(makeResume(role));
      expect(profile.experience).toHaveLength(2);
      const roles = profile.experience.map((e) => e.role);
      expect(roles[0]).toBe(role.split(",")[0].trim());
      expect(profile.experience[1].role).toBe("Analyst");
      expect(profile.experience[1].company).toBe("Beta Ltd");
      expect(profile.education).toHaveLength(1);
      expect(profile.education[0].degree).toContain("B.Tech");
    });
  }

  it("still reads a dotted degree and a word-form degree", () => {
    for (const degreeLine of ["B.E. in Electronics, Anna University, 2013 - 2017", "Master of Science in Statistics, Delhi University, 2015 - 2017"]) {
      const resume = ["Anita Rao", "", "Experience", "Analyst, Beta Ltd, 2016 - 2019", "Built reports.", "", "Education", degreeLine].join("\n");
      const { profile } = parseResumeText(resume);
      expect(profile.experience).toHaveLength(1);
      expect(profile.education).toHaveLength(1);
      expect(profile.education[0].degree.length).toBeGreaterThan(2);
    }
  });
});

/**
 * QA2, 9 Dec, round 3: three-or-more-letter bare forms in a designation. These four lines each lost a
 * real position on the previous tree, with no education entry and no review flag. The rule is now
 * inverted: a line carrying a role word is a position, whatever degree token it also contains.
 */
describe("a designation that also names a degree is still a position (QA2 round 3)", () => {
  const cases = [
    "MSc Chemistry Tutor, Acme Coaching, 2019 - 2021",
    "BSc Physics Teacher, Delhi Public School, 2016 - 2019",
    "Lab Assistant (BSc), Acme Labs, 2018 - 2020",
    "Senior Teacher, Acme School (MSc Physics), 2017 - 2019",
  ];

  for (const role of cases) {
    it(`keeps "${role}" as a position`, () => {
      const { profile } = parseResumeText(makeResume(role));
      expect(profile.experience).toHaveLength(2);
      expect(profile.experience[0].role).toBe(role.split(",")[0].trim());
      expect(profile.experience[1].role).toBe("Analyst");
      expect(profile.experience[1].company).toBe("Beta Ltd");
    });
  }

  it("a line that is only a degree with dates is still not a position", () => {
    const resume = [
      "Anita Rao",
      "",
      "Experience",
      "Analyst, Beta Ltd, 2016 - 2019",
      "Built the reporting layer.",
      "",
      "Education",
      "BSc Physics, Delhi University, 2012 - 2015",
    ].join("\n");
    const { profile } = parseResumeText(resume);
    expect(profile.experience).toHaveLength(1);
    expect(profile.experience[0].role).toBe("Analyst");
    expect(profile.education).toHaveLength(1);
    expect(profile.education[0].year).toBe("2015");
  });
});

/**
 * QA2, 9 Dec round 5: 120 title words in two shapes each, 70 of 240 lines lost a position on the
 * previous tree and main lost none. The realistic ones are ordinary Indian resume lines. The failure
 * mode changed with them: a line is only dropped when it is degree-only, and an ambiguous degree line
 * stays a position with the review flag set.
 */
describe("role words that also mention a degree stay positions (QA2 round 5)", () => {
  const cases = [
    "MSc Physics Faculty, Aakash Institute, 2019 - 2021",
    "BSc Computer Instructor, Allen Career Institute, 2016 - 2019",
    "BSc Nursing Incharge, Apollo Hospital, 2018 - 2020",
    "MSc Chemistry QC Chemist, Acme Labs, 2019 - 2021",
    "MSc Statistics Research Associate, Beta Ltd, 2017 - 2020",
    "BSc Physics Demonstrator, Delhi University, 2016 - 2019",
    "BSc Nursing Junior Resident, AIIMS, 2018 - 2020",
  ];

  for (const role of cases) {
    it(`keeps "${role}" as a position`, () => {
      const { profile } = parseResumeText(makeResume(role));
      expect(profile.experience).toHaveLength(2);
      expect(profile.experience[0].role).toBe(role.split(",")[0].trim());
      expect(profile.experience[1].role).toBe("Analyst");
    });
  }

  it("an ambiguous degree line with an organisation stays a position and asks for review", () => {
    const resume = [
      "Anita Rao",
      "",
      "Experience",
      "BSc Physics, Delhi University, 2012 - 2015",
      "Tutored undergraduate physics.",
      "Analyst, Beta Ltd, 2016 - 2019",
      "Built the reporting layer.",
    ].join("\n");
    const { profile } = parseResumeText(resume);
    expect(profile.experience).toHaveLength(2);
    expect(profile.experience[0].needsReview).toBe(true);
    expect(profile.experience[1].needsReview).toBeFalsy();
  });

  it("a heading-less role-word degree line never becomes an education entry", () => {
    const resume = [
      "Anita Rao",
      "MSc Chemistry Tutor, Acme Coaching, 2019 - 2021",
      "Taught organic chemistry to first years.",
      "Analyst, Beta Ltd, 2016 - 2019",
      "Built the reporting layer.",
    ].join("\n");
    const { profile } = parseResumeText(resume);
    for (const edu of profile.education) {
      expect(edu.degree.toLowerCase()).not.toContain("tutor");
      expect(edu.degree.toLowerCase()).not.toContain("coaching");
    }
    expect(profile.experience.some((e) => /tutor/i.test(e.role))).toBe(true);
  });
});

describe("a languages block is not education (row 167, 20 Dec)", () => {
  // Live: a "Languages / English, Hindi, Marathi" block after the education section came back as education entries -
  // the heading as one, the first language as another, both with no institution - and the review screen then refused
  // to save the resume. Measured on the parser at e098a904: three entries, two of them institution-less.
  const WITH_HEADINGS = [
    "Priya Sharma",
    "",
    "Education",
    "B.Tech, Computer Science, VIT Vellore, 2014 - 2018",
    "",
    "Languages",
    "English, Hindi, Marathi",
  ].join("\n");

  it("returns the degree alone: one education entry, and no entry without an institution", () => {
    const { profile } = parseResumeText(WITH_HEADINGS);
    expect(profile.education).toHaveLength(1);
    expect(profile.education[0].institution || "").toMatch(/VIT/i);
    expect(profile.education.filter((e: any) => !String(e.institution || "").trim())).toHaveLength(0);
  });

  it("keeps the languages text in the resume rather than deleting it", () => {
    // The fix moves the block out of education; it does not throw the reader's content away.
    const { profile } = parseResumeText(WITH_HEADINGS);
    const everything = JSON.stringify(profile);
    expect(everything.toLowerCase()).toContain("hindi");
  });
});
