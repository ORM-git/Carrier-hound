import { afterEach, describe, expect, it, vi } from "vitest";

const cf = vi.hoisted(() => ({ env: undefined as Record<string, any> | undefined }));
const probe = vi.hoisted(() => ({ ok: true, calls: 0 }));
vi.mock("@/lib/jobs/yearsReadiness", () => ({ probeRequiredYearsColumns: async () => { probe.calls++; return probe.ok; }, probeWorkAuthRequirementsColumn: async () => { probe.calls++; return probe.ok; } }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: cf.env }) }));

const KEYS = ["NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY", "CM_EXCLUDED_SKILLS_RPC", "CM_PREFERRED_SKILLS_RANKING", "CM_COUNTRY_EQUALITY_ONLY", "PREFERENCE_EXCLUSIONS_ENABLED", "CM_WORK_AUTH_EXCLUSIONS"];
afterEach(() => { probe.ok = true; probe.calls = 0; for (const k of KEYS) delete process.env[k]; cf.env = undefined; });

describe("GET /api/jobs/capabilities", () => {
  it("is an edge, uncached route with no static-export-incompatible dynamic export (no build-time capture of server flags)", async () => {
    const m = await import("../capabilities/route");
    expect(m.runtime).toBe("edge");
    expect((m as Record<string, unknown>).dynamic).toBeUndefined();
  });
  it("reads the server flags on every request: off by default, on only with gate + service key + RPC flag", async () => {
    const { GET } = await import("../capabilities/route");
    let r = await GET();
    expect(await r.json()).toEqual({ savedConstraintsApplied: false, excludedSkillsFilter: false, preferredSkillsRanking: false, requiredYearsFilter: false, industryFilter: false, includedSkillsFilter: false, companyTypeFilter: false, titleExclusions: false, workAuthExclusions: false, workAuthRequirementsQueryable: false, countryEqualityOnly: false });
    expect(r.headers.get("cache-control")).toBe("no-store");
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
    r = await GET();
    expect((await r.json()).excludedSkillsFilter).toBe(false);
    process.env.CM_EXCLUDED_SKILLS_RPC = "1";
    process.env.CM_PREFERRED_SKILLS_RANKING = "1";
    expect(await (await GET()).json()).toEqual({ savedConstraintsApplied: true, excludedSkillsFilter: true, preferredSkillsRanking: true, requiredYearsFilter: true, industryFilter: false, includedSkillsFilter: false, companyTypeFilter: false, titleExclusions: false, workAuthExclusions: false, workAuthRequirementsQueryable: true, countryEqualityOnly: false });
    delete process.env.CM_EXCLUDED_SKILLS_RPC;
    expect((await (await GET()).json()).excludedSkillsFilter).toBe(false);
    // Company type: its own readiness flag plus the service key, the same gate as the others. The flag alone
    // must not publish it, or the saved company-type UI would unlock against a query that cannot apply it.
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.CM_COMPANY_TYPE_FILTER_RPC = "1";
    expect((await (await GET()).json()).companyTypeFilter).toBe(false);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
    expect((await (await GET()).json()).companyTypeFilter).toBe(true);
    delete process.env.CM_COMPANY_TYPE_FILTER_RPC;
    expect((await (await GET()).json()).companyTypeFilter).toBe(false);
    // Included skills: its own readiness flag plus the service key, same shape as the others. The flag alone
    // must not publish it, or the Include control would appear against a query that cannot honour it.
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    process.env.CM_INCLUDED_SKILLS = "1";
    expect((await (await GET()).json()).includedSkillsFilter).toBe(false);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
    expect((await (await GET()).json()).includedSkillsFilter).toBe(true);
    delete process.env.CM_INCLUDED_SKILLS;
    expect((await (await GET()).json()).includedSkillsFilter).toBe(false);
  });

  it("splits the exclusions: the title rules are honest on their own gate, the work-authorization ones need backfilled data", async () => {
    const { GET } = await import("../capabilities/route");
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
    // Gate on: the title rules (IC/manager, staffing) are applied; the description-classified ones are not,
    // because a queryable column is not populated data (measured live 12 Dec: identical id sets).
    process.env.PREFERENCE_EXCLUSIONS_ENABLED = "true";
    let caps = await (await GET()).json();
    expect(caps.titleExclusions).toBe(true);
    expect(caps.workAuthExclusions).toBe(false);
    // Owner sets the backfill flag only once the classification is populated.
    process.env.CM_WORK_AUTH_EXCLUSIONS = "1";
    caps = await (await GET()).json();
    expect(caps.workAuthExclusions).toBe(true);
    delete process.env.PREFERENCE_EXCLUSIONS_ENABLED;
    caps = await (await GET()).json();
    expect(caps.titleExclusions).toBe(false);
    expect(caps.workAuthExclusions).toBe(false);
    delete process.env.CM_WORK_AUTH_EXCLUSIONS;
  });

  it("Cloudflare bindings alone drive the answer; a binding wins over process.env in both directions", async () => {
    const { GET } = await import("../capabilities/route");
    cf.env = { NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS: "true", SUPABASE_SERVICE_ROLE_KEY: "x", CM_EXCLUDED_SKILLS_RPC: "1", CM_PREFERRED_SKILLS_RANKING: "1" };
    expect(await (await GET()).json()).toEqual({ savedConstraintsApplied: true, excludedSkillsFilter: true, preferredSkillsRanking: true, requiredYearsFilter: true, industryFilter: false, includedSkillsFilter: false, companyTypeFilter: false, titleExclusions: false, workAuthExclusions: false, workAuthRequirementsQueryable: true, countryEqualityOnly: false });
    // binding gate OFF, process gate ON: the binding wins, everything off
    cf.env = { ...cf.env, NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS: "false" };
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
    expect(await (await GET()).json()).toEqual({ savedConstraintsApplied: false, excludedSkillsFilter: false, preferredSkillsRanking: false, requiredYearsFilter: false, industryFilter: false, includedSkillsFilter: false, companyTypeFilter: false, titleExclusions: false, workAuthExclusions: false, workAuthRequirementsQueryable: false, countryEqualityOnly: false });
    // binding gate ON, process gate OFF
    cf.env = { ...cf.env, NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS: "true" };
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "false";
    expect((await (await GET()).json()).savedConstraintsApplied).toBe(true);
    // process gate only ON, no binding flags: gate true, features still off
    cf.env = undefined;
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
    expect(await (await GET()).json()).toEqual({ savedConstraintsApplied: true, excludedSkillsFilter: false, preferredSkillsRanking: false, requiredYearsFilter: false, industryFilter: false, includedSkillsFilter: false, companyTypeFilter: false, titleExclusions: false, workAuthExclusions: false, workAuthRequirementsQueryable: false, countryEqualityOnly: false });
  });
});

