import { beforeEach, describe, expect, it, vi } from "vitest";

const state: { rows: Array<{ skill: unknown }> | null; error: { message: string } | null } = { rows: [], error: null };
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    from: (table: string) => {
      expect(table).toBe("skill_suggestions");
      return { select: () => ({ order: () => ({ limit: async () => ({ data: state.rows, error: state.error }) }) }) };
    },
  }),
}));
vi.mock("@/lib/api/sharedRateLimit", () => ({ checkSharedRateLimit: async () => ({ allowed: true, retryAfter: 0 }) }));

async function call() {
  const { GET } = await import("../route");
  return GET(new Request("https://careermonke.com/api/jobs/skill-suggestions"));
}

describe("GET /api/jobs/skill-suggestions", () => {
  beforeEach(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon";
    state.rows = [];
    state.error = null;
  });
  it("returns skills in table order, de-duplicated, trimmed, strings only", async () => {
    state.rows = [{ skill: "Python" }, { skill: " python " }, { skill: "React" }, { skill: 7 }, { skill: "" }];
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skills: ["Python", "React"] });
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=3600");
  });
  it("degrades to an empty list when the table is missing or errors", async () => {
    state.rows = null;
    state.error = { message: 'relation "public.skill_suggestions" does not exist' };
    const res = await call();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ skills: [] });
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
  });
});
