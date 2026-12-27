import { describe, expect, it } from "vitest";
import { scoreJobRecommendation, levelFromTitle, levelFromYears, jobLevel, unstatedSidesFor } from "../recommendations";
import { sharedDisplayBreakdown } from "../displayScore";
import { extractDescriptionSkills, extractSkillsFromJob, skillMatchKey } from "../../matcher/scoring";

/**
 * Section 7.2 of the 23 Dec design, cases 1, 4, 5 and 6, each as a property rather than one hand-picked example: the
 * same rule has to hold for every spelling, every title in the class, and every boundary character.
 *
 * The numbers these cases produced before the fix (measured on e1839d2d, the same instrument, the same inputs):
 *   case 1  ReactJS/NodeJS/Postgres against React/Node.js/PostgreSQL: 0 of 3 listed skills covered
 *   case 4  0.5 years, generic title, junior/senior/staff/director postings: one score for all four
 *   case 5  "Staff Nurse" 3, "Account Manager" 3, "Product Manager" 3, "Executive Assistant to the CEO" 4,
 *           "Engineer II" null, "Engineer III" null
 *   case 6  "Python." "(Docker)" "Kubernetes:" "AWS!" -> none of the four; "C++ Engineer" and "C# Developer" -> neither
 */

const resume = (skills: string[], years: number, titles: string[] = ["Software Engineer"]) => ({
  skills,
  yearsOfExperience: years,
  jobTitles: titles,
  preferredRoles: [],
});

/** The instrument is the printed number's own path: the four parts, as scoreJobRecommendation returns them. */
const score = (j: Record<string, unknown>, r: ReturnType<typeof resume>) => {
  const answers = { resumeProfile: r as any, experienceLevel: "mid", roles: [], locations: [], employmentTypes: [], categories: [] };
  const now = Date.UTC(2026, 11, 23);
  return scoreJobRecommendation(j as any, answers as any, now);
};

const job = (over: Record<string, unknown> = {}) => ({
  id: "j1",
  title: "Frontend Engineer",
  company: "Acme",
  description: "We build things.",
  skills: ["React", "Node.js", "PostgreSQL"],
  ...over,
});

describe("7.2 case 1: skill aliases count in the match score", () => {
  const groups = [
    ["React", "ReactJS", "React.js"],
    ["Node.js", "NodeJS", "Node"],
    ["PostgreSQL", "Postgres", "PG"],
    ["TypeScript", "TS"],
    ["Kubernetes", "K8s"],
    ["C++", "CPP"],
    ["C#", "CSharp"],
  ];

  it("gives the same score whichever alias spelling the resume uses", () => {
    for (const group of groups) {
      // Three listed skills, so the part is stated (SKILLS_EVIDENCE_MIN): with one, the part is unstated for every
      // spelling and the cell would pass without measuring anything.
      const jobSkills = [group[0], "Docker", "Python"];
      const scores = group.map((alias) => score(job({ skills: jobSkills }), resume([alias, "Docker", "Python"], 3)).breakdown.skillsScore);
      for (const s of scores) expect(s).toBe(scores[0]);
      expect(scores[0]).toBeGreaterThan(0);
    }
  });

  it("covers a listed skill through its alias, not only through its canonical spelling", () => {
    const canonical = score(job({ skills: ["React", "Node.js", "PostgreSQL"] }), resume(["React", "Node.js", "PostgreSQL"], 3));
    const aliased = score(job({ skills: ["React", "Node.js", "PostgreSQL"] }), resume(["ReactJS", "NodeJS", "Postgres"], 3));
    expect(aliased.breakdown.skillsScore).toBe(canonical.breakdown.skillsScore);
    expect(aliased.breakdown.skillsScore).toBe(35);
    expect(aliased.reasons.join(" ")).toContain("3 of this job's 3");
  });

  it("keeps distinct technologies distinct: aliasing never merges Java with JavaScript", () => {
    expect(skillMatchKey("Java")).not.toBe(skillMatchKey("JavaScript"));
    expect(skillMatchKey("React")).not.toBe(skillMatchKey("React Native"));
  });
});

