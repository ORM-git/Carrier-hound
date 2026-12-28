import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const migration = (name: string) => readFileSync(join(process.cwd(), "supabase/migrations", name), "utf8");
const pro = "11111111-1111-4111-8111-111111111111";
const free = "22222222-2222-4222-8222-222222222222";
const db = new PGlite();

async function payload(role: "anon" | "authenticated", sub?: string) {
  await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role, sub })]);
  await db.exec(`SET ROLE ${role}`);
  try {
    return (await db.query("SELECT location, city, city_source, city_metro, city_status FROM public.jobs_public")).rows;
  } finally {
    await db.exec("RESET ROLE");
  }
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
      $$ SELECT (current_setting('request.jwt.claims')::jsonb ->> 'sub')::uuid $$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
      $$ SELECT current_setting('request.jwt.claims')::jsonb ->> 'role' $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated;
    CREATE TABLE subscriptions (
      user_id uuid, status text, grace_period_end timestamptz, current_period_end timestamptz, created_at timestamptz
    );
    INSERT INTO subscriptions VALUES ('${pro}', 'active', NULL, now() + interval '1 day', now());
    CREATE TABLE jobs (
      id int, title text, location text, remote boolean, remote_scope text, remote_eligibility text,
      job_type text, category text, country text, country_code text, seniority text, verified boolean,
      source_type text, first_seen_at timestamptz, last_seen_at timestamptz, discovered_at timestamptz,
      posted_at timestamptz, created_at timestamptz, status text, is_active boolean, salary_text text,
      role_category text, top_keywords text[], is_remote boolean, salary_min numeric, salary_max numeric,
      currency text, salary_period text
    );
  `);
  await db.exec(migration("20261216b_jobs_city_columns.sql"));
  await db.exec(migration("20261216c_jobs_public_capture_live.sql"));
  await db.exec(`INSERT INTO jobs (id, is_active, location, city, city_source, city_metro, city_status)
    VALUES (1, true, 'Gurgaon, India', 'Gurugram', 'location', 'delhi-ncr', 'resolved')`);
  await db.exec(migration("20261228y_jobs_public_paid_city.sql"));
}, 60_000);

afterAll(async () => { await db.close(); });

describe("jobs_public applies the location gate to all city evidence", () => {
  const masked = { location: "", city: null, city_source: null, city_metro: null, city_status: null };

  it("masks a populated posting for signed-out readers", async () => {
    expect(await payload("anon")).toEqual([masked]);
  });

  it("masks the same posting for a signed-in Free reader", async () => {
    expect(await payload("authenticated", free)).toEqual([masked]);
  });

  it("returns the location and all four city fields for an active Pro reader", async () => {
    expect(await payload("authenticated", pro)).toEqual([{
      location: "Gurgaon, India", city: "Gurugram", city_source: "location", city_metro: "delhi-ncr", city_status: "resolved",
    }]);
  });
});
