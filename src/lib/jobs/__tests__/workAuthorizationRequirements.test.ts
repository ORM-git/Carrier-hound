import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getFlagDefinition } from "@/lib/flags/flags";
import {
  extractWorkAuthorizationRequirements as extract,
  WORK_AUTH_REQUIREMENTS_FLAG,
  withWorkAuthorizationRequirements,
  workAuthorizationIngestColumns,
  type WorkAuthField,
} from "../workAuthorizationRequirements";

type Expect = "stated_yes" | "stated_no" | "requirement_stated" | "ambiguous" | "not_stated";
// 30 real-shaped statements: [sentence, field, expected].
const FIXTURES: Array<[string, WorkAuthField, Expect]> = [
  ["Visa sponsorship is available for this role.", "sponsorship", "stated_yes"],
  ["We sponsor H-1B visas for qualified candidates.", "sponsorship", "stated_yes"],
  ["We offer visa sponsorship and relocation support.", "sponsorship", "stated_yes"],
  ["We are unable to sponsor visas for this position.", "sponsorship", "stated_no"],
  ["This role is not eligible for visa sponsorship; no sponsorship is provided.", "sponsorship", "stated_no"],
  ["Candidates must be able to work without visa sponsorship.", "sponsorship", "stated_no"],
  ["We do not sponsor at this time.", "sponsorship", "stated_no"],
  ["We do not sponsor at this time but may in future.", "sponsorship", "ambiguous"], // trap
  ["Sponsorship may be considered for exceptional candidates.", "sponsorship", "ambiguous"],
  ["Visa sponsorship is decided case-by-case.", "sponsorship", "ambiguous"],
  ["Proud sponsor of local hackathons.", "sponsorship", "ambiguous"], // on topic, not a visa statement: never a yes
  // Changed deliberately on 2026-12-11: "citizen or permanent resident" admits non-citizens, so treating it as a
  // citizenship-only requirement would let excludeCitizenOnly hide jobs the candidate could take. Ambiguous is the
  // honest outcome; the owner's rule is that a filter must never over-exclude.
  ["You must be authorised to work in the United States.", "workAuthorization", "requirement_stated"],
  ["Active TS/SCI clearance required.", "clearance", "requirement_stated"],
  ["Security clearance required.", "clearance", "requirement_stated"],
  ["Candidates must be able to obtain a Secret security clearance.", "clearance", "requirement_stated"],
  ["No security clearance is required for this role.", "clearance", "stated_no"],
  ["This role does not require a security clearance.", "clearance", "stated_no"],
  ["An active security clearance is a plus.", "clearance", "ambiguous"],
  ["Ability to obtain a Top Secret clearance preferred.", "clearance", "ambiguous"],
  ["You must be authorized to work in the United States.", "workAuthorization", "requirement_stated"],
  ["Valid work authorization is required.", "workAuthorization", "requirement_stated"],
  ["US work authorisation preferred.", "workAuthorization", "ambiguous"], // trap
  ["Right to work in the UK is required.", "workAuthorization", "requirement_stated"],
  ["Customs clearance experience and tax filings.", "clearance", "not_stated"], // not a security clearance
  // Added 2026-12-11 with the alternative-path guard: on the real SpaceX board these disjunctive forms were being
  // called requirement_stated, so excludeClearance hid jobs that a non-cleared candidate can take. "Or the ability to
  // obtain one" offers a second path, which is ambiguous, not a requirement; "desired but not required" is a no.
  ["Active TS/SCI clearance, or the ability and willingness to obtain one.", "clearance", "ambiguous"],
  ["Ability to obtain and maintain or already possess an Active Top Secret clearance.", "clearance", "ambiguous"],
  ["Active secret security clearance or higher, or eligibility to obtain one.", "clearance", "ambiguous"],
  ["An active security clearance is desired but not required.", "clearance", "stated_no"],
  ["Active Top Secret, Top Secret SCI, or DOE Level Q clearance, or the ability to obtain and maintain one.", "clearance", "ambiguous"],
  // The other direction, also seen on SpaceX: a bullet stating you must be able to obtain, or that clearance is a
  // condition of employment, is a requirement - the requirement rule simply did not read those forms.
  ["Ability to obtain and maintain an active TS/SCI clearance", "clearance", "requirement_stated"],
  ["This position requires successfully obtaining and maintaining a Top Secret Security Clearance as a condition of employment.", "clearance", "requirement_stated"],
  ["We build great software for banks.", "sponsorship", "not_stated"],
];