describe("7.2 case 3: a posting that names no skills never beats one that does", () => {
  // Measured before the fix, one variable changed on the same job: no skills named 55.44; ten listed and six matched
  // (most of them) 34.77; six listed and three matched 47.04. Silence out-earned every one of them, because the skills
  // part was credited at half of the measured mix like a part the job cannot state - but skills is the one part that
  // compares the resume against the posting's own text, so a posting that names nothing has not passed it.
  const base = { id: "c3", title: "Backend Engineer", company: "Acme", description: "We build things." };
  const r = resume(["Python", "Docker", "Kubernetes"], 5);

  it("puts silence below a posting that lists the reader's own skills", () => {
    const silent = score({ ...base, skills: [] }, r).score;
    const matched = score({ ...base, skills: ["Python", "Docker", "Kubernetes"] }, r).score;
    expect(matched).toBeGreaterThan(silent);
  });

  it("puts silence below a posting where the reader matches most of a long list", () => {
    const silent = score({ ...base, skills: [] }, r).score;
    const mostMatched = score({ ...base, skills: ["Python", "Docker", "Kubernetes", "Go", "Rust", "Java"] }, r).score;
    const twoOfFive = score({ ...base, skills: ["Python", "Docker", "Go", "Rust", "Java"] }, r).score;
    expect(mostMatched).toBeGreaterThan(silent);
    expect(twoOfFive).toBeGreaterThan(silent);
  });

  it("still credits the part when the READER is the side that said nothing", () => {
    // The rule is about the job's silence, not the reader's: a resume with no skills parsed (or a plan that hid them)
    // must not be marked down for it, so those rows keep the half credit the mix gives an unmeasured part.
    const silentJob = { ...base, skills: [] };
    const withResumeSkills = score(silentJob, r);
    const withoutResumeSkills = score(silentJob, resume([], 5));
    // The side that was silent is what the rule turns on, and the breakdown says which side it was.
    expect(withResumeSkills.breakdown.stated.skills).toBe(false);
    expect(unstatedSidesFor(withResumeSkills.breakdown).skills).toBe("job");
    expect(unstatedSidesFor(withoutResumeSkills.breakdown).skills).toBe("resume");
    expect(withoutResumeSkills.score).toBeGreaterThan(0);
    expect(withResumeSkills.score).toBeGreaterThan(0);
  });
});

describe("the half-credit rule: unmeasured skills never beat known and matched skills", () => {
  const mine = ["Python", "Docker", "Kubernetes"];
  const answers = { resumeProfile: resume(mine, 5, []), roles: ["Backend Engineer"], locations: [], employmentTypes: [], categories: [] } as any;
  const now = Date.UTC(2026, 11, 23);
  const list = (hits: number, size: number) => [...mine.slice(0, hits), ...Array.from({ length: size - hits }, (_, i) => `Unheld ${i}`)];

  it("holds for every list length and every match, whatever else the same job states", () => {
    for (const title of ["Backend Engineer", "Senior Backend Engineer"]) for (const description of ["", "3+ years of experience required"]) {
      const job = { id: "half", title, category: "engineering", description, skills: [] as string[] } as any;
      const silent = scoreJobRecommendation(job, answers, now).score;
      for (const size of [3, 5, 10, 20]) for (const hits of [1, 2, 3]) {
        const matched = scoreJobRecommendation({ ...job, skills: list(hits, size) }, answers, now).score;
        expect(matched + 1e-9, `${title} | ${description} | ${hits} of ${size}`).toBeGreaterThanOrEqual(silent);
      }
    }
  });

  it("states the title's credit as a part with points, so the bars add up to the number", () => {
    const job = { id: "half", title: "Backend Engineer", category: "other", description: "", skills: [] as string[] } as any;
    const reader = { ...answers, resumeProfile: { ...answers.resumeProfile, skills: ["Unclassified thing"] } };
    for (const row of [job, { ...job, skills: ["Unclassified thing", "b", "c", "d", "e", "f", "g", "h", "i", "j"] }]) {
      const shares = sharedDisplayBreakdown(row, reader, true, now)!.shares!;
      expect(shares.role).toBeGreaterThan(0);
      expect(Object.values(shares).reduce((n, v) => n + v, 0)).toBe(Math.round(scoreJobRecommendation(row, reader, now).score));
    }
  });
});

