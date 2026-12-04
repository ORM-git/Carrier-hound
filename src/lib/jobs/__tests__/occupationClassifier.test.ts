import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { getFlagDefinition } from "@/lib/flags/flags";
import { classifyOccupation, isTaxonomySlug, OCCUPATION_CODES, occupationIngestColumns, occupationSearchFields } from "../occupationClassifier";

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
  ["Assistant to the CEO", "software", null],
  ["Executive Assistant to the CFO", "finance", null],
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
  ["Chief of Staff", "software", null],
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
  it("every code it can emit is an existing CANONICAL_CATEGORIES slug", () => {
    for (const c of OCCUPATION_CODES) expect(isTaxonomySlug(c)).toBe(true);
  });
  it("normalizedTitle is the #919 normalizer output, raw title kept", () => {
    expect(classifyOccupation({ title: "Sr.  Back-End Engineer!" })).toMatchObject({ rawTitle: "Sr.  Back-End Engineer!", normalizedTitle: "sr back-end engineer", occupationCode: "software" });
  });
});

describe("rows 24/15: mutation tests (fabricated defaults must fail)", () => {
  const unclassifiable = ["Barista", "Chief of Staff", "Assistant to the CEO", ""].map((t) => classifyOccupation({ title: t, employerIndustry: "finance" }));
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
  it("search spreads occupationSearchFields where `jobs:` was (jobs stays the first key)", () => {
    expect(readFileSync("src/app/api/jobs/search/route.ts", "utf8")).toContain("return NextResponse.json({\n      ...occupationSearchFields(formattedJobs, getRuntimeEnv(OCCUPATION_FLAG, cfEnv)),\n      totalCount: approximateTotalCount,");
  });
  it("ingest probes the columns only with the flag on and writes only when they exist", () => {
    const src = readFileSync("scripts/ingest.ts", "utf8");
    expect(src).toContain("if (process.env[OCCUPATION_FLAG] === 'true') {");
    expect(src).toContain("if (hasOccupationColumns) Object.assign(row, occupationIngestColumns(j, process.env[OCCUPATION_FLAG]));");
  });
});

describe("row 15 PINNED (owner question, not fixed): adapters let the employer-level config category override the title", () => {
  it("scripts/adapters/* use `source.category || detectCategory(title, ...)` and ingest feeds j.category into detectRoleCategory", () => {
    expect(readFileSync("scripts/adapters/bamboohr.ts", "utf8")).toContain("category: source.category || detectCategory(title,");
    expect(readFileSync("scripts/ingest.ts", "utf8")).toContain("row.role_category = j.role_category || detectRoleCategory(j.title, j.category, j.skills);");
  });
});
