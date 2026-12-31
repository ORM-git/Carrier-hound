-- 20261231c_candidate_profiles_server_writes_only.sql
-- Status: NOT APPLIED - staged for the keeper. Two rights are taken from the browser's roles; no row, column, policy or
-- index changes. Record after applying: node scripts/record-migration.cjs 20261231c_candidate_profiles_server_writes_only.sql
--
-- Why (31 Dec 2026): POST /api/resume/profile now refuses an account with no plan, but any signed-in account could still
-- write its own candidate_profiles row straight through the database API, which knows the user and not the plan.
-- After this, only the service role writes the table. Reading and deleting one's own row stay as they are.
--
-- Order: deploy the code first, then apply this. The new page saves through the route, so it does not need these rights.
-- A page that was opened before the deploy tries the table, is refused, and then uses the route by itself.
--
-- Rollback:
--   GRANT INSERT, UPDATE ON public.candidate_profiles TO authenticated;

REVOKE INSERT, UPDATE ON public.candidate_profiles FROM PUBLIC, anon, authenticated;

-- Read-only check after applying (all four must be false):
--   SELECT r, has_table_privilege(r, 'public.candidate_profiles', 'INSERT') AS can_insert,
--          has_table_privilege(r, 'public.candidate_profiles', 'UPDATE') AS can_update
--     FROM unnest(ARRAY['anon', 'authenticated']) AS r;
