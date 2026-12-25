import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import {
  CANONICAL_EXPERIENCE_LEVELS,
  EXPERIENCE_LEVEL_LABELS,
  applyExperienceLevelQuery,
  buildExperienceLevelOrClause,
  classifyJobExperienceLevel,
  formatExperienceLevels,
  isExperienceLevelFilterActive,
  matchesExperienceLevelFilter,
  parseExperienceLevels,
  type CanonicalExperienceLevel,
} from "../experienceLevels";

import { matchesPostgrestOr } from "./postgrestLogicTree";

type Row = { title: string | null; job_type: string | null; seniority_level?: string | null };
/** Rows the server returns for a selection (a top-level `or` filter keeps rows evaluating TRUE). */
const serverSelects = (rows: Row[], level: string) => {
  const clause = buildExperienceLevelOrClause(level);
  return clause === null ? rows : rows.filter((r) => matchesPostgrestOr(clause, r));
};

const CORPUS: Row[] = [
  { title: "Senior Backend Engineer", job_type: "full-time" },
  { title: "Sr. Frontend Engineer", job_type: null },
  { title: "Senior Staff Engineer", job_type: "full-time" }, // lead wins over senior
  { title: "Staff Software Engineer", job_type: "full-time" },
  { title: "Principal Architect", job_type: "contract" },
  { title: "Tech Lead, Payments", job_type: "full-time" },
  { title: "Junior Data Analyst", job_type: "full-time" },
  { title: "Associate Product Manager", job_type: null },
  { title: "Entry Level Support Engineer", job_type: "part-time" },
  { title: "Senior Associate", job_type: "full-time" }, // senior wins over entry
  { title: "Software Engineer", job_type: "full-time" },
  { title: "Backend Developer", job_type: null },
  { title: "Software Engineering Intern", job_type: "internship" },
  { title: "Senior Intern Program Lead", job_type: "internship" }, // intern (job_type) wins
  { title: "International Sales Manager", job_type: "full-time" }, // no title-based intern guess
  { title: "SENIOR DEVOPS ENGINEER", job_type: "Full-Time" },
  { title: "Director of Engineering", job_type: "full-time" },
  { title: "Senior Director, Product", job_type: "full-time" }, // director wins over senior
  { title: "Associate Director", job_type: "full-time" }, // director wins over entry
  { title: "Head of Growth", job_type: null },
  { title: "VP Sales", job_type: "full-time" },
  { title: "Vice President, Finance", job_type: "full-time" },
  { title: "Chief of Staff", job_type: "full-time" }, // director wins over lead (staff)
  { title: "Directory Services Engineer", job_type: "full-time" }, // not a whole-word director
  { title: "Headphone Designer", job_type: "full-time" }, // "head of" needs the whole phrase
  { title: "Director Intern", job_type: "internship" }, // intern (job_type) wins
];

const ALL_SUBSETS: CanonicalExperienceLevel[][] = [];
for (let mask = 1; mask < 1 << CANONICAL_EXPERIENCE_LEVELS.length; mask++) {
  ALL_SUBSETS.push(CANONICAL_EXPERIENCE_LEVELS.filter((_, i) => mask & (1 << i)));
}