describe("countryEqualityOnly capability", () => {
  it("publishes the server's own country rule so the client pool cannot resolve it differently", async () => {
    const { GET } = await import("../capabilities/route");
    expect((await (await GET()).json()).countryEqualityOnly).toBe(false);
    process.env.CM_COUNTRY_EQUALITY_ONLY = "true";
    expect((await (await GET()).json()).countryEqualityOnly).toBe(true);
    // The deployment binding is what the route itself reads, so it has to drive this too.
    cf.env = { CM_COUNTRY_EQUALITY_ONLY: "false" };
    expect((await (await GET()).json()).countryEqualityOnly).toBe(false);
  });
});

describe("requiredYearsFilter capability", () => {
  it("is a live probe result behind the owner gate and service key; never probed without them; a failed probe is false", async () => {
    const { GET } = await import("../capabilities/route");
    expect((await (await GET()).json()).requiredYearsFilter).toBe(false);
    process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS = "true";
    expect((await (await GET()).json()).requiredYearsFilter).toBe(false); // no service key
    expect(probe.calls).toBe(0);
    process.env.SUPABASE_SERVICE_ROLE_KEY = "x";
    expect((await (await GET()).json()).requiredYearsFilter).toBe(true);
    probe.ok = false;
    const body = await (await GET()).json();
    expect(body.requiredYearsFilter).toBe(false);
    expect(body.savedConstraintsApplied).toBe(true);
  });
});