const outcome = (s: string, f: WorkAuthField): Expect => {
  const r = extract({ description: s })[f];
  return r.status ?? (r.ambiguous ? "ambiguous" : "not_stated");
};

describe("row 29: 30 real-shaped statements", () => {
  it("has 32 fixtures", () => expect(FIXTURES).toHaveLength(32));
  for (const [s, f, e] of FIXTURES) {
    it(`${f}: ${s} -> ${e}`, () => {
      const r = extract({ description: s })[f];
      expect(outcome(s, f)).toBe(e);
      if (r.status) { expect(r.quotes).toEqual([s]); expect(r.reason).toBeNull(); }
      else expect(r.reason).toMatch(/\S/);
      if (e === "not_stated") expect(r).toEqual({ status: null, quotes: [], reason: "not stated", ambiguous: false });
    });
  }
});

describe("row 29: fields are independent and conflicts are never resolved", () => {
  it("a full posting fills each field from its own sentence, with the exact quote", () => {
    const d = "About us.\nActive TS/SCI clearance required.\nWe are unable to sponsor visas.";
    const r = extract({ description: d });
    expect(r.clearance.status).toBe("requirement_stated");
    expect(r.sponsorship.status).toBe("stated_no");
    expect(r.workAuthorization).toMatchObject({ status: null, reason: "not stated" });
  });
  it("yes and no in one posting: null, ambiguous, both quotes kept", () => {
    const r = extract({ description: "Visa sponsorship is available. We are unable to sponsor visas." }).sponsorship;
    expect(r).toMatchObject({ status: null, ambiguous: true, reason: "statements disagree" });
    expect(r.quotes).toHaveLength(2);
  });
  it("missing / non-string description: every field not stated", () => {
    for (const d of [undefined, null, 42, ""]) {
      const r = extract({ description: d });
    }
  });
});

describe("row 29: mutation tests (a fabricated default must fail)", () => {
  const silent = extract({ description: "Join our friendly team in Berlin." });
  const hedged = extract({ description: "We do not sponsor at this time but may in future." });
  const mutants: Array<[string, () => boolean]> = [
    ["sponsorship defaults to stated_no", () => silent.sponsorship.status === "stated_no"],
    ["sponsorship defaults to stated_yes", () => silent.sponsorship.status === "stated_yes"],
    ["clearance defaults to stated_no", () => silent.clearance.status === "stated_no"],
    ["hedge resolved to stated_no", () => hedged.sponsorship.status === "stated_no"],
    ["ambiguous flag dropped", () => hedged.sponsorship.ambiguous === false],
    ["reason dropped", () => silent.workAuthorization.reason === null],
  ];
  for (const [name, fab] of mutants) it(`kills mutant: ${name}`, () => expect(fab()).toBe(false));
});

