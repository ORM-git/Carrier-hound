import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { getFlagDefinition } from "@/lib/flags/flags";
import { classifyOccupation, isOccupationSlug, isTaxonomySlug, OCCUPATION_CODES, OCCUPATION_FLAG, OCCUPATION_ONLY_SLUGS, occupationIngestColumns, occupationSearchFields } from "../occupationClassifier";
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";
import { CATEGORIES } from "@/data/categories";
import { titleWinsCategory } from "../../../../scripts/utils/categoryPrecedence";

// 40 real-shaped titles. [title, employer industry, expected occupation code or null].
const FIXTURES: Array<[string, string | null, string | null]> = [
  ["Senior Software Engineer", "finance", "software"],
  ["Engineer", "finance", "software"], // "Engineer at a bank" is not finance
  ["Backend Engineer (Go)", "fintech", "software"],
  ["Full-Stack Developer", null, "software"],
  ["Sr. Front-End Developer, React", null, "software"],
  ["Software Engineering Intern", null, "software"],
  ["Summer Internship - Software Developer", null, "software"],
  ["Head of Engineering", "healthcare", "software"],
  ["VP, Engineering", null, "software"],
  ["Head of Sales", "software", "sales"],
  ["Director of Product Management", null, "product"],
  ["Assistant to the CEO", "software", "administrative"],
  ["Executive Assistant to the CFO", "finance", "administrative"],
  ["Sales Engineer", "software", "sales"],
  ["Solutions Engineer, EMEA", null, "sales"],
  ["Customer Success Engineer", "software", "customer-support"],
  ["Customer Success Manager", null, "customer-support"],
  ["Technical Support Engineer", null, "customer-support"],
  ["Account Executive, Mid-Market", null, "sales"],
  ["Machine Learning Engineer", null, "ai-ml"],
  ["Data Scientist II", null, "data-analytics"],
  ["Data Engineer", "finance", "data-analytics"],
  ["Marketing Data Analyst", null, "data-analytics"],
  ["Site Reliability Engineer", null, "devops"],
  ["DevOps Engineer - AWS", null, "devops"],
  ["Security Engineer", "finance", "cyber-security"],
  ["iOS Developer", null, "mobile-dev"],
  ["QA Automation Engineer", null, "qa-testing"],
  ["SDET", null, "qa-testing"],
  ["Product Manager, Payments", "fintech", "product"],
  ["Senior Product Designer", null, "design"],
  ["Product Marketing Manager", null, "marketing"],
  ["Payroll Accountant", "software", "finance"],
  ["Financial Analyst", "healthcare", "finance"],
  ["Technical Recruiter", "software", "hr"],
  ["Senior Counsel, Privacy", null, "legal"],
  ["Registered Nurse", "healthcare", "healthcare"],
  ["Technical Writer", "software", "writing"],
  ["Chief of Staff", "software", "administrative"],
  ["Barista", "food", null],
];

describe("rows 24/15: 40-title fixture set", () => {
  it("has 40 titles", () => expect(FIXTURES).toHaveLength(40));
  for (const [title, industry, expected] of FIXTURES) {
    it(`${title} @ ${industry ?? "-"} -> ${expected ?? "null"}`, () => {
      const r = classifyOccupation({ title, employerIndustry: industry });
      expect(r.occupationCode).toBe(expected);
      if (expected === null) expect(r.reason).toMatch(/\S/);
      else { expect(r.reason).toBeNull(); expect(r.evidence.length).toBeGreaterThan(0); expect(r.evidence.every((e) => e.slug === expected)).toBe(true); }
      expect(r.employerIndustry).toBe(industry);
    });
  }
});

describe("rows 24/15: occupation never comes from the employer", () => {
  it("the same title gives the same code whatever the employer industry", () => {
    for (const [title] of FIXTURES) {
      const codes = new Set(["finance", "healthcare", "software", null, "legal"].map((i) => classifyOccupation({ title, employerIndustry: i }).occupationCode));
      expect(codes.size).toBe(1);
    }
  });
  it("an employer industry alone never yields a code", () => {
    expect(classifyOccupation({ title: "", employerIndustry: "finance" })).toMatchObject({ occupationCode: null, reason: "no title" });
    expect(classifyOccupation({ title: null, employerIndustry: "software" }).occupationCode).toBeNull();
  });
});

