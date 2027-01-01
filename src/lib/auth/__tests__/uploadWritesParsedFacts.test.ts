// SPEC 21 (29 Dec 2026). A reader who uploads at Step 2 and clicks nothing else must end with the facts the parse
// carried, not a contact-only row. Verified live on build 3d24e1c9aa1e: /profile said 0% and "No skills added yet"
// while /resume said the resume was read.
//
// Self-contained rather than added to onboardingStep2Routes: that file's fake answers every table with the storage
// pointer, which cannot show what `candidate_profiles` and `onboarding_resume_profiles` each hold. This one answers per
// table and mocks only the parse, so the contact write, the facts sync and the route's own try/catch all run for real.
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  admin: null as any,
  parse: null as any,
  plan: "paid" as "paid" | "unpaid" | "unknown",
}));
vi.mock("@/lib/auth/paidOnboardingGate", () => ({ evaluatePaidGate: async () => state.plan, hasPaidForPlan: async () => false }));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: () => state.admin,
  getClientIpFromRequest: () => "1.2.3.4",
  getRuntimeEnv: (name: string, env?: Record<string, any>) => (env && env[name]) ?? process.env[name],
  AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT: 2000,
  checkRateLimit: () => ({ allowed: true, retryAfter: 0, currentCount: 1 }),
}));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => undefined }));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: async () => ({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }),
}));
// Only the parse is stubbed; saveResumeProfile, saveOnboardingContact and the sync stay real.
vi.mock("@/lib/onboarding/resumeParse", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/onboarding/resumeParse")>();
  return { ...real, parseOnboardingResume: (...args: any[]) => state.parse(...args) };
});

import { POST as postResume } from "@/app/api/onboarding/resume/route";
import { RESUME_MIME } from "@/lib/onboarding/step2Resume";

const USER_ID = "11111111-2222-3333-4444-555555555555";
const PDF = new TextEncoder().encode("%PDF-1.7\n%%EOF");
const PARSED_AT = "2026-12-29T01:00:00.000Z";

const PARSED_PROFILE = {
  skills: ["React", "TypeScript"],
  experience: [{ title: "Backend Engineer", company: "Acme", start: "2021", end: null }],
  education: [{ school: "NIT", degree: "B.Tech" }],
  name: "Asha Rao",
  headline: "Backend engineer",
  summary: "Ten years of payments.",
};

function makeAdmin(tables: Record<string, { row: any; upsertError?: any; throwOnUpsert?: boolean }>) {
  const calls = { upserts: [] as any[], rpc: [] as any[] };
  return {
    calls,
    auth: {
      getUser: async () => ({ data: { user: { id: USER_ID, user_metadata: {} } }, error: null }),
      admin: { updateUserById: async () => ({ data: {}, error: null }) },
    },
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: tables[table]?.row ?? null, error: null }) }) }),
      upsert: async (row: any) => {
        if (tables[table]?.throwOnUpsert) throw new Error("connection reset during upsert");
        calls.upserts.push({ table, row });
        return { error: tables[table]?.upsertError ?? null };
      },
    }),
    storage: { from: () => ({ upload: async () => ({ error: null }), remove: async () => ({ error: null }) }) },
    rpc: async (name: string, args: any) => {
      calls.rpc.push({ name, args });
      return { data: [], error: null };
    },
  };
}

function uploadRequest() {
  const form = new FormData();
  form.append("file", new File([PDF], "cv.pdf", { type: RESUME_MIME.pdf }));
  return new Request("http://localhost/api/onboarding/resume", {
    method: "POST",
    headers: { authorization: "Bearer good", "cf-connecting-ip": "1.2.3.4" },
    body: form,
  });
}

beforeEach(() => {
  state.plan = "paid";
  process.env.NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED = "true";
  state.parse = async () => ({ status: "parsed", source: "ai", contact: { email: "asha@example.com" }, profile: PARSED_PROFILE });
});

