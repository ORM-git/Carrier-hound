// A resume delete must close every door the ranking read opens (30 Dec 2026).
//
// Measured on build a80ea9fa as the Pro test account: the row went, the page said "Add your resume", and the next read
// still answered `x-cm-resume: present` with `personalized: true` - 35 seconds after the delete, with `prepoolcache` a
// MISS. A cache miss returning a value that is still true is not a TTL problem: the ranking read has two doors
// (`resumeParse.ts:415-436`), and the delete was closing only the first.
//
// So the cell is the reader's promise, not the header: after the delete, a cold read of the ranking profile finds
// nothing.
import { describe, it, expect, vi, beforeAll, beforeEach } from "vitest";

const state = vi.hoisted(() => ({
  tables: {} as Record<string, any[]>,
  deleted: [] as string[],
  removed: [] as string[],
  prefsUpdates: [] as any[],
}));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: () => client(),
  getClientIpFromRequest: () => "203.0.113.9",
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimitStrict: async () => ({ allowed: true, retry_after: 0, current_count: 1 }),
}));
vi.mock("@/lib/onboarding/uploadRateLimit", () => ({ uploadRateLimitOptions: () => ({}) }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/config/onboarding", () => ({ isOnboardingStep2EnabledServer: () => true }));

function client() {
  const from = (table: string) => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      order: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: (state.tables[table] || [])[0] ?? null, error: null }),
      delete: () => {
        state.deleted.push(table);
        state.tables[table] = [];
        return chain;
      },
      update: (patch: any) => {
        if (table === "user_preferences") state.prefsUpdates.push(patch);
        return chain;
      },
      then: (resolve: any) => resolve({ data: (state.tables[table] || []), error: null }),
    };
    return chain;
  };
  return {
    auth: { getUser: async () => ({ data: { user: { id: "u-1" } }, error: null }) },
    from,
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          state.removed.push(...paths);
          return { error: null };
        },
      }),
    },
  };
}

let DELETE: (r: Request) => Promise<Response>;
let loadResumeProfileForRankingWithOutcome: (client: any, userId: string) => Promise<{ profile: unknown }>;
beforeAll(async () => {
  DELETE = (await import("@/app/api/onboarding/resume/route")).DELETE;
  loadResumeProfileForRankingWithOutcome = (await import("@/lib/onboarding/resumeParse")).loadResumeProfileForRankingWithOutcome;
}, 60000);

beforeEach(() => {
  state.deleted = [];
  state.removed = [];
  state.prefsUpdates = [];
  state.tables = {
    onboarding_resume_uploads: [{ storage_path: "u-1/resume.pdf" }],
    onboarding_resume_profiles: [{ parse_status: "parsed", source_storage_path: "u-1/resume.pdf", profile: { skills: ["go"], jobTitles: ["Backend Engineer"] } }],
    // The second door: a row that answers "this reader has resume signals" all by itself.
    candidate_profiles: [{ user_id: "u-1", confirmed_at: "2026-12-01T00:00:00Z", skills: ["go"], headline: "Backend Engineer" }],
  };
});

describe("a resume delete closes every door the ranking read opens", () => {
  it("clears the pointer row, the parsed profile, the candidate row, and the document", async () => {
    const res = await DELETE(new Request("https://x.test/api/onboarding/resume", { method: "DELETE", headers: { Authorization: "Bearer tok" } }));
    expect(res.status).toBe(200);
    expect(state.deleted).toEqual(expect.arrayContaining(["onboarding_resume_uploads", "onboarding_resume_profiles", "candidate_profiles"]));
    expect(state.removed).toContain("u-1/resume.pdf");
  });

  it("records that the reader removed it, so the gate does not read this as an incomplete account", async () => {
    // Without this the three resume stores are empty and a completed account is sent back to onboarding step 2: the
    // delete would lock a paying reader out of the feed instead of leaving them with an unpersonalised one.
    await DELETE(new Request("https://x.test/api/onboarding/resume", { method: "DELETE", headers: { Authorization: "Bearer tok" } }));
    expect(state.prefsUpdates, "the dismissal was not recorded").toHaveLength(1);
    expect(state.prefsUpdates[0].resume_dismissed_at).toEqual(expect.any(String));
  });

  it("and a cold read afterwards finds no resume signals at all", async () => {
    await DELETE(new Request("https://x.test/api/onboarding/resume", { method: "DELETE", headers: { Authorization: "Bearer tok" } }));
    // The same read the feed makes, against the tables as the delete left them: no cache involved, nothing to expire.
    const { profile } = await loadResumeProfileForRankingWithOutcome(client(), "u-1");
    expect(profile, "the ranking read still found resume signals after the delete").toBeNull();
  });
});
