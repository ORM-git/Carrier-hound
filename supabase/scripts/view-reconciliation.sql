-- Production's views against the repository's. Read only (row 401).
--
-- The list below is the "views" block of docs/schema-drift-baseline.md, and a test keeps the two the same. `live` says
-- whether the file that makes the view was applied to production.
--
-- Pass: every `verdict` starts with "ok". `clients` lists what a signed-out (anon) or signed-in (authenticated) reader
-- may do with the view.
WITH repo(name, kind, live, file) AS (VALUES
  ('job_enrichment_queue',     'v', true,  '20261227j_job_enrichment_capture.sql'),
  ('job_pool_canary',          'v', false, '20261225f_jobs_pool_canary_view.sql'),
  ('job_pool_top_places',      'v', false, '20261225f_jobs_pool_canary_view.sql'),
  ('job_postings_public',      'v', false, '20261116b_ten_million_system_design_schema.sql'),
  ('job_promotion_gap',        'v', true,  '20261230c_undeclared_tables.sql'),
  ('jobs_duplicate_roles',     'v', true,  '20261107a_jobs_role_dedupe.sql'),
  ('jobs_feed_public',         'v', true,  '20261230c_undeclared_tables.sql'),
  ('jobs_public',              'v', true,  '20261228y_jobs_public_paid_city.sql'),
  ('worldwide_company_counts', 'm', true,  '20261101_lock_scraper_metadata.sql')
), db AS (
  SELECT c.oid, c.relname::text AS name, c.relkind::text AS kind, pg_get_userbyid(c.relowner) AS owner, c.reloptions AS options
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
)
SELECT COALESCE(db.name, repo.name) AS view,
       CASE
         WHEN repo.name IS NULL THEN 'NOT IN THE REPOSITORY'
         WHEN db.name IS NULL AND repo.live THEN 'MISSING IN PRODUCTION'
         WHEN db.name IS NULL THEN 'ok: not applied yet'
         WHEN db.kind <> repo.kind THEN 'DIFFERENT KIND'
         WHEN NOT repo.live THEN 'APPLIED: set it to live in the list'
         ELSE 'ok'
       END AS verdict,
       repo.file,
       db.owner,
       db.options,
       (SELECT string_agg(r || ' ' || p, ', ' ORDER BY r, p)
          FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p
         WHERE has_table_privilege(r, db.oid, p)) AS clients,
       pg_get_viewdef(db.oid, true) AS definition
FROM repo FULL JOIN db USING (name)
ORDER BY verdict, view;
