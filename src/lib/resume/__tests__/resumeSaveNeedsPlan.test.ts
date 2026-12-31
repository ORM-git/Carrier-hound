// 31 Dec 2026: POST /api/resume/profile asked for a session and never for a plan, and the browser wrote the same table
// itself, so a Free account could save a resume with one request made by hand. Both doors are held here.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ sub: null as any, subError: null as any, user: { id: "u-1", email: "r@example.invalid" } as any, writes: [] as any[] }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => (h.user ? { data: { user: h.user }, error: null } : { data: { user: null }, error: { message: "bad jwt" } }) },
    from: (table: string) => {
      if (table === "candidate_profiles") return { upsert: async (row: any) => { h.writes.push(row); return { error: null }; } };
      if (table !== "subscriptions") throw new Error(`unexpected table ${table}`);
      const q: any = { select: () => q, eq: () => q, order: () => q, limit: () => q, maybeSingle: async () => ({ data: h.sub, error: h.subError }) };
      return q;
    },
  }),
}));

import { POST } from "@/app/api/resume/profile/route";

const day = 86_400_000;
const at = (ms: number) => new Date(Date.now() + ms).toISOString();
const save = async () => {
  const res = await POST(new Request("http://localhost:3000/api/resume/profile", {
    method: "POST",
    headers: { Authorization: "Bearer tok", "content-type": "application/json" },
    body: JSON.stringify({ profile: { name: "By Hand", user_id: "someone-else" } }),
  }));
  return { status: res.status, body: await res.json(), cache: res.headers.get("cache-control") };
};

beforeEach(() => {
  Object.assign(h, { sub: null, subError: null, user: { id: "u-1", email: "r@example.invalid" }, writes: [] });
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-fake";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fake.supabase.co";
});

describe("the save route needs a plan, not only a session", () => {
  it.each([
    ["no plan row", null],
    ["a plan that ended", { status: "active", plan_id: "monthly", current_period_end: at(-day) }],
    ["a cancelled plan", { status: "canceled", plan_id: "monthly", current_period_end: at(-day) }],
  ])("%s: 403 and nothing is written", async (_label, sub) => {
    h.sub = sub;
    expect(await save()).toEqual({ status: 403, body: { error: "Pro plan required", code: "PRO_REQUIRED" }, cache: "private, no-store" });
    expect(h.writes).toEqual([]);
  });

  it.each([
    ["an active plan", { status: "active", plan_id: "monthly", current_period_end: at(day) }],
    ["a plan in its grace days", { status: "in_grace_period", plan_id: "monthly", current_period_end: at(-day), grace_period_end: at(day) }],
  ])("%s saves, for the session's own row", async (_label, sub) => {
    h.sub = sub;
    expect((await save()).status).toBe(200);
    expect(h.writes).toHaveLength(1);
    expect(h.writes[0]).toMatchObject({ user_id: "u-1", name: "By Hand" });
  });

  it("a plan that cannot be read is not a Free verdict: 503, try again, nothing written", async () => {
    h.subError = { message: "timeout" };
    expect(await save()).toMatchObject({ status: 503, body: { code: "PLAN_CHECK_UNAVAILABLE" } });
    expect(h.writes).toEqual([]);
  });

  it("no session is still 401", async () => {
    h.user = null;
    expect((await save()).status).toBe(401);
  });
});

describe("the table itself takes no write from the browser's roles", () => {
  it("after the migration a signed-in account can read and delete its row, and cannot insert or update it", async () => {
    const db = new PGlite();
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT '00000000-0000-0000-0000-000000000001'::uuid $$;
      GRANT USAGE ON SCHEMA auth, public TO anon, authenticated, service_role;
      CREATE TABLE public.candidate_profiles (user_id uuid PRIMARY KEY, name text);
      ALTER TABLE public.candidate_profiles ENABLE ROW LEVEL SECURITY;
      GRANT ALL ON public.candidate_profiles TO anon, authenticated, service_role;
      CREATE POLICY own ON public.candidate_profiles FOR ALL TO authenticated USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
    `);
    const as = async (role: string, sql: string) => {
      await db.exec(`SET ROLE ${role}`);
      try { return (await db.query(sql)).affectedRows ?? 0; } catch (e: any) { return e.code as string; } finally { await db.exec("RESET ROLE"); }
    };
    const insert = "INSERT INTO public.candidate_profiles VALUES ('00000000-0000-0000-0000-000000000001', 'by hand')";
    const update = "UPDATE public.candidate_profiles SET name = 'changed'";
    expect(await as("authenticated", insert), "before the migration the direct write works").toBe(1);

    await db.exec(readFileSync("supabase/migrations/20261231c_candidate_profiles_server_writes_only.sql", "utf8"));
    expect(await as("authenticated", update)).toBe("42501");
    expect(await as("authenticated", "SELECT * FROM public.candidate_profiles")).not.toBe("42501");
    expect(await as("authenticated", "DELETE FROM public.candidate_profiles")).toBe(1);
    expect(await as("authenticated", insert)).toBe("42501");
    expect(await as("authenticated", `${insert} ON CONFLICT (user_id) DO UPDATE SET name = 'x'`)).toBe("42501");
    expect(await as("anon", insert)).toBe("42501");
    expect(await as("service_role", insert)).toBe(1);
    expect(await as("service_role", update)).toBe(1);
    await db.close();
  }, 30_000);
});