describe("SPEC 21: the Step-2 upload writes the facts it parsed", () => {
  it("a first resume leaves skills, experience, name, headline and a confirmation stamp", async () => {
    state.admin = makeAdmin({
      onboarding_resume_profiles: { row: { parse_status: "parsed", profile: PARSED_PROFILE, parsed_at: PARSED_AT } },
      // The production shape: the contact write a few lines earlier has already created the row. "No row exists" is
      // false by the time the facts sync asks, which is the trap this card exists for.
      candidate_profiles: { row: { confirmed_at: null, email: "asha@example.com", updated_at: "2026-12-29T01:00:05.000Z" } },
    });
    const res = await postResume(uploadRequest());
    expect(res.status).toBe(200);
    expect((await res.json()).ok).toBe(true);

    const facts = state.admin.calls.upserts.map((u: any) => u.row).filter((r: any) => r.experience_json || r.name);
    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      user_id: USER_ID,
      skills: PARSED_PROFILE.skills,
      experience_json: PARSED_PROFILE.experience,
      education_json: PARSED_PROFILE.education,
      name: "Asha Rao",
      headline: "Backend engineer",
    });
    // The profile read requires a confirmation stamp on a row it will treat as confirmed.
    expect(facts[0].confirmed_at).toBe(PARSED_AT);
  });

  it.each(["unpaid", "unknown"] as const)("an account whose plan is %s keeps its upload and gets no facts in its profile", async (plan) => {
    state.plan = plan;
    state.admin = makeAdmin({
      onboarding_resume_profiles: { row: { parse_status: "parsed", profile: PARSED_PROFILE, parsed_at: PARSED_AT } },
      candidate_profiles: { row: null },
    });
    const res = await postResume(uploadRequest());
    expect(res.status).toBe(200);
    expect(state.admin.calls.rpc.some((c: any) => c.name === "save_onboarding_resume_profile")).toBe(true);
    const profile = state.admin.calls.upserts.filter((u: any) => u.table === "candidate_profiles").map((u: any) => u.row);
    for (const key of ["skills", "experience_json", "education_json", "name", "headline", "summary", "confirmed_at"]) {
      expect(profile.some((row: any) => key in row), key).toBe(false);
    }
  });

  it("a failed facts sync does not fail the upload", async () => {
    // The sync throws, not the fake returning an error: the claim is that the route's own catch swallows it.
    state.admin = makeAdmin({
      onboarding_resume_profiles: { row: { parse_status: "parsed", profile: PARSED_PROFILE, parsed_at: PARSED_AT } },
      candidate_profiles: { row: null, throwOnUpsert: true },
    });
    const res = await postResume(uploadRequest());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.fileName).toBe("cv.pdf");
    // The upload still happened and the parse still ran.
    expect(state.admin.calls.rpc.some((c: any) => c.name === "save_onboarding_resume_profile")).toBe(true);
  });

  it("a reader with hand-typed facts but no confirmation is untouched at upload", async () => {
    state.admin = makeAdmin({
      onboarding_resume_profiles: { row: { parse_status: "parsed", profile: PARSED_PROFILE, parsed_at: PARSED_AT } },
      candidate_profiles: { row: { confirmed_at: null, skills: ["Hand-typed"], name: "Asha typed this" } },
    });
    const res = await postResume(uploadRequest());
    expect(res.status).toBe(200);
    // Nothing from the parse reaches the profile: no experience, no parsed name, no parsed skills.
    const written = state.admin.calls.upserts.map((u: any) => u.row);
    expect(written.some((r: any) => r.experience_json)).toBe(false);
    expect(written.some((r: any) => r.name === "Asha Rao")).toBe(false);
    expect(written.some((r: any) => Array.isArray(r.skills))).toBe(false);
  });

  it("replace-without-Finish changes nothing: a confirmed row is never rewritten at upload", async () => {
    // onboarding.ts:441 - "Never at upload". A reader who replaces the file and never finishes has not committed the
    // new facts, so the facts they curated and confirmed stand. This pins that the new call did not widen that rule.
    state.admin = makeAdmin({
      onboarding_resume_profiles: { row: { parse_status: "parsed", profile: PARSED_PROFILE, parsed_at: PARSED_AT } },
      candidate_profiles: { row: { confirmed_at: "2026-12-20T10:00:00.000Z", skills: ["Curated"], name: "Asha" } },
    });
    const res = await postResume(uploadRequest());
    expect(res.status).toBe(200);
    const written = state.admin.calls.upserts.map((u: any) => u.row);
    expect(written.some((r: any) => r.experience_json || r.skills || r.name)).toBe(false);
  });

  it("the profile's own completion inputs are satisfied after a first upload", async () => {
    // This stands in for the /profile render, not for it: the page is not exercised here. What it pins is the input the
    // page's strength calculation reads - a row with skills and experience is not the 0% / "No skills added yet" state,
    // and that is the disagreement with /resume this card removes.
    state.admin = makeAdmin({
      onboarding_resume_profiles: { row: { parse_status: "parsed", profile: PARSED_PROFILE, parsed_at: PARSED_AT } },
      candidate_profiles: { row: { confirmed_at: null, email: "asha@example.com", updated_at: "2026-12-29T01:00:05.000Z" } },
    });
    await postResume(uploadRequest());
    const facts = state.admin.calls.upserts.map((u: any) => u.row).filter((r: any) => r.experience_json)[0];
    expect(Array.isArray(facts.skills) && facts.skills.length).toBeGreaterThan(0);
    expect(Array.isArray(facts.experience_json) && facts.experience_json.length).toBeGreaterThan(0);
    expect(facts.confirmed_at).toBe(PARSED_AT);
  });
});
