import { describe, it, expect } from "vitest";
import {
  classifyTitleTrack,
  isStaffingAgency,
  parsePreferenceExclusionParams,
  preferenceExclusionsActive,
  applyPreferenceExclusions,
  STAFFING_AGENCY_NAMES,
} from "../preferenceExclusions";
import { extractWorkAuthorizationRequirements } from "../workAuthorizationRequirements";

// Owner 9 Dec: locked Preference-sheet exclusions built to really work. Unknown/unclear rows always stay visible.

describe("classifyTitleTrack", () => {
  it("manager/head/director/VP titles classify as manager", () => {
    expect(classifyTitleTrack("Engineering Manager")).toBe("manager");
    expect(classifyTitleTrack("Head of Data")).toBe("manager");
    expect(classifyTitleTrack("Director of Product")).toBe("manager");
    expect(classifyTitleTrack("VP of Sales")).toBe("manager");
    expect(classifyTitleTrack("Vice President, Operations")).toBe("manager");
    expect(classifyTitleTrack("Team Lead, Support")).toBe("manager");
  });
  it("clear IC titles classify as ic", () => {
    expect(classifyTitleTrack("Senior Software Engineer")).toBe("ic");
    expect(classifyTitleTrack("Data Analyst")).toBe("ic");
    expect(classifyTitleTrack("Product Designer")).toBe("ic");
    expect(classifyTitleTrack("QA Intern")).toBe("ic");
  });
  it("unclear titles stay unclear (visible under both)", () => {
    expect(classifyTitleTrack("Programme Manager")).toBe("manager"); // manager word present
    expect(classifyTitleTrack("Scrum Master")).toBe("unclear");
    expect(classifyTitleTrack("")).toBe("unclear");
    expect(classifyTitleTrack(null)).toBe("unclear");
  });
  it("a title with both signals is manager-led", () => {
    expect(classifyTitleTrack("Software Engineer Manager")).toBe("manager");
  });
});

describe("isStaffingAgency", () => {
  it("matches curated agency names case-insensitively", () => {
    expect(isStaffingAgency("Robert Half")).toBe(true);
    expect(isStaffingAgency("TEKsystems, Inc.")).toBe(true);
    expect(isStaffingAgency("randstad india")).toBe(true);
  });
  it("does not match consultancies or product companies", () => {
    expect(isStaffingAgency("Tata Consultancy Services")).toBe(false);
    // Word boundaries (QA2 r397): listed name inside a longer word must NOT match; standalone must.
    expect(isStaffingAgency("Haystack")).toBe(false);
    expect(isStaffingAgency("Haystack Global")).toBe(false);
    expect(isStaffingAgency("Hays")).toBe(true);
    expect(isStaffingAgency("Hays plc")).toBe(true);
    expect(isStaffingAgency("ManpowerGroup")).toBe(true);
    expect(isStaffingAgency("Randstad")).toBe(true);
    expect(isStaffingAgency("Grandstad")).toBe(false);
    expect(isStaffingAgency("Google")).toBe(false);
    expect(isStaffingAgency(null)).toBe(false);
    expect(isStaffingAgency("Manager")).toBe(false);
    // Real employers whose names contain an agency word but are not that agency (measured 2026-12-11 in our own config).
    expect(isStaffingAgency("Fort Hays Tech | North Central")).toBe(false);
    expect(isStaffingAgency("Huxley Bertram Engineering Limited")).toBe(false);
    expect(isStaffingAgency("Adecco Group")).toBe(true);
    expect(isStaffingAgency("Randstad India")).toBe(true);
    expect(isStaffingAgency("TEKsystems Global Services in India")).toBe(true);
    expect(isStaffingAgency("Allegis Global Solutions")).toBe(true);
  });
  it("list has no empty entries", () => {
    expect(STAFFING_AGENCY_NAMES.every((n) => n.length >= 4)).toBe(true);
  });
});

describe("work auth classification drives the clearance/citizen exclusions", () => {
  it("requirement_stated rows are the only ones excluded", () => {
    const required = extractWorkAuthorizationRequirements({ description: "Active TS/SCI clearance required for this role." });
    expect(required.clearance.status).toBe("requirement_stated");
    const citizen = extractWorkAuthorizationRequirements({ description: "Must be a US citizen." });
    expect(citizen.citizenship.status).toBe("requirement_stated");
    const silent = extractWorkAuthorizationRequirements({ description: "Great role, flexible hours." });
    expect(silent.clearance.status).toBeNull();
    expect(silent.citizenship.status).toBeNull();
    const noNeed = extractWorkAuthorizationRequirements({ description: "No security clearance is required." });
    expect(noNeed.clearance.status).toBe("stated_no");
  });
});

