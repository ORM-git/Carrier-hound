SELECT n.nspname, c.relname, c.relkind, c.relrowsecurity AS rls,
 (SELECT count(*) FROM pg_policy p WHERE p.polrelid=c.oid) AS policies,
 c.reloptions::text AS opts
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname='public' AND c.relkind IN ('r','v','m') ORDER BY 3,2;