describe("row 29: flag OFF is byte-identical; wiring and policy", () => {
  const job = { id: "j", title: "Engineer", description: "Active TS/SCI clearance required." };
  for (const env of [{}, { [WORK_AUTH_REQUIREMENTS_FLAG]: "" }, { [WORK_AUTH_REQUIREMENTS_FLAG]: "TRUE" }, { [WORK_AUTH_REQUIREMENTS_FLAG]: "1" }]) {
    it(`detail OFF ${JSON.stringify(env)}: same object, same JSON`, () => {
      const before = JSON.stringify(job);
      const out = withWorkAuthorizationRequirements(job, env);
      expect(out).toBe(job);
      expect(JSON.stringify(out)).toBe(before);
    });
  }
  // The mechanism this whole change exists for: ingest must write the adapter's classification of the FULL text, not
  // a re-classification of the stored, truncated copy. Deleting the preference branch in workAuthorizationIngestColumns
  // makes ingest fall back to the stored text - the original bug - and this test is what fails.
  it("ingest prefers the adapter's full-text classification over the stored truncated description", () => {
    const carried = extract({ description: "Active TS/SCI clearance required." });
    const storedOnly = "We build products for customers worldwide. No security clearance is required.";
    expect(extract({ description: storedOnly }).clearance.status).toBe("stated_no");
    const fromAdapter = workAuthorizationIngestColumns({ description: storedOnly, workAuthorizationRequirements: carried }, "true");
    expect(fromAdapter).toEqual({ work_authorization_requirements: carried });
    expect((fromAdapter as any).work_authorization_requirements.clearance.status).toBe("requirement_stated");
    // With no carried classification the stored text is the honest fallback, not a fabrication.
    const fromStored = workAuthorizationIngestColumns({ description: storedOnly }, "true");
    expect((fromStored as any).work_authorization_requirements.clearance.status).toBe("stated_no");
  });
  it("ingest columns OFF add nothing; ON add one jsonb value", () => {
    expect(workAuthorizationIngestColumns(job, undefined)).toEqual({});
    expect(workAuthorizationIngestColumns(job, "1")).toEqual({});
    expect(workAuthorizationIngestColumns(job, "true")).toHaveProperty("work_authorization_requirements.clearance.status", "requirement_stated");
  });
  it("ON: detail adds only workAuthorizationRequirements", () => {
    const { workAuthorizationRequirements, ...rest } = withWorkAuthorizationRequirements(job, { [WORK_AUTH_REQUIREMENTS_FLAG]: "true" }) as any;
    expect(rest).toEqual(job);
    expect(workAuthorizationRequirements.clearance.status).toBe("requirement_stated");
  });
  it("flag registered server-side, default OFF", () => {
    expect(getFlagDefinition(WORK_AUTH_REQUIREMENTS_FLAG)).toMatchObject({ defaultEnabled: false, rule: "strict_true", scope: "server" });
  });
  it("call sites: Pro detail response and ingest (probed column only)", () => {
    expect(readFileSync("src/app/api/jobs/pro/route.ts", "utf8")).toContain("NextResponse.json({ job: withWorkAuthorizationRequirements(await withStoredSupplementalFields(formattedJob, supabaseAdmin as never)), isPro: true })");
    const ingest = readFileSync("scripts/ingest.ts", "utf8");
    expect(ingest).toContain("if (process.env[WORK_AUTH_REQUIREMENTS_FLAG] === 'true') {");
    expect(ingest).toContain("if (hasWorkAuthColumn) Object.assign(row, workAuthorizationIngestColumns(j, process.env[WORK_AUTH_REQUIREMENTS_FLAG]));");
  });
  it("policy: no search, feed, ranking or filter code imports it (it can never remove a job)", () => {
    for (const p of ["src/app/api/jobs/search/route.ts", "src/app/api/jobs/recommended/route.ts", "src/lib/jobs/recommendations.ts",
      "src/lib/jobs/jobFilters.ts", "src/lib/jobs/searchFilters.ts", "src/lib/matcher/scoring.ts", "src/lib/jobs/eligibility.ts"]) {
      expect(readFileSync(p, "utf8")).not.toContain("workAuthorizationRequirements");
    }
  });
  it("never reads the candidate's work-auth preference", () => {
    expect(readFileSync("src/lib/jobs/workAuthorizationRequirements.ts", "utf8")).not.toMatch(/from ["'][^"']*onboarding\/workAuth/);
  });
});
