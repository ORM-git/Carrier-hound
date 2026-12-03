// Row 84 contract, synthetic fixtures only. Results here do NOT show live production field coverage.
import { describe, expect, it } from "vitest";
import { CONTRACT_VERSION, extractSupplementalFields, type SupplementalInput } from "@/lib/jobs/supplementalJobFields";

const base: SupplementalInput = { source: "greenhouse", sourceJobId: "gh-1", sourceRowId: "row-1", parserVersion: "p-test-1" };
const run = (o: Partial<SupplementalInput> = {}) => {
  const r = extractSupplementalFields({ ...base, ...o });
  expect(r.status).toBe("ok");
  return r.fields;
};

describe("row 84 supplemental job fields contract", () => {
  it("1. explicit headed benefits are returned with exact evidence", () => {
    const f = run({ description: "Benefits\n- Paid leave\n- Health insurance subject to eligibility" });
    expect(f.benefits).toEqual({
      status: "present", value: ["Paid leave", "Health insurance subject to eligibility"],
      evidence: [{ kind: "headed_section", extractor: "descriptionSections.benefits", heading: null, items: ["Paid leave", "Health insurance subject to eligibility"] }],
    });
  });

  it("2. marketing prose mentioning perks without a benefits heading stays unknown", () => {
    const f = run({ description: "We have amazing perks, great benefits and a fun culture.\n- Free snacks" });
    expect(f.benefits).toMatchObject({ status: "unknown", evidence: [] });
  });

  it("3. explicit why-join structure is returned separately from benefits", () => {
    const f = run({ description: "Why join us?\n- Mission-driven team\n- Learning budget\nBenefits\n- Paid leave" });
    expect(f.why_join).toEqual({
      status: "present", value: ["Mission-driven team", "Learning budget"],
      evidence: [{ kind: "headed_section", extractor: "row84.whyJoinHeading", heading: "Why join us?", items: ["Mission-driven team", "Learning budget"] }],
    });
    expect(f.benefits.value).toEqual(["Paid leave"]);
    const s = run({ structured: [{ field: "why_join", name: "why_work_here", value: "We ship weekly." }] });
    expect(s.why_join).toMatchObject({ status: "present", value: "We ship weekly.", evidence: [{ kind: "structured", name: "why_work_here", value: "We ship weekly." }] });
    expect(s.benefits.status).toBe("unknown");
  });

  it("4. a generic company paragraph is not converted into why_join", () => {
    const f = run({ description: "Acme is a leading fintech. Join us to build the future of payments!\nWhy join us\nWe are great." });
    expect(f.why_join).toMatchObject({ status: "unknown", evidence: [] });
  });

  it("5. structured recruiter evidence is preserved only when the source supplies it", () => {
    const value = { name: "J. Doe", profile_url: "https://example.invalid/jd" };
    const f = run({ structured: [{ field: "recruiter", name: "hiringTeam.recruiter", value }] });
    expect(f.recruiter).toEqual({ status: "present", value, evidence: [{ kind: "structured", name: "hiringTeam.recruiter", value }] });
    expect(run().recruiter).toMatchObject({ status: "unknown", reason: "no source-supplied structured recruiter field" });
  });

  it("6. a recruiter job title or recruiter heading does not create recruiter evidence", () => {
    const f = run({ title: "Senior Technical Recruiter", description: "Recruiter\n- Contact Jane\nOur hiring team will reach out." });
    expect(f.recruiter.status).toBe("unknown");
  });

  it("7. structured easy-apply evidence is preserved only when the source supplies it", () => {
    const f = run({ structured: [{ field: "easy_apply", name: "applyMethod.easyApply", value: false }] });
    expect(f.easy_apply).toEqual({ status: "present", value: false, evidence: [{ kind: "structured", name: "applyMethod.easyApply", value: false }] });
    expect(run().easy_apply.status).toBe("unknown");
  });

  it("8. an ATS apply URL alone does not create easy_apply evidence", () => {
    for (const applyUrl of ["https://boards.greenhouse.io/acme/jobs/1", "https://jobs.lever.co/acme/1/apply", "https://x.co/a"])
      expect(run({ applyUrl, description: "Easy Apply\n- One click" }).easy_apply.status).toBe("unknown");
  });

  it("9. conflicting structured values are conflicting and keep both evidence records", () => {
    const structured = [
      { field: "easy_apply" as const, name: "easyApply", value: true },
      { field: "easy_apply" as const, name: "apply.method.easy", value: false },
    ];
    const f = run({ structured });
    expect(f.easy_apply.status).toBe("conflicting");
    expect(f.easy_apply.value).toBeUndefined();
    expect(f.easy_apply.evidence).toEqual(structured.map(({ name, value }) => ({ kind: "structured", name, value })));
    // A headed list that differs from a structured benefits field is also kept, not merged.
    const b = run({ description: "Benefits\n- Paid leave", structured: [{ field: "benefits", name: "perks", value: ["Gym"] }] });
    expect(b.benefits.status).toBe("conflicting");
    expect(b.benefits.evidence).toHaveLength(2);
    // The same value from two places is not a conflict.
    expect(run({ structured: [structured[0], { ...structured[0], name: "easy_apply_flag" }] }).easy_apply.status).toBe("present");
  });

  it("10. missing fields are unknown with a reason", () => {
    const f = run({ structured: [{ field: "recruiter", name: "recruiter", value: null }, { field: "benefits", name: "benefits", value: [] }] });
    for (const k of ["benefits", "why_join", "recruiter", "easy_apply"] as const) {
      expect(f[k].status).toBe("unknown");
      expect(f[k].reason).toEqual(expect.any(String));
    }
  });

  it("11. source identity, source row id, parser version and contractVersion are preserved", () => {
    expect(extractSupplementalFields(base)).toMatchObject({
      contractVersion: CONTRACT_VERSION, status: "ok", source: "greenhouse", sourceJobId: "gh-1", sourceRowId: "row-1", parserVersion: "p-test-1",
    });
    for (const k of ["source", "sourceJobId", "sourceRowId", "parserVersion"] as const)
      expect(extractSupplementalFields({ ...base, [k]: "" })).toMatchObject({ status: "invalid", [k]: null, fields: { recruiter: { status: "unknown" } } });
    expect(extractSupplementalFields({ ...base, structured: {} as never }).status).toBe("invalid");
  });
});

describe("12. negative controls", () => {
  it("employer, apply URL host, title, marketing copy, absence or competitor wording never creates a present value", () => {
    const f = run({
      employer: "Recruiting Partners Ltd", title: "Recruiter - Easy Apply", applyUrl: "https://www.linkedin.com/jobs/view/1",
      description: "Great perks and benefits! Why join? Because we're the best.\nJobright: 1-click apply, easy apply, insider connection.\nApply in one page.",
    });
    for (const k of ["benefits", "why_join", "recruiter", "easy_apply"] as const) expect(f[k]).toMatchObject({ status: "unknown", evidence: [] });
    // A structured field mapped to a different fact never leaks across.
    const x = run({ structured: [{ field: "benefits", name: "recruiter", value: ["Paid leave"] }] });
    expect([x.recruiter.status, x.easy_apply.status, x.why_join.status]).toEqual(["unknown", "unknown", "unknown"]);
  });
});