describe("rows 24/15: ambiguity and taxonomy", () => {
  it("equal-length phrases with different slugs are ambiguous, never picked by order", () => {
    const r = classifyOccupation({ title: "Sales & Marketing Lead" });
    expect(r.occupationCode).toBeNull();
    expect(r.reason).toMatch(/^ambiguous/);
  });
  it("every code it can emit is a CANONICAL_CATEGORIES slug, except the declared occupation-only slugs", () => {
    for (const c of OCCUPATION_CODES) expect(isOccupationSlug(c)).toBe(true);
    expect(OCCUPATION_CODES.filter((c) => !isTaxonomySlug(c))).toEqual(["administrative"]);
  });
  it("normalizedTitle is the #919 normalizer output, raw title kept", () => {
    expect(classifyOccupation({ title: "Sr.  Back-End Engineer!" })).toMatchObject({ rawTitle: "Sr.  Back-End Engineer!", normalizedTitle: "sr back-end engineer", occupationCode: "software" });
  });
});

describe("rows 24/15: mutation tests (fabricated defaults must fail)", () => {
  const unclassifiable = ["Barista", "Assistant Professor", "Research Assistant", ""].map((t) => classifyOccupation({ title: t, employerIndustry: "finance" }));
  const mutants: Array<[string, (r: ReturnType<typeof classifyOccupation>) => boolean]> = [
    ["defaults to software", (r) => r.occupationCode === "software"],
    ["defaults to the employer industry", (r) => r.occupationCode === "finance"],
    ["defaults to operations", (r) => r.occupationCode === "operations"],
    ["drops the reason", (r) => r.reason === null],
  ];
  for (const [name, fab] of mutants) it(`kills mutant: ${name}`, () => expect(unclassifiable.some(fab)).toBe(false));
});


describe("rows 24/15 wiring: flag OFF is byte-identical", () => {
  const jobs = [{ id: "1", title: "Sales Engineer", company: "Bank" }, { id: "2", title: "Barista" }];
  for (const v of [undefined, null, "", "TRUE", "1", "false"]) {
    it(`search fields OFF (${String(v)}): same array, same JSON, no facets`, () => {
      const before = JSON.stringify({ jobs, totalCount: 2 });
      const out = occupationSearchFields(jobs, v);
      expect(out.jobs).toBe(jobs);
      expect(Object.keys(out)).toEqual(["jobs"]);
      expect(JSON.stringify({ ...out, totalCount: 2 })).toBe(before);
    });
    it(`ingest columns OFF (${String(v)}): nothing added`, () => expect(occupationIngestColumns({ title: "Engineer" }, v)).toEqual({}));
  }
  it("flag registered server-side, default OFF", () => {
    expect(getFlagDefinition("OCCUPATION_CLASSIFIER_ENABLED")).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });
});

describe("rows 24/15 wiring: flag ON", () => {
  it("search rows gain occupation; facets count unclassified separately", () => {
    const out = occupationSearchFields([{ title: "Sales Engineer" }, { title: "Barista" }, { title: "Data Engineer" }], "true") as any;
    expect(out.jobs[0].occupation).toMatchObject({ code: "sales", reason: null });
    expect(out.jobs[1].occupation).toMatchObject({ code: null, reason: expect.any(String) });
    expect(out.occupationFacets).toEqual({ sales: 1, unclassified: 1, "data-analytics": 1 });
  });
  it("ingest columns come from the title only", () => {
    expect(occupationIngestColumns({ title: "Head of Engineering" }, "true")).toEqual({
      normalized_title: "head of engineering", occupation_code: "software", occupation_reason: null, occupation_evidence: [{ phrase: "engineering", slug: "software" }],
    });
  });
});

