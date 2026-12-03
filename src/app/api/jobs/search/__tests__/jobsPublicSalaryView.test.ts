// Row 9 / #1037 F4: jobs_public serves salary to signed-in users only (owner 24 Nov policy, view change 3 Dec).
// Real Postgres (PGlite): the live 20261116d view is created first, then 20261203a is applied on top, so this
// also proves CREATE OR REPLACE is column-compatible with the current definition.
// auth.uid()/auth.jwt() are stubbed the way Supabase defines them (request.jwt.claims).
// The view has no tier: Free and Pro are both "signed in" here; Pro paid fields come from /api/jobs/pro.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { PGlite } from "@electric-sql/pglite";

vi.setConfig({ testTimeout: 30000 });

const ROOT = join(__dirname, "..", "..", "..", "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");
const CURRENT_VIEW = /CREATE OR REPLACE VIEW public\.jobs_public AS[\s\S]*?GRANT SELECT ON public\.jobs_public TO anon, authenticated, service_role;/.exec(
  read("supabase/migrations/20261116d_repair_642_identity_and_similarity_safety.sql")
)![0];
const MIGRATION = read("supabase/migrations/20261203a_jobs_public_signed_in_salary.sql");

const IDA = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"; // salary present
const IDB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"; // salary absent
const SALARY_COLS = ["salary_text", "salary_min", "salary_max", "currency", "salary_period"] as const;
const CLAIMS = {
  guest: "", // anon key only: no sub
  free: JSON.stringify({ sub: "11111111-1111-4111-8111-111111111111", role: "authenticated" }),
  pro: JSON.stringify({ sub: "22222222-2222-4222-8222-222222222222", role: "authenticated" }),
  anonymousAuth: JSON.stringify({ sub: "33333333-3333-4333-8333-333333333333", role: "authenticated", is_anonymous: true }),
};
type Audience = keyof typeof CLAIMS;

let db: PGlite;
let columnsBefore: string[];
const columns = async () =>
  (await db.query<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'jobs_public' ORDER BY ordinal_position"
  )).rows.map((r) => r.column_name);
const asAudience = async (who: Audience) => {
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [CLAIMS[who]]);
  const rows = (await db.query<Record<string, any>>("SELECT * FROM public.jobs_public ORDER BY id")).rows;
  return Object.fromEntries(rows.map((r) => [r.id, r]));
};

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
      $$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT nullif(auth.jwt() ->> 'sub', '')::uuid $$;
    CREATE TABLE public.jobs (
      id uuid PRIMARY KEY, title text, location text, remote boolean, remote_scope text, remote_eligibility text,
      job_type text, category text, country text, country_code text, seniority text, verified boolean, source_type text,
      first_seen_at timestamptz, last_seen_at timestamptz, discovered_at timestamptz, posted_at timestamptz,
      created_at timestamptz DEFAULT now(), status text, is_active boolean,
      company text, description text, apply_url text, skills text[],
      salary_text text, salary_min numeric(12, 2), salary_max numeric(12, 2), currency text, salary_period text,
      role_category text, top_keywords text[], is_remote boolean
    );
    INSERT INTO public.jobs (id, title, status, is_active, company, description, apply_url, skills,
      salary_text, salary_min, salary_max, currency, salary_period) VALUES
      ('${IDA}', 'Backend Engineer', 'active', true, 'Acme Corp', 'secret desc', 'https://acme.example/apply', '{Node.js}',
       '$123,456 - $123,999 /yr', 123456, 123999, 'USD', 'year'),
      ('${IDB}', 'Backend Engineer', 'active', true, 'Boreal Corp', 'secret desc', 'https://boreal.example/apply', '{Go}',
       NULL, NULL, NULL, NULL, NULL);
  `);
  await db.exec(CURRENT_VIEW);
  columnsBefore = await columns();
  await db.exec(MIGRATION);
}, 60000);
afterAll(async () => { await db?.close(); });

describe("20261203a jobs_public salary gate", () => {
  it("keeps every existing column in place and only appends structured salary", async () => {
    expect(await columns()).toEqual([...columnsBefore, "salary_min", "salary_max", "currency", "salary_period"]);
  });

  it.each(["guest", "anonymousAuth"] as const)("%s: every salary column is NULL for present and absent", async (who) => {
    const jobs = await asAudience(who);
    for (const id of [IDA, IDB]) for (const c of SALARY_COLS) expect(jobs[id][c], `${who} ${id} ${c}`).toBeNull();
  });

  it.each(["free", "pro"] as const)("%s: salary when present, NULL (UI: Not disclosed) when absent", async (who) => {
    const jobs = await asAudience(who);
    expect(jobs[IDA].salary_text).toBe("$123,456 - $123,999 /yr");
    expect(Number(jobs[IDA].salary_min)).toBe(123456);
    expect(Number(jobs[IDA].salary_max)).toBe(123999);
    expect(jobs[IDA].currency).toBe("USD");
    expect(jobs[IDA].salary_period).toBe("year");
    for (const c of SALARY_COLS) expect(jobs[IDB][c], `${who} absent ${c}`).toBeNull();
  });

  it("same job IDs: guest vs Free vs Pro differ only in salary; other paid fields stay masked for all", async () => {
    const [guest, free, pro] = [await asAudience("guest"), await asAudience("free"), await asAudience("pro")];
    expect(Object.keys(free)).toEqual(Object.keys(guest));
    expect(Object.keys(pro)).toEqual(Object.keys(guest));
    const withoutSalary = (r: Record<string, any>) => Object.fromEntries(Object.entries(r).filter(([k]) => !(SALARY_COLS as readonly string[]).includes(k)));
    for (const id of [IDA, IDB]) {
      expect(withoutSalary(free[id])).toEqual(withoutSalary(guest[id]));
      expect(pro[id]).toEqual(free[id]);
      for (const r of [guest[id], free[id], pro[id]]) {
        expect(r.company).toBe("Verified Employer");
        expect(r.description).toBeNull();
        expect(r.apply_url).toBeNull();
        expect(r.skills).toEqual([]);
      }
    }
  });
});
