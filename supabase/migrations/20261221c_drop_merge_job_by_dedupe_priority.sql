-- ============================================================================
-- Migration: 20261221c_drop_merge_job_by_dedupe_priority.sql
-- Purpose:   Remove public.merge_job_by_dedupe_priority(), the dormant trigger function that
--            deactivates the lower-priority row whenever two active jobs share a dedupe_hash.
--            This is the one object in the database that would turn dedupe_hash from a grouping
--            hint into a delete key, which the hash contract forbids (see
--            src/lib/jobs/highVolumeEnrichment.ts, "ADVISORY CONTRACT" above computeDedupeHash,
--            and docs/canonical-dedupe-hash.md section 4).
--
-- Why now:   Measured on production 2026-12-24: 40,584 dedupe_hash values are shared by more
--            than one distinct source_job_id, holding 102,494 active rows. A hash-keyed merge
--            keeping one row per hash would hide 61,910 active rows, 7.88% of the feed.
--
--            13.04% of active rows sit in a shared group; 7.88% would disappear. The two
--            numbers are different questions and only the second is a loss.
--
--            Four genuine Honeywell `oracle` requisitions - source_job_id ibqbjb-cx_1-163887,
--            ibqbjb-cx_1-164224, ibqbjb-cx_1-164225, ibqbjb-cx_1-164227 ("Intern (Bachelor's)
--            Strat Plan", Bengaluru) - share hash 259cc790cb29...b954be90be1d66233087a707c65d
--            and are all four active and distinct. The hash is computed from company + title +
--            location and ignores the source requisition id.
--
--            Correction to the earlier header: 20261202c was recorded as revoking this
--            function's EXECUTE grant on 2 Dec. It did not take effect. service_role held
--            EXECUTE until 2026-12-24, when the revoke was applied and verified against
--            proacl and has_function_privilege. Eight days of a capability we believed gone.
--
--            The trigger was dropped in 20261116d, but the function itself is still present on
--            production, and was still there on 21 Dec. Schema and migrations therefore disagree,
--            and docs/10m-schema-step1-rehearsal.md ("no merge_job_by_dedupe_priority function
--            or trigger") would fail against production for a reason that is not the runner's bug.
--
-- Status:    NOT APPLIED. Owner-run in the Supabase SQL editor; see Application below.
-- Effect:    Drops one function (RETURNS trigger, service_role-only). No trigger depends on it,
--            no other function calls it, no app or scraper code calls it, no data change.
--            The one-line statement is safe to re-run.
-- Rollback:  Re-run the CREATE OR REPLACE FUNCTION block at the end of this file (kept verbatim
--            from production on 2026-12-21). Nothing needs it: the function has had no trigger
--            since 20261116d.
-- ============================================================================

-- Precheck (read-only, run first). Expect three empty results:
--
--   SELECT tgname, tgrelid::regclass AS tbl, pg_get_triggerdef(oid) AS def
--   FROM pg_trigger
--   WHERE NOT tgisinternal AND pg_get_triggerdef(oid) ILIKE '%merge_job_by_dedupe_priority%';
--
--   SELECT n.nspname, p.proname
--   FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE p.prokind = 'f' AND p.proname <> 'merge_job_by_dedupe_priority'
--     AND pg_get_functiondef(p.oid) ILIKE '%merge_job_by_dedupe_priority%';
--
--   SELECT tgname FROM pg_trigger WHERE tgname = 'trg_jobs_merge_dedupe_priority';

-- Application order (owner-run):
--   1. Run this file as one SQL-editor statement.
--   2. node scripts/record-migration.cjs 20261221c_drop_merge_job_by_dedupe_priority
--   3. Verify (below).

-- Refuse to drop while anything still depends on the function. A dependent trigger would make
-- the drop fail anyway; this fails with a readable reason instead of a dependency error.
do $$
declare r record;
begin
  for r in
    select tgname, tgrelid::regclass::text as tbl
    from pg_trigger
    where not tgisinternal
      and pg_get_triggerdef(oid) ilike '%merge_job_by_dedupe_priority%'
  loop
    raise exception 'trigger % on % still depends on merge_job_by_dedupe_priority(); drop the trigger first',
      r.tgname, r.tbl;
  end loop;
end $$;

drop function if exists public.merge_job_by_dedupe_priority();

-- Verify (read-only). Expect zero rows for both:
--
--   SELECT p.oid::regprocedure FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
--   WHERE n.nspname = 'public' AND p.proname = 'merge_job_by_dedupe_priority';
--
--   SELECT tgname FROM pg_trigger
--   WHERE NOT tgisinternal AND pg_get_triggerdef(oid) ILIKE '%merge_job_by_dedupe_priority%';
--
-- Active job count must be unchanged by this migration:
--   SELECT count(*) FROM public.jobs WHERE is_active;

-- ============================================================================
-- Rollback (verbatim production definition, 2026-12-21). Only if something is found to call it.
-- ============================================================================
-- CREATE OR REPLACE FUNCTION public.merge_job_by_dedupe_priority()
--  RETURNS trigger
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public'
-- AS $function$
-- DECLARE
--   v_existing record;
--   v_new_priority smallint;
-- BEGIN
--   IF NEW.is_remote IS NULL THEN
--     NEW.is_remote := COALESCE(NEW.remote, false);
--   END IF;
--
--   v_new_priority := COALESCE(
--     NEW.source_priority,
--     CASE
--       WHEN NEW.source_type IN ('ats', 'direct', 'greenhouse', 'lever', 'ashby', 'smartrecruiters', 'workday', 'amazon', 'microsoft')
--         OR lower(COALESCE(NEW.source, '')) IN ('greenhouse', 'lever', 'ashby', 'smartrecruiters', 'recruitee', 'workable', 'breezy', 'teamtailor', 'personio', 'bamboohr', 'join')
--       THEN 1
--       ELSE 2
--     END
--   );
--   NEW.source_priority := v_new_priority;
--
--   IF NEW.dedupe_hash IS NULL AND NEW.company IS NOT NULL AND NEW.title IS NOT NULL THEN
--     NEW.dedupe_hash := public.compute_job_dedupe_hash(
--       NEW.company, NEW.title, COALESCE(NEW.country_code, NEW.country), NEW.location);
--   END IF;
--
--   IF (
--     (TG_OP = 'INSERT' AND COALESCE(NEW.is_active, true) = TRUE)
--     OR (TG_OP = 'UPDATE' AND NEW.is_active = TRUE AND (OLD.is_active IS DISTINCT FROM TRUE OR OLD.dedupe_hash IS DISTINCT FROM NEW.dedupe_hash))
--   ) AND NEW.dedupe_hash IS NOT NULL THEN
--     SELECT id, source_priority, top_keywords, skills INTO v_existing
--     FROM public.jobs
--     WHERE is_active = TRUE AND dedupe_hash = NEW.dedupe_hash
--       AND (TG_OP = 'INSERT' OR id <> NEW.id)
--       AND (NEW.source_type IS NULL OR NEW.source_job_id IS NULL
--            OR (source_type, source_job_id) IS DISTINCT FROM (NEW.source_type, NEW.source_job_id))
--     ORDER BY source_priority ASC NULLS LAST, last_seen_at DESC NULLS LAST
--     LIMIT 1;
--
--     IF v_existing.id IS NOT NULL THEN
--       IF v_new_priority < COALESCE(v_existing.source_priority, 2) THEN
--         UPDATE public.jobs SET is_active = FALSE, status = 'expired', last_seen_at = now()
--         WHERE id = v_existing.id;
--       ELSE
--         UPDATE public.jobs
--         SET last_seen_at = now(),
--             top_keywords = CASE
--               WHEN COALESCE(array_length(top_keywords, 1), 0) = 0 AND COALESCE(array_length(NEW.top_keywords, 1), 0) > 0
--               THEN NEW.top_keywords ELSE top_keywords END
--         WHERE id = v_existing.id;
--         NEW.is_active := FALSE;
--         NEW.status := 'expired';
--       END IF;
--     END IF;
--   END IF;
--
--   RETURN NEW;
-- END;
-- $function$;
