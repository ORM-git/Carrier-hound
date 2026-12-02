// Audit pass 1: 20261202b on a real Postgres (PGlite). Clients lose the two tables; owner and service_role keep them.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";

const SQL = readFileSync("supabase/migrations/20261202b_backfill_progress_rls.sql", "utf8");
const VERIFY = SQL.split("\n").map((l) => l.replace(/\r$/, "")).join("\n")
  .match(/--   SELECT c\.relname[\s\S]*?;/)![0].replace(/^--/gm, "");
const TABLES = ["canonical_dedupe_hash_backfill_progress", "repair_645_backfill_progress"];

it("locks both tables for anon/authenticated, keeps service_role and owner, and is idempotent", async () => {
  const db = await PGlite.create();
  await db.exec("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  await db.exec(SQL); // neither table exists yet: skipped, no error
  for (const t of TABLES) {
    await db.exec(`CREATE TABLE public.${t} (phase text PRIMARY KEY);
      GRANT ALL ON public.${t} TO anon, authenticated, service_role; INSERT INTO public.${t} VALUES ('p');`);
  }
  const as = async (role: string, sql: string) => {
    await db.exec(`SET ROLE ${role}`);
    try { return (await db.query(sql)).rows; } finally { await db.exec("RESET ROLE"); }
  };
  // Control: before the migration the anon role can write.
  await as("anon", `INSERT INTO public.${TABLES[1]} VALUES ('anon-wrote')`);
  await db.exec(`DELETE FROM public.${TABLES[1]} WHERE phase = 'anon-wrote'`);

  await db.exec(SQL);
  await db.exec(SQL);

  const rows = (await db.query<any>(VERIFY)).rows.sort((a, b) => a.relname.localeCompare(b.relname));
  expect(rows).toEqual(TABLES.map((relname) => ({
    relname, rls: true, anon_read: false, anon_write: false, auth_read: false, auth_write: false, policies: 0,
  })));
  for (const t of TABLES) {
    for (const role of ["anon", "authenticated"]) {
      await expect(as(role, `SELECT * FROM public.${t}`)).rejects.toThrow(/permission denied/);
      await expect(as(role, `INSERT INTO public.${t} VALUES ('x')`)).rejects.toThrow(/permission denied/);
    }
    expect(await as("service_role", `SELECT * FROM public.${t}`)).toEqual([{ phase: "p" }]);
    await db.exec(`UPDATE public.${t} SET phase = 'q'`);
    expect((await db.query(`SELECT * FROM public.${t}`)).rows).toEqual([{ phase: "q" }]);
  }
  await db.close();
}, 60000);