describe("rows 24/15 wiring: call sites", () => {
  // The call site used to be pinned by reading the route's source and matching its exact formatting, which reported a
  // refactor of the response object as a regression (the relaxation ladder, 13 Dec). The behaviour it was standing in
  // for is asserted on the route itself: src/app/api/jobs/search/__tests__/searchLadder.test.ts, "the occupation
  // fields ride on the response, with jobs still first" - flag OFF unchanged, flag ON with facets, jobs first.
  it("search's call site is asserted behaviourally, on the route (see searchLadder.test.ts)", () => {
    expect(typeof occupationSearchFields).toBe("function");
  });
  it("ingest probes the columns only with the flag on and writes only when they exist", () => {
    const src = readFileSync("scripts/ingest.ts", "utf8");
    expect(src).toContain("if (process.env[OCCUPATION_FLAG] === 'true') {");
    expect(src).toContain("if (hasOccupationColumns) Object.assign(row, occupationIngestColumns(j, process.env[OCCUPATION_FLAG]));");
  });
});

describe("row 15 decided (owner, 4 Dec: title wins): applied once in ingestion, adapters unchanged", () => {
  it("adapters still read `source.category || detectCategory(...)`; ingest routes the result through titleWinsCategory", () => {
    expect(readFileSync("scripts/adapters/bamboohr.ts", "utf8")).toContain("category: source.category || detectCategory(title,");
    expect(readFileSync("scripts/ingest.ts", "utf8")).toContain("category: titleWinsCategory(j.title, j.category, source.category) || detectCategory(j.title),");
    expect(readFileSync("scripts/ingest.ts", "utf8")).toContain("row.role_category = j.role_category || detectRoleCategory(j.title, j.category, j.skills);");
  });
  it("OFF (unset, '', 'TRUE', '1'): returns the adapter's category untouched", () => {
    for (const f of [undefined, "", "TRUE", "1"]) expect(titleWinsCategory("Backend Engineer", "finance", "finance", f ?? "unset")).toBe("finance");
  });
  it("ON: the title's category wins over the employer-level source category", () => {
    expect(titleWinsCategory("Backend Engineer", "finance", "finance", "true")).toBe("engineering");
    expect(titleWinsCategory("Senior Sales Engineer", "finance", "finance", "true")).toBe("sales");
    expect(titleWinsCategory("Product Designer", "fintech", "fintech", "true")).toBe("design");
  });
  it("ON: a title that states nothing keeps the source category (no invented default)", () => {
    // v2g: "Barista" now states a domain (hospitality), so it moves to the "title wins" test below.
    expect(titleWinsCategory("Chief of Staff", "finance", "finance", "true")).toBe("finance");
  });
  it("ON (v2g): a title that names a domain class wins over the source category", () => {
    expect(titleWinsCategory("Barista", "finance", "finance", "true")).toBe("hospitality");
  });
  it("ON (v2g): an unmatched title falls to detectCategory's 'other' fallback, which keeps the source category", () => {
    expect(titleWinsCategory("Chief Happiness Officer", "finance", "finance", "true")).toBe("finance");
  });
  it("ON: no source category, or an adapter value that is not the source category, is never touched", () => {
    expect(titleWinsCategory("Backend Engineer", "marketing", undefined, "true")).toBe("marketing");
    expect(titleWinsCategory("Backend Engineer", "marketing", "finance", "true")).toBe("marketing");
  });
});

describe("owner-decided role pins (4 Dec)", () => {
  for (const [title, code] of [
    ["Sales Engineer", "sales"], ["Solutions Engineer", "sales"],
    ["Customer Success Engineer", "customer-support"], ["Support Engineer", "customer-support"],
  ] as const) it(`${title} -> ${code}`, () => expect(classifyOccupation({ title, employerIndustry: "software" }).occupationCode).toBe(code));
});