describe("every level label the product can show or save parses to a canonical level", () => {
  // A label the UI can store and the scorer cannot parse is a silent zero: parseExperienceLevels returns [], the whole
  // experience block is skipped, and every job shows Level 0% (13 Dec). The settings select stores the canonical value,
  // so the values below are the contract; the display labels are included because a future surface might store what it
  // shows, and that must not become a zero either.
  it("parses every option value the settings select can write", () => {
    const settings = readFileSync(join(process.cwd(), "src/app/settings/page.tsx"), "utf8");
    // Only the seniority select: the page has other selects, and their option values are not levels.
    const values = Array.from(settings.matchAll(/<option value="([^"]*)">\s*([^<]*)<\/option>/g))
      .filter(([, value, label]) => value !== "" && /Internship|Entry-Level|Mid-Level|Senior \(|Lead \/ Staff/.test(label))
      .map(([, value]) => value);
    expect(values.length).toBeGreaterThanOrEqual(5);
    for (const value of values) expect(parseExperienceLevels(value), value).not.toHaveLength(0);
  });
  it("parses every label it displays, and every canonical value", () => {
    for (const label of Object.values(EXPERIENCE_LEVEL_LABELS)) expect(parseExperienceLevels(label), label).not.toHaveLength(0);
    for (const canonical of CANONICAL_EXPERIENCE_LEVELS) expect(parseExperienceLevels(canonical), canonical).toEqual([canonical]);
  });
  it("the job-level vocabulary the detail page prints is not a saved value, but it parses too", () => {
    for (const label of ["Intern", "Entry", "Mid-Senior", "Senior", "Staff", "Director"]) {
      expect(parseExperienceLevels(label), label).not.toHaveLength(0);
    }
  });
});

describe("parseExperienceLevels", () => {
  it("normalizes, dedupes and orders comma-separated levels", () => {
    expect(parseExperienceLevels("senior,entry")).toEqual(["entry", "senior"]);
    expect(parseExperienceLevels("  ENTRY , Senior ,senior")).toEqual(["entry", "senior"]);
    expect(parseExperienceLevels(["junior,mid", "lead"])).toEqual(["entry", "mid", "lead"]);
  });

  it("accepts intern/lead aliases and legacy single-level URL values", () => {
    expect(parseExperienceLevels("internship")).toEqual(["intern"]);
    expect(parseExperienceLevels("Intern / New Grad")).toEqual(["intern"]);
    expect(parseExperienceLevels("staff")).toEqual(["lead"]);
    expect(parseExperienceLevels("Staff / Principal / Lead")).toEqual(["lead"]);
    for (const legacy of ["entry", "mid", "senior", "lead", "Senior Level", "Entry Level", "Mid Level"]) {
      expect(parseExperienceLevels(legacy)).toHaveLength(1);
    }
  });

  it("treats empty/all as no filter and drops invalid and injected values (director is now a level)", () => {
    for (const none of ["", "   ", "all", null, undefined, ","]) expect(parseExperienceLevels(none)).toEqual([]);
    expect(parseExperienceLevels("entry,director,manager")).toEqual(["entry", "director"]);
    expect(parseExperienceLevels("Director / Executive,exec")).toEqual(["director"]);
    expect(parseExperienceLevels("senior,title.ilike.%x%)") ).toEqual(["senior"]);
    expect(parseExperienceLevels("'; DROP TABLE jobs;--,or(id.gt.0)")).toEqual([]);
  });

  it("bounds input length and token count", () => {
    expect(parseExperienceLevels("x,".repeat(5000) + "senior")).toEqual([]);
    expect(parseExperienceLevels("senior," + "x,".repeat(5000))).toEqual(["senior"]);
  });

  it("isExperienceLevelFilterActive: 1-5 levels filter; empty/all/all six do not", () => {
    expect(isExperienceLevelFilterActive("entry,senior")).toBe(true);
    expect(isExperienceLevelFilterActive("all")).toBe(false);
    expect(isExperienceLevelFilterActive("intern,entry,mid,senior,lead,director")).toBe(false);
    expect(isExperienceLevelFilterActive("intern,entry,mid,senior,lead")).toBe(true); // five of six now excludes directors
    expect(isExperienceLevelFilterActive("director")).toBe(true);
    expect(formatExperienceLevels(parseExperienceLevels("senior,entry"))).toBe("entry,senior");
  });
});

describe("classifyJobExperienceLevel (existing heuristic, no new title keywords)", () => {
  it("keeps the pre-existing keyword priority lead > senior > entry > mid", () => {
    expect(classifyJobExperienceLevel("Senior Staff Engineer")).toBe("lead");
    expect(classifyJobExperienceLevel("Senior Associate")).toBe("senior");
    expect(classifyJobExperienceLevel("Associate Product Manager")).toBe("entry");
    expect(classifyJobExperienceLevel("Software Engineer")).toBe("mid");
  });

  it("intern comes from job_type, and from an intern/internship word in the title (25 Dec 2026)", () => {
    expect(classifyJobExperienceLevel("Anything", "internship")).toBe("intern");
    expect(classifyJobExperienceLevel("Software Engineering Intern", "full-time")).toBe("intern");
    expect(classifyJobExperienceLevel("International Sales Manager", null)).toBe("mid");
    expect(classifyJobExperienceLevel("Internal Audit Manager", "job")).toBe("mid");
  });
});

describe("server/client agreement", () => {
  it("for all 31 selections, the server clause returns exactly the jobs the client predicate accepts", () => {
    for (const subset of ALL_SUBSETS) {
      const level = subset.join(",");
      const server = serverSelects(CORPUS, level).map((r) => r.title);
      const client = CORPUS.filter((r) => matchesExperienceLevelFilter({ title: r.title, job_type: r.job_type }, level)).map(
        (r) => r.title
      );
      expect(server, level).toEqual(client);
    }
  });

  it("entry+senior is a true OR: both tiers returned, nothing else", () => {
    const got = serverSelects(CORPUS, "entry,senior").map((r) => r.title);
    expect(got).toEqual([
      "Senior Backend Engineer",
      "Sr. Frontend Engineer",
      "Junior Data Analyst",
      "Associate Product Manager",
      "Entry Level Support Engineer",
      "Senior Associate",
      "SENIOR DEVOPS ENGINEER",
    ]);
  });

  // Owner, 12 Dec: senior roles are visible at the mid level, so the tiers no longer partition the corpus - a
  // senior title is in both "senior" and "mid". What must still hold: every job lands in at least one tier, and
  // only senior titles are counted twice. The old assertion (sum === corpus length) encoded the partition and was
  // updated deliberately rather than deleted.
  it("level selections cover the corpus, and only senior titles appear in two tiers", () => {
    const counts = CANONICAL_EXPERIENCE_LEVELS.map((l) => serverSelects(CORPUS, l).length);
    expect(counts.reduce((a, b) => a + b, 0)).toBeGreaterThanOrEqual(CORPUS.length);
    const union = new Set(CANONICAL_EXPERIENCE_LEVELS.flatMap((l) => serverSelects(CORPUS, l)));
    expect(union.size, "every job must land in at least one tier").toBe(CORPUS.length);
    const doubleCounted = counts.reduce((a, b) => a + b, 0) - union.size;
    const seniorOnly = serverSelects(CORPUS, "senior").filter((t) => !serverSelects(CORPUS, "mid").includes(t));
    expect(doubleCounted, "the only overlap is senior titles that mid also serves").toBe(
      serverSelects(CORPUS, "senior").length - seniorOnly.length
    );
  });
});

// The Level facet's column arm (26 Dec 2026). `seniority` is 65.9% unknown in production, but `seniority_level`
// carries senior/lead/director/entry/intern with no unknown among them - so the facet was blind to a row whose title
// names no keyword and whose column says exactly what it is. The arm is OR-ed beside the title clause, never in place
// of it, and these cells pin both halves: the column now decides when the title says nothing, and every row the title
// arm served before is still served.
describe("the seniority_level column arm (26 Dec 2026)", () => {
  const COLUMN_CORPUS: Row[] = [
    // Identical titles, different columns: the case the facet could not see.
    { title: "Software Engineer", job_type: "full-time", seniority_level: "senior" },
    { title: "Software Engineer", job_type: "full-time", seniority_level: "entry" },
    // Title and column disagree: the OR keeps the row under BOTH levels, which is the honest reading of two sources.
    { title: "Senior Backend Engineer", job_type: "full-time", seniority_level: "entry" },
    // The column states nothing usable: the title decides, exactly as before.
    { title: "Senior Backend Engineer", job_type: "full-time", seniority_level: "unknown" },
    { title: "Analyst", job_type: "full-time", seniority_level: null },
    // `mid` is the one level where the two sides are NOT structurally symmetric, and the corpus has to contain it or
    // the identity cell skips the only place agreement can break. The server's mid clause decides by TITLE exclusions
    // and carries no column arm; the client therefore refuses to answer `mid` from the column and falls through to the
    // same title rule (canonicalLevelOfColumn returns null for it).
    { title: "Data Analyst", job_type: "full-time", seniority_level: "mid" },
    { title: "Software Engineer", job_type: "full-time" },
  ];
  const byTitle = (level: string) => serverSelects(COLUMN_CORPUS, level).map((r) => `${r.title}|${r.seniority_level ?? "-"}`);

  it("serves a row the column places in a level even when its title says nothing", () => {
    expect(byTitle("senior")).toContain("Software Engineer|senior");
    expect(byTitle("senior")).not.toContain("Software Engineer|entry");
    expect(byTitle("entry")).toContain("Software Engineer|entry");
    expect(byTitle("entry")).not.toContain("Software Engineer|senior");
  });

  it("keeps every row the title arm served before the column existed", () => {
    // The title says senior, the column says entry: the OR serves it under senior (and under entry too).
    expect(byTitle("senior")).toContain("Senior Backend Engineer|entry");
    expect(byTitle("entry")).toContain("Senior Backend Engineer|entry");
    // And a column that states nothing leaves the title in charge, unchanged.
    expect(byTitle("senior")).toContain("Senior Backend Engineer|unknown");
    expect(byTitle("mid")).toContain("Analyst|-");
  });

  it("for all 31 selections over a corpus that states the column, the server clause returns exactly what the client accepts", () => {    for (const subset of ALL_SUBSETS) {
      const level = subset.join(",");
      const server = serverSelects(COLUMN_CORPUS, level).map((r) => `${r.title}|${r.seniority_level ?? "-"}`);
      const client = COLUMN_CORPUS.filter((r) =>
        matchesExperienceLevelFilter({ title: r.title, job_type: r.job_type, seniority_level: r.seniority_level }, level)
      ).map((r) => `${r.title}|${r.seniority_level ?? "-"}`);
      expect(server, level).toEqual(client);
    }
  });

  it("refuses a mid column value when the title is a higher level: the one level where the two sides could disagree", () => {
    // The asymmetric row. The server's mid clause decides by TITLE exclusions - not internship, no intern, director,
    // lead or entry title - and carries no column arm; the other five levels carry one. So a row whose column says
    // "mid" while its title names a director must be dropped by BOTH: by the server's title rule, and by the client
    // refusing to answer `mid` from the column (canonicalLevelOfColumn returns null for it).
    const row = { title: "Director of Sales", job_type: "full-time", seniority_level: "mid" };
    expect(serverSelects([row], "mid").length, "the server clause served a director title under mid").toBe(0);
    expect(matchesExperienceLevelFilter(row, "mid"), "the client accepted a row the server drops").toBe(false);
    // And the column still decides where the server's clause does carry an arm - director.
    expect(serverSelects([row], "director").length).toBe(1);
    expect(matchesExperienceLevelFilter(row, "director")).toBe(true);
  });

  it("still lands a plain title with a mid column in mid on both sides, by the title rule", () => {
    // The half the fix must not break: refusing `mid` from the column has to leave a row whose title is mid-only in
    // mid, through the title classification the server uses. If this fails, the fix went too far.
    const row = { title: "Software Engineer", job_type: "full-time", seniority_level: "mid" };
    expect(serverSelects([row], "mid").map((r) => r.title)).toEqual(["Software Engineer"]);
    expect(matchesExperienceLevelFilter(row, "mid"), "the client lost a row the server serves").toBe(true);
  });
});

describe("owner, 12 Dec: senior roles are visible at the mid level", () => {
  const titles = ["Senior Backend Engineer", "Sr. Frontend Engineer", "Software Engineer", "Director of Engineering", "Staff Engineer", "Junior Developer"];
  const rows = titles.map((title) => ({ title, job_type: "full-time" }));
  const picked = (level: string, ts: string[]) => serverSelects(ts.map((title) => ({ title, job_type: "full-time" })), level).map((r: any) => r.title);
  it("the server clause returns senior titles under mid", () => {
    const got = picked("mid", titles);
    expect(got).toContain("Senior Backend Engineer");
    expect(got).toContain("Sr. Frontend Engineer");
    expect(got).toContain("Software Engineer");
  });
  it("and still excludes director, staff/lead, and junior/entry/associate titles", () => {
    const got = picked("mid", titles);
    expect(got).not.toContain("Director of Engineering");
    expect(got).not.toContain("Staff Engineer");
    expect(got).not.toContain("Junior Developer");
    expect(picked("mid", ["Senior Associate"])).not.toContain("Senior Associate");
  });
  it("the client mirror agrees with the clause on every one of those titles", () => {
    for (const title of titles.concat(["Senior Associate"])) {
      expect(matchesExperienceLevelFilter({ title }, "mid"), title).toBe(picked("mid", [title]).includes(title));
    }
  });
});

describe("applyExperienceLevelQuery", () => {
  const mock = () => {
    const calls: string[] = [];
    const q = { or: (e: string) => (calls.push(e), q), calls };
    return q;
  };

  it("adds nothing for empty/all/all six; one .or() otherwise (AND-ed with other filters by the caller)", () => {
    for (const none of ["", "all", "intern,entry,mid,senior,lead,director"]) {
      const q = mock();
      applyExperienceLevelQuery(q, none);
      expect(q.calls).toEqual([]);
    }
    const q = mock();
    applyExperienceLevelQuery(q, "entry,senior");
    expect(q.calls).toHaveLength(1);
  });

  it("injected values never reach the expression: output equals the clean selection's", () => {
    expect(buildExperienceLevelOrClause("senior,or(id.gt.0),title.ilike.*")).toBe(buildExperienceLevelOrClause("senior"));
    for (const subset of ALL_SUBSETS) {
      const clause = buildExperienceLevelOrClause(subset.join(","));
      if (clause === null) continue; // all six levels: no filter
      expect(clause).toMatch(/^[a-z0-9_.%(),\\ "^|\[\]$?-]+$/); // only allowlisted constant characters (quoted imatch patterns included)
    }
  });
});

describe("NEGATIVE CONTROL: the old behavior fails these contracts", () => {
  // Old client (jobs page): inferJobLevel(title).toLowerCase().includes(selectedLevel) on the whole string.
  const oldInfer = (t: string) => {
    const s = t.toLowerCase();
    if (s.includes("staff") || s.includes("principal") || s.includes("lead")) return "Staff / Lead";
    if (s.includes("senior") || s.includes("sr.")) return "Senior Level";
    if (s.includes("junior") || s.includes("entry") || s.includes("associate")) return "Entry Level";
    return "";
  };
  const oldClient = (t: string, level: string) => oldInfer(t).toLowerCase().includes(level.toLowerCase());
  // Old server: the first matching else-if branch only.
  const oldServerBranch = (level: string) => {
    const l = level.toLowerCase();
    if (l.includes("lead") || l.includes("staff")) return "lead";
    if (l.includes("senior")) return "senior";
    if (l.includes("entry") || l.includes("junior")) return "entry";
    if (l.includes("mid")) return "mid";
    return null;
  };

  it("old whole-string client check rejects both tiers of entry,senior; the new predicate accepts them", () => {
    expect(oldClient("Senior Backend Engineer", "entry,senior")).toBe(false);
    expect(oldClient("Junior Data Analyst", "entry,senior")).toBe(false);
    expect(matchesExperienceLevelFilter({ title: "Senior Backend Engineer" }, "entry,senior")).toBe(true);
    expect(matchesExperienceLevelFilter({ title: "Junior Data Analyst" }, "entry,senior")).toBe(true);
    // Old client "mid" never matched anything (inferJobLevel returned "" for mid titles).
    expect(oldClient("Software Engineer", "mid")).toBe(false);
    expect(matchesExperienceLevelFilter({ title: "Software Engineer" }, "mid")).toBe(true);
  });

  it("old first-branch server filter applies only one tier of entry,senior", () => {
    expect(oldServerBranch("entry,senior")).toBe("senior"); // entry silently dropped
    const server = serverSelects(CORPUS, "entry,senior").map((r) => r.title);
    expect(server).toContain("Junior Data Analyst");
  });
});

describe("isEarlyCareerJob / EARLY_CAREER_OR_CLAUSE (one intern/graduate/fresher classifier)", () => {
  it("client predicate and server clause agree, by whole word", async () => {
    const { isEarlyCareerJob, EARLY_CAREER_OR_CLAUSE } = await import("@/lib/jobs/experienceLevels");
    const { matchesPostgrestOr } = await import("@/lib/jobs/__tests__/postgrestLogicTree");
    const cases: Array<[string, string, boolean]> = [
      ["Software Engineering Intern", "full-time", true],
      ["Summer Internship - Data", "full-time", true],
      ["Graduate Software Engineer", "full-time", true],
      ["New Grad Backend Engineer", "full-time", true],
      ["Fresher Java Developer", "full-time", true],
      ["Junior Data Analyst", "full-time", true],
      ["Associate Product Manager", "full-time", true],
      ["Data Analyst", "internship", true],
      ["Internal Tools Engineer", "full-time", false],
      ["International Sales Lead", "full-time", false],
      ["Software Engineer", "full-time", false],
    ];
    for (const [title, job_type, expected] of cases) {
      expect(isEarlyCareerJob(title, job_type), title).toBe(expected);
      expect(matchesPostgrestOr(EARLY_CAREER_OR_CLAUSE, { title, job_type }), `sql: ${title}`).toBe(expected);
    }
  });
});

describe("Director / Executive level (owner-approved: director, vp, vice president, head of, chief)", () => {
  it("classifies whole-word director titles and keeps intern first", () => {
    for (const t of ["Director of Engineering", "Senior Director, Product", "Associate Director", "Head of Growth", "VP Sales", "Vice President, Finance", "Chief of Staff"]) {
      expect(classifyJobExperienceLevel(t, "full-time")).toBe("director");
    }
    for (const t of ["Directory Services Engineer", "Headphone Designer", "Software Engineer", "Subvp Analyst"]) {
      expect(classifyJobExperienceLevel(t, "full-time")).not.toBe("director");
    }
    expect(classifyJobExperienceLevel("Director Intern", "internship")).toBe("intern");
  });

  it("moves only director-titled jobs out of their old bucket (before/after examples)", () => {
    expect(classifyJobExperienceLevel("Senior Director, Product")).toBe("director"); // was senior
    expect(classifyJobExperienceLevel("Head of Growth")).toBe("director"); // was mid
    expect(classifyJobExperienceLevel("Associate Director")).toBe("director"); // was entry
  });

  it("existing five levels are unchanged for every non-director title (parity with the old classifier)", () => {
    const old = (title: string, jt: string | null) => {
      if ((jt || "").toLowerCase() === "internship") return "intern";
      const t = title.toLowerCase();
      if (["staff", "principal", "lead"].some((w) => t.includes(w))) return "lead";
      if (["senior", "sr."].some((w) => t.includes(w))) return "senior";
      if (["junior", "entry", "associate"].some((w) => t.includes(w))) return "entry";
      return "mid";
    };
    const nonDirector = CORPUS.filter((r) => classifyJobExperienceLevel(r.title, r.job_type) !== "director");
    expect(nonDirector.length).toBeGreaterThan(15);
    for (const r of nonDirector) expect(classifyJobExperienceLevel(r.title, r.job_type)).toBe(old(r.title!, r.job_type));
  });

  it("server clause and client predicate agree on the director rows for every subset", () => {
    for (const subset of ALL_SUBSETS) {
      const level = subset.join(",");
      const server = serverSelects(CORPUS, level).map((r) => r.title);
      const client = CORPUS.filter((r) => matchesExperienceLevelFilter(r, level)).map((r) => r.title);
      expect(server).toEqual(client);
    }
  });
});

/**
 * The intern title arm (owner-approved, 25 Dec 2026).
 *
 * `job_type = internship` was the only source, and 53% of the corpus stores `job` for "no type stated", so an
 * internship titled in its own words and stored otherwise was invisible to the Intern facet. These cells pin the
 * three things that make the arm safe: it serves those rows, it never serves a word that merely starts with "intern",
 * and it moves a row out of mid so one job still lands in one tier on both sides of the wire.
 */
describe("intern title arm (25 Dec 2026)", () => {
  const ROWS: Row[] = [
    { title: "Marketing Intern", job_type: "job" },
    { title: "Summer Internship - Data", job_type: "full-time" },
    { title: "Interns, Platform", job_type: "contract" },
    { title: "Internal Audit Manager", job_type: "job" },
    { title: "International Sales Manager", job_type: "job" },
    { title: "Internet Services Engineer", job_type: "job" },
    { title: "Director of Internship Programs", job_type: "full-time" },
    { title: "Senior Intern", job_type: "job" },
    { title: "Software Engineer", job_type: "job" },
  ];

  it("serves an intern/internship title whatever the stored job_type is", () => {
    const got = serverSelects(ROWS, "intern").map((r) => r.title);
    expect(got).toEqual(["Marketing Intern", "Summer Internship - Data", "Interns, Platform"]);
  });

  it("never treats internal, international or internet as an internship", () => {
    const got = serverSelects(ROWS, "intern").map((r) => r.title);
    for (const notIntern of ["Internal Audit Manager", "International Sales Manager", "Internet Services Engineer"]) {
      expect(got, notIntern).not.toContain(notIntern);
      expect(classifyJobExperienceLevel(notIntern, "job"), notIntern).not.toBe("intern");
    }
    expect(matchesExperienceLevelFilter({ title: "Internal Audit Manager", job_type: "job" }, "intern")).toBe(false);
  });

  it("leaves a higher keyword in charge: a director or senior title with an intern word is not an intern row", () => {
    expect(classifyJobExperienceLevel("Director of Internship Programs", "full-time")).toBe("director");
    expect(classifyJobExperienceLevel("Senior Intern", "job")).toBe("senior");
    const intern = serverSelects(ROWS, "intern").map((r) => r.title);
    expect(intern).not.toContain("Director of Internship Programs");
    expect(intern).not.toContain("Senior Intern");
    expect(serverSelects(ROWS, "director").map((r) => r.title)).toEqual(["Director of Internship Programs"]);
  });

  it("takes an intern title out of mid, so one job still lands in one tier", () => {
    const mid = serverSelects(ROWS, "mid").map((r) => r.title);
    // Internal Audit, International Sales and Internet Services are NOT internships, so mid keeps them; only the
    // three intern titles leave, which is the whole point of the arm.
    expect(mid).toEqual(["Internal Audit Manager", "International Sales Manager", "Internet Services Engineer", "Software Engineer"]);
    expect(mid).not.toContain("Marketing Intern");
  });

  it("server clause and client predicate agree on every row, for every level", () => {
    for (const level of CANONICAL_EXPERIENCE_LEVELS) {
      const server = serverSelects(ROWS, level).map((r) => r.title);
      const client = ROWS.filter((r) => matchesExperienceLevelFilter({ title: r.title, job_type: r.job_type }, level)).map(
        (r) => r.title
      );
      expect(server, level).toEqual(client);
    }
  });
});