describe("parsePreferenceExclusionParams", () => {
  it("parses strict true and the two role tracks only", () => {
    const p = new URLSearchParams("excludeClearance=true&excludeCitizenOnly=1&roleTrack=manager&excludeStaffing=true");
    expect(parsePreferenceExclusionParams(p)).toEqual({
      excludeClearance: true,
      excludeCitizenOnly: false, // strict "true" only
      roleTrack: "manager",
      excludeStaffingAgencies: true,
    });
    expect(preferenceExclusionsActive(parsePreferenceExclusionParams(p))).toBe(true);
    expect(preferenceExclusionsActive(parsePreferenceExclusionParams(new URLSearchParams("roleTrack=nonsense")))).toBe(false);
  });
});

describe("applyPreferenceExclusions", () => {
  const capture = () => {
    const calls: Array<{ m: string; args: unknown[] }> = [];
    const q: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "or" || prop === "not") return (...args: unknown[]) => (calls.push({ m: String(prop), args }), q);
        return () => q;
      },
    });
    return { q, calls };
  };

  it("clearance exclusion keeps NULL rows visible (is.null or status != requirement_stated)", () => {
    const { q, calls } = capture();
    applyPreferenceExclusions(q, { excludeClearance: true });
    expect(calls.length).toBe(1);
    expect(calls[0].m).toBe("or");
    const f = String(calls[0].args[0]);
    expect(f).toContain("work_authorization_requirements.is.null");
    expect(f).toContain("clearance->>status.neq.requirement_stated");
  });

  it("citizen-only exclusion mirrors clearance", () => {
    const { q, calls } = capture();
    applyPreferenceExclusions(q, { excludeCitizenOnly: true });
    const f = String(calls[0].args[0]);
    expect(f).toContain("citizenship->>status.neq.requirement_stated");
  });

  it("roleTrack=manager keeps titles with no IC signal or a manager signal", () => {
    const { q, calls } = capture();
    applyPreferenceExclusions(q, { roleTrack: "manager" });
    const f = String(calls[0].args[0]);
    expect(f).toContain("title.not.ilike.");
    expect(f).toContain("title.ilike.");
    expect(f.startsWith("and(")).toBe(true);
  });

  it("roleTrack=ic mirrors the manager shape", () => {
    const { q, calls } = capture();
    applyPreferenceExclusions(q, { roleTrack: "ic" });
    const f = String(calls[0].args[0]);
    expect(f).toContain("title.not.ilike.");
  });

  it("staffing exclusion emits one word-bounded not-imatch per curated name", () => {
    const { q, calls } = capture();
    applyPreferenceExclusions(q, { excludeStaffingAgencies: true });
    expect(calls.length).toBe(STAFFING_AGENCY_NAMES.length);
    expect(calls.every((c) => c.m === "not" && c.args[0] === "company" && c.args[1] === "imatch")).toBe(true);
    // Behaviour changed deliberately on 2026-12-11: a word-bounded match anywhere in the name hid real employers
    // ("Fort Hays Tech | North Central" on "hays", "Huxley Bertram Engineering" on "huxley"). The pattern now
    // anchors the agency name at the start of the company name and allows only corporate continuations after it.
    expect(calls.every((c) => typeof c.args[2] === "string" && (c.args[2] as string).startsWith("^"))).toBe(true);
    expect(calls.every((c) => typeof c.args[2] === "string" && !(c.args[2] as string).includes("\\y"))).toBe(true);
  });

  it("no active exclusion leaves the query untouched", () => {
    const { q, calls } = capture();
    applyPreferenceExclusions(q, {});
    expect(calls.length).toBe(0);
  });
});

describe("resolvePreferenceExclusionsForQuery degrade guard (QA2 r397)", () => {
  it("column missing (probe errors): clearance/citizen degrade to no-op, title/staffing kept", async () => {
    const { resolvePreferenceExclusionsForQuery } = await import("@/lib/jobs/preferenceExclusions.server");
    const broken = { from: () => { throw new Error("column does not exist"); } };
    const out = await resolvePreferenceExclusionsForQuery(broken as any, {
      excludeClearance: true,
      excludeCitizenOnly: true,
      roleTrack: "manager",
      excludeStaffingAgencies: true,
    });
    expect(out.excludeClearance).toBe(false);
    expect(out.excludeCitizenOnly).toBe(false);
    expect(out.roleTrack).toBe("manager");
    expect(out.excludeStaffingAgencies).toBe(true);
  });
  it("no work-auth exclusion requested: passes through untouched, no probe needed", async () => {
    const { resolvePreferenceExclusionsForQuery } = await import("@/lib/jobs/preferenceExclusions.server");
    const out = await resolvePreferenceExclusionsForQuery(null as any, { roleTrack: "ic" });
    expect(out.roleTrack).toBe("ic");
  });
});
