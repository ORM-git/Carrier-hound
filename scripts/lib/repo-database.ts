/**
 * A PostgreSQL database in memory (PGlite), built from supabase/schema.sql and every migration in the tree, in order.
 * For tests and scripts that need the repo's real SQL and not a stand-in for it.
 */
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gin } from "@electric-sql/pglite/contrib/btree_gin";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";

/** What Supabase itself provides before any migration runs, its default grants included. */
const PLATFORM = `
  create role anon; create role authenticated; create role service_role; create role authenticator;
  create schema auth; create schema storage; create schema extensions;
  create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, raw_app_meta_data jsonb, created_at timestamptz default now());
  create function auth.uid() returns uuid language sql stable as 'select null::uuid';
  create function auth.role() returns text language sql stable as 'select null::text';
  create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid, bucket_id text, name text, owner uuid, owner_id text, created_at timestamptz, updated_at timestamptz, metadata jsonb);
  create function storage.foldername(t text) returns text[] language sql as $$ select string_to_array(t, '/') $$;
  grant usage on schema public to anon, authenticated, service_role;
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
  alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;`;

/**
 * `mustApply` names the tables the caller relies on. pg_cron and CREATE INDEX CONCURRENTLY can't run in PGlite, so a file
 * that uses them is skipped, and a skipped file that mentions one of those tables is an error.
 */
export async function buildRepoDatabase(mustApply: RegExp, root = process.cwd()): Promise<PGlite> {
  const db = new PGlite({ extensions: { btree_gin, pg_trgm } });
  await db.exec(PLATFORM);
  const dir = path.join(root, "supabase");
  const files = fs.readdirSync(path.join(dir, "migrations")).filter((f) => f.endsWith(".sql")).sort();
  for (const file of ["schema.sql", ...files.map((f) => `migrations/${f}`)]) {
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    try {
      await db.exec(sql);
    } catch (e: any) {
      await db.exec("rollback");
      if (mustApply.test(sql.replace(/^\s*--.*$/gm, ""))) throw new Error(`${file}: ${e.message}`);
    }
  }
  return db;
}
