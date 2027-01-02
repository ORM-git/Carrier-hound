// Row 258: a cleanup run by hand on 20 Dec deleted 25 subscriptions in one burst, with no backup. The database refuses
// that now, and keeps a copy of a row that is deleted on purpose. This runs the migration itself on PostgreSQL (PGlite).
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

const MIGRATION = path.resolve(process.cwd(), "supabase/migrations/20270102d_keep_orphan_subscriptions.sql");
let db: PGlite;
const count = async () => (await db.query<{ n: number }>(`select count(*)::int as n from public.subscriptions`)).rows[0].n;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`create role anon; create role authenticated; create role service_role;
    -- what Supabase gives every new table
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    create table public.subscriptions (id uuid primary key default gen_random_uuid(), user_id uuid, provider text, amount int, metadata jsonb);`);
  await db.exec(fs.readFileSync(MIGRATION, "utf8"));
}, 60000);

beforeEach(async () => {
  await db.exec(`begin; set local careermonke.allow_orphan_subscription_delete = 'on'; delete from public.subscriptions; commit;
    truncate public.deleted_subscriptions;
    insert into public.subscriptions (user_id, provider, amount, metadata)
      values (null, 'razorpay', 29900, '{"mode": "live"}'), (gen_random_uuid(), 'manual', 0, null);`);
});

describe("a subscription with no user", () => {
  it("is not deleted by a cleanup, and takes the whole statement down with it", async () => {
    await expect(db.query(`delete from public.subscriptions where user_id is null`)).rejects.toThrow(/record of a deleted account/);
    await expect(db.query(`delete from public.subscriptions`)).rejects.toThrow(/record of a deleted account/);
    expect(await count()).toBe(2);
  });

  it("leaves a row that has its user deletable", async () => {
    await db.query(`delete from public.subscriptions where user_id is not null`);
    expect(await count()).toBe(1);
  });

  it("is deleted on purpose, and the permission ends with its transaction", async () => {
    await db.exec(`begin; set local careermonke.allow_orphan_subscription_delete = 'on'; rollback;`);
    await expect(db.query(`delete from public.subscriptions where user_id is null`)).rejects.toThrow();
    await db.exec(`begin; set local careermonke.allow_orphan_subscription_delete = 'on';
      delete from public.subscriptions where user_id is null; commit;`);
    expect(await count()).toBe(1);
  });

  it("leaves its whole row behind when it is deleted on purpose, and can be put back as it was", async () => {
    const orphan = async () => (await db.query(`select * from public.subscriptions where user_id is null`)).rows;
    const before = await orphan();
    await db.exec(`do $$ begin
      perform set_config('careermonke.allow_orphan_subscription_delete', 'on', true);
      delete from public.subscriptions;
    end $$;`);
    expect(await count()).toBe(0);
    expect((await db.query(`select row_id from public.deleted_subscriptions`)).rows).toEqual([{ row_id: (before[0] as any).id }]);
    await db.query(`insert into public.subscriptions select (jsonb_populate_record(null::public.subscriptions, row_data)).* from public.deleted_subscriptions`);
    expect(await orphan()).toEqual(before);
  });

  it("the saved copies are closed to readers, and the service role can't change them", async () => {
    const may = async (role: string, what: string) =>
      (await db.query<{ ok: boolean }>(`select has_table_privilege('${role}', 'public.deleted_subscriptions', '${what}') as ok`)).rows[0].ok;
    expect([await may("anon", "select"), await may("authenticated", "select"), await may("service_role", "select"), await may("service_role", "delete")]).toEqual([false, false, true, false]);
  });
});
