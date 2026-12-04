import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getFlagDefinition } from "@/lib/flags/flags";
import { SUPPLEMENTAL_FLAG, supplementalFieldsFromRow, withSupplementalFields } from "../supplementalJobFieldsWire";

const ON = { [SUPPLEMENTAL_FLAG]: "true" };
const STATED = [
  "We build payments infrastructure.",
  "Benefits:",
  "- Health insurance for you and family",
  "- 30 days paid leave",
  "",
  "Why join us?",
  "- Small team, large ownership",
  "- Remote-first culture",
].join("\n");
const job = (description: string | null, extra: Record<string, unknown> = {}) => ({ id: "job-1", title: "Engineer", company: "Acme", description, ...extra });

describe("row 84 wire: flag", () => {
  it("is registered OFF by default with the strict rule", () => {
    expect(getFlagDefinition(SUPPLEMENTAL_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });

  it("OFF returns the same object and byte-identical JSON (unset, empty, 'TRUE', '1')", () => {
    for (const env of [{}, { [SUPPLEMENTAL_FLAG]: "" }, { [SUPPLEMENTAL_FLAG]: "TRUE" }, { [SUPPLEMENTAL_FLAG]: "1" }]) {
      const j = job(STATED);
      const before = JSON.stringify(j);
      const out = withSupplementalFields(j, env);
      expect(out).toBe(j);
      expect(JSON.stringify(out)).toBe(before);
      expect(out).not.toHaveProperty("supplemental");
    }
  });

  it("ON adds only `supplemental`; every other key is unchanged", () => {
    const j = job(STATED);
    const out = withSupplementalFields(j, ON) as Record<string, unknown>;
    const { supplemental, ...rest } = out;
    expect(rest).toEqual(j);
    expect(supplemental).toBeDefined();
  });
});

describe("row 84 wire: stated, absent, ambiguous", () => {
  it("stated: benefits and why-join come from explicit headings only", () => {
    const s = supplementalFieldsFromRow(job(STATED));
    expect(s.benefits).toEqual({ value: ["Health insurance for you and family", "30 days paid leave"], reason: null });
    expect(s.whyJoin).toEqual({ value: ["Small team, large ownership", "Remote-first culture"], reason: null });
  });

  it("absent: every field is null with a reason (recruiter/easy-apply have no structured source)", () => {
    for (const d of [null, "", "We are hiring an engineer. Apply now."]) {
      const s = supplementalFieldsFromRow(job(d));
      for (const f of [s.benefits, s.whyJoin, s.recruiter, s.easyApply]) {
        expect(f.value).toBeNull();
        expect(f.reason).toMatch(/\S/);
      }
    }
  });

  it("ambiguous prose is never lifted: benefits mentioned in a sentence, recruiter name in text, 'easy apply' words", () => {
    const d = "We offer great benefits and health insurance. Contact our recruiter Priya Shah. Easy apply in one click! Why join us? Because we are great.";
    const s = supplementalFieldsFromRow(job(d, { apply_url: "https://www.linkedin.com/jobs/easy-apply/1" }));
    expect(s.benefits.value).toBeNull();
    expect(s.whyJoin.value).toBeNull();
    expect(s.recruiter.value).toBeNull();
    expect(s.easyApply.value).toBeNull();
  });

  it("two benefits headings with different lists are conflicting: null, none chosen", () => {
    const d = "Benefits:\n- A\n\nWhy join us?\n- X\n\nIntro text\n\nWhy work with us\n- Y";
    const s = supplementalFieldsFromRow(job(d));
    expect(s.whyJoin).toEqual({ value: null, reason: expect.stringContaining("differ") });
  });
});

describe("row 84 wire: mutation tests against fabricated defaults", () => {
  // Each mutant is a plausible lazy default; the real wire must disagree with it on an absent-data row.
  const absent = supplementalFieldsFromRow(job("Join us. Apply today."));
  const mutants: Array<[string, (s: typeof absent) => unknown]> = [
    ["easyApply defaults to false", (s) => s.easyApply.value === false],
    ["easyApply defaults to true", (s) => s.easyApply.value === true],
    ["benefits defaults to []", (s) => Array.isArray(s.benefits.value) && s.benefits.value.length === 0],
    ["recruiter defaults to company", (s) => s.recruiter.value === "Acme"],
    ["whyJoin defaults to ''", (s) => (s.whyJoin.value as unknown) === ""],
    ["reason dropped", (s) => s.benefits.reason === null],
  ];
  for (const [name, fabricated] of mutants) {
    it(`kills mutant: ${name}`, () => expect(fabricated(absent)).toBe(false));
  }
});

describe("row 84 wire: call sites", () => {
  it("the Pro detail route passes its single-job response through withSupplementalFields", () => {
    const src = readFileSync("src/app/api/jobs/pro/route.ts", "utf8");
    expect(src).toContain("NextResponse.json({ job: withSupplementalFields(formattedJob), isPro: true })");
  });
  it("the client keeps `supplemental` only when the server sent it (OFF adds no key)", () => {
    const src = readFileSync("src/lib/jobs/service.ts", "utf8");
    expect(src).toContain("...(job.supplemental ? { supplemental: job.supplemental as SupplementalJobFieldsWire } : {})");
  });
});