describe("7.2 case 4: a reader with years has a level", () => {
  it("reads the level from years when no title states one", () => {
    expect(levelFromYears(0.5)).toBe(0);
    expect(levelFromYears(3)).toBe(1);
    expect(levelFromYears(6)).toBe(2);
    expect(levelFromYears(9)).toBe(3);
    expect(levelFromYears(14)).toBe(4);
  });

  it("separates an entry reader's scores by the posting's level", () => {
    // Three skills, all of them the reader's: this cell is about the posting's LEVEL, so the skills part is held at a
    // full, measured match instead of a two-skill list, which since the thin-list rule is measured against three and
    // moves the totals enough to hide the level order (a two-skill list put Senior 1.65 above an unstated level).
    const entry = resume(["React", "TypeScript", "CSS"], 0.5);
    const at = (title: string) => score(job({ title, skills: ["React", "TypeScript", "CSS"] }), entry).score;
    expect(at("Junior Frontend Engineer")).toBeGreaterThan(at("Frontend Engineer"));
    expect(at("Frontend Engineer")).toBeGreaterThan(at("Senior Frontend Engineer"));
    expect(at("Senior Frontend Engineer")).toBeGreaterThan(at("Staff Frontend Engineer"));
    expect(at("Staff Frontend Engineer")).toBeGreaterThan(at("Director of Engineering"));
  });

  it("still says nothing when the resume states neither a level nor years", () => {
    expect(levelFromYears(-1)).toBe(null);
  });
});

describe("7.2 case 5: the level words that name a different job", () => {
  const cases: Array<[string, number | null]> = [
    ["Staff Nurse", null],
    ["Staff Software Engineer", 3],
    ["Account Manager", null],
    ["Product Manager", null],
    ["Engineering Manager", 3],
    ["Sales Manager", 3],
    ["Executive Assistant to the CEO", null],
    ["Chief of Staff", 4],
    ["Lead Generation Specialist", null],
    ["Lead Engineer", 3],
    ["Engineering Lead", 3],
    ["Engineer II", 1],
    ["Engineer III", 2],
    ["Software Engineer 2", 1],
    ["Senior Software Engineer", 2],
    ["Junior Developer", 0],
    ["Director of Engineering", 4],
    ["Data Scientist", null],
  ];

  it.each(cases)("%s -> %s", (title, expected) => {
    expect(levelFromTitle(title)).toBe(expected);
  });

  it("keeps jobLevel reading the stated seniority label ahead of the title", () => {
    expect(jobLevel({ title: "Staff Nurse", seniority: "senior" } as any)).toEqual({ level: 2, source: "seniority" });
    expect(jobLevel({ title: "Staff Nurse" } as any)).toEqual({ level: null, source: null });
  });
});

describe("7.2 case 6: skills next to punctuation and C++/C#", () => {
  it("finds a skill whatever punctuation follows it", () => {
    const found = extractDescriptionSkills("We use Python. Also (Docker) and Kubernetes: plus AWS! Every day.");
    expect(found).toEqual(expect.arrayContaining(["Python", "Docker", "Kubernetes", "AWS"]));
  });

  it("finds C++ and C# in a title and in a description", () => {
    for (const title of ["C++ Engineer", "C# Developer", "Senior C++ / C# Engineer"]) {
      const evidenced = extractSkillsFromJob({ title, description: "", skills: [] } as any).map((s) => s.toLowerCase());
      const expected = title.includes("C++") ? "c++" : "c#";
      expect(evidenced).toContain(expected);
    }
    const fromDescription = extractDescriptionSkills("Our stack is C++ and C# on Windows, with Python for tooling.");
    expect(fromDescription).toEqual(expect.arrayContaining(["C++", "C#", "Python"]));
  });

  it("does not let a boundary swallow a longer skill: Go is not found inside Google", () => {
    const found = extractDescriptionSkills("We are Google's partner for analytics and reporting work.");
    expect(found).not.toContain("Go");
  });
});