describe("administrative slug (owner, 4 Dec)", () => {
  for (const t of ["Executive Assistant", "Administrative Assistant", "Admin Assistant - Finance", "Personal Assistant to the Founder",
    "Office Administrator", "Chief of Staff to the CEO", "Deputy Chief of Staff", "EA to the COO"]) {
    it(`${t} -> administrative`, () => {
      const r = classifyOccupation({ title: t });
      expect(r.occupationCode).toBe("administrative");
      expect(r.evidence).toEqual([{ phrase: expect.any(String), slug: "administrative" }]);
    });
  }
  for (const [t, code] of [["Assistant Manager", null], ["Assistant Professor", null], ["Research Assistant", null], ["Teaching Assistant", null],
    ["Assistant Store Manager", null], ["Sales Assistant", "sales"], ["Chief Executive Officer", null]] as const) {
    it(`does not over-match: ${t} -> ${code ?? "null"}`, () => expect(classifyOccupation({ title: t }).occupationCode).toBe(code));
  }
  it("is NOT in CANONICAL_CATEGORIES or the category pills (src/data/categories.ts), so no filter option or pill lists it", () => {
    expect(CANONICAL_CATEGORIES.map((c) => c.slug)).not.toContain("administrative");
    expect(CATEGORIES.map((c) => c.slug)).not.toContain("administrative");
    expect(OCCUPATION_ONLY_SLUGS).toEqual(["administrative"]);
  });
  it("flag OFF (unset, '', 'TRUE', '1'): no facet and no per-row code reaches the search response or the ingest row", () => {
    const jobs = [{ title: "Executive Assistant" }, { title: "Chief of Staff" }];
    for (const f of [undefined, "", "TRUE", "1"]) {
      const out = occupationSearchFields(jobs, f) as Record<string, unknown>;
      expect(out).toEqual({ jobs });
      expect((out as { jobs: unknown[] }).jobs).toBe(jobs);
      expect(JSON.stringify(out)).not.toContain("administrative");
      expect(occupationIngestColumns({ title: "Executive Assistant" }, f)).toEqual({});
    }
  });
  it("flag ON: it appears only as occupationFacets.administrative and the per-row occupation.code", () => {
    const out = occupationSearchFields([{ title: "Executive Assistant" }, { title: "Barista" }], "true") as any;
    expect(out.occupationFacets).toEqual({ administrative: 1, unclassified: 1 });
    expect(out.jobs[0].occupation.code).toBe("administrative");
    expect(OCCUPATION_FLAG).toBe("OCCUPATION_CLASSIFIER_ENABLED");
  });
});

describe("a non-software engineering domain is not software (29 Dec 2026)", () => {
  it("drops software when the title names a hardware or civil discipline", () => {
    for (const title of ["Senior Hardware Engineer", "Sr. Manufacturing Engineer", "Senior Water/Wastewater Engineer",
                         "Senior Critical Environment Mechanical Engineer", "Mechanical Design Engineer", "Motor Quality Engineer"]) {
      expect(classifyOccupation({ title }).occupationCode, title).toBeNull();
    }
  });
  it("keeps software when no non-software domain is named - the 40-title fixture already pins these", () => {
    expect(classifyOccupation({ title: "Engineer", employerIndustry: "finance" }).occupationCode).toBe("software");
    expect(classifyOccupation({ title: "Head of Engineering" }).occupationCode).toBe("software");
    expect(classifyOccupation({ title: "VP, Engineering" }).occupationCode).toBe("software");
    expect(classifyOccupation({ title: "GTM Engineer" }).occupationCode).toBe("software");
  });
  // The control set had no ambiguous word in it, which is why it could not see the defect (29 Dec 2026). Each of these
  // carries a word that is also a software word, and each is a real software job: it must stay software.
  it("keeps software when the domain word is a software word too", () => {
    for (const title of ["Power BI Developer", "Power Platform Developer", "Process Automation Developer",
                         "Quality Automation Engineer"]) {
      expect(classifyOccupation({ title }).occupationCode, title).toBe("software");
    }
  });
  // The other half of that rule: the same three words still decline when they name the discipline itself, so narrowing
  // the reach did not quietly delete them from the list.
  it("still declines the ambiguous words when they are the discipline named", () => {
    for (const title of ["Quality Engineer", "Process Engineer", "Power Engineer"]) {
      expect(classifyOccupation({ title }).occupationCode, title).toBeNull();
    }
  });
  it("keeps a specific role phrase whatever the domain word", () => {
    expect(classifyOccupation({ title: "Data Engineer" }).occupationCode).toBe("data-analytics");
    expect(classifyOccupation({ title: "Sales Engineer" }).occupationCode).toBe("sales");
    expect(classifyOccupation({ title: "Software Engineer, Hardware Lab" }).occupationCode).toBe("software");
  });
  it("says why it declined instead of returning a silent null", () => {
    expect(classifyOccupation({ title: "Senior Hardware Engineer" }).reason).toContain("non-software engineering domain");
  });
});
