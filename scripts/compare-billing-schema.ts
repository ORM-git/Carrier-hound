/**
 * Does production's billing match the repo (row 284)? This prints one read-only SELECT to run on production. It never
 * connects to production itself.
 *
 * It builds a database from schema.sql and every migration, takes each column, constraint, index, trigger, policy, access
 * right, plan row and function of the ten billing tables, and writes their fingerprints into the query. On production
 * the query answers with only what differs:
 *   production_has  in production and not in the repo, with its definition
 *   repo_has        in the repo and not in production
 * Both null means that the two match. An item in both lists has changed.
 *
 * A function counts as the same when only its comments, blank lines or line endings differ.
 *
 * Usage: npx tsx scripts/compare-billing-schema.ts > compare.sql
 */
import path from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { buildRepoDatabase } from "./lib/repo-database";

const NAMES = [
  "addon_packs", "dunning_logs", "payment_orders", "plan_usage_events", "plans",
  "pricing_offers", "promo_codes", "subscriptions", "user_addon_credits", "webhook_events",
];
const TABLES = `(${NAMES.map((t) => `'${t}'`).join(", ")})`;
/** In SQL, \m and \M are the word boundaries. */
const MENTIONS = `\\m(${NAMES.join("|")})\\M`;
export const BILLING = new RegExp(`\\b(${NAMES.join("|")})\\b`);

const access = (roles: string[], rights: string[], check: string) =>
  roles.map((r) => `' ${r}=' || ${rights.map((w) => `${check}('${r}', oid, '${w}')`).join(" || '/' || ")}`).join(" || ");

const FACTS = `
  select 'column' as kind, c.table_name || '.' || c.column_name as name,
         c.udt_name || ' null=' || c.is_nullable || ' default=' || coalesce(c.column_default, '-') as def
    from information_schema.columns c where c.table_schema = 'public' and c.table_name in ${TABLES}
  union all
  select 'constraint', r.relname || '.' || k.conname, pg_get_constraintdef(k.oid) || case when k.convalidated then '' else ' (not valid)' end
    from pg_constraint k join pg_class r on r.oid = k.conrelid
   where r.relnamespace = 'public'::regnamespace and r.relname in ${TABLES} and k.contype <> 'n'
  union all
  select 'index', tablename || '.' || indexname, indexdef from pg_indexes where schemaname = 'public' and tablename in ${TABLES}
  union all
  select 'trigger', r.relname || '.' || t.tgname, pg_get_triggerdef(t.oid) || ' enabled=' || t.tgenabled::text
    from pg_trigger t join pg_class r on r.oid = t.tgrelid
   where not t.tgisinternal and r.relnamespace = 'public'::regnamespace and r.relname in ${TABLES}
  union all
  select 'policy', tablename || '.' || policyname, concat_ws(' | ', permissive, roles::text, cmd, qual, with_check)
    from pg_policies where schemaname = 'public' and tablename in ${TABLES}
  union all
  select 'table', relname, 'rls=' || relrowsecurity || ${access(["anon", "authenticated"], ["select", "insert"], "has_table_privilege")}
    from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and relname in ${TABLES}
  union all
  select 'plan', code, to_jsonb(p)::text from public.plans p
  union all
  select 'function', p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')',
         'code=' || md5(regexp_replace(regexp_replace(replace(p.prosrc, E'\\r', ''), '^\\s*--.*$', '', 'gn'), '\\n\\s*(?=\\n|$)', '', 'g'))
         || ' returns=' || pg_get_function_result(p.oid) || ' definer=' || p.prosecdef || ' config=' || coalesce(p.proconfig::text, '-')
         || ${access(["anon", "authenticated"], ["execute"], "has_function_privilege")}
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' and p.prosrc ~* '${MENTIONS}'`;
const HASH = `left(md5(kind || '|' || name || '|' || def), 8)`;

/** The query for production, with the fingerprints of `repo` written into it. */
export async function comparisonQuery(repo: PGlite): Promise<string> {
  const { rows } = await repo.query<{ h: string; item: string }>(
    `select ${HASH} as h, kind || ' ' || name as item from (${FACTS}) f order by kind, name`,
  );
  const known = rows.map((r) => `    ('${r.h}', '${r.item.replace(/'/g, "''")}')`).join(",\n");
  return `-- Billing, production against the repo. READ ONLY: one SELECT on the catalog and the plans table.
-- Both lists null means that they match. Made by scripts/compare-billing-schema.ts; don't edit it.
with repo(h, item) as (
  values
${known}
), facts as (${FACTS}
), prod as (
  select kind || ' ' || name as item, def, ${HASH} as h from facts
)
select jsonb_build_object(
  'production_has', (select jsonb_agg(jsonb_build_object('item', item, 'def', def) order by item) from prod where h not in (select h from repo)),
  'repo_has', (select jsonb_agg(item order by item) from repo where h not in (select h from prod))
) as out;
`;
}

async function main() {
  const db = await buildRepoDatabase(BILLING);
  process.stdout.write(await comparisonQuery(db));
  await db.close();
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  main().catch((e) => {
    console.error(String(e?.message ?? e));
    process.exitCode = 1;
  });
}
