-- 20261227v_production_functions_without_migrations.sql
--
-- Eleven functions that production has and that no migration creates, captured verbatim from production so a
-- database rebuilt from this repo has them. This file exists because of one quiet failure:
--
--   public.record_job_boards_seen(p_boards jsonb) is called unconditionally on the ingest board-seen write
--   path (scripts/ingest.ts:1758, inside writeBoardSeenRow). A rebuild gets the caller and not the function.
--   The RPC error is caught, so ingest does not crash: it writes no board-seen row, the 7-day expiry shield
--   never applies, and jobs expire on the clock while their boards are still live. That is the failure the
--   function's own comment says it exists to prevent, and it fails silently.
--
--   public.job_lifecycle_events_no_modify() is the same class one step worse: it has two live triggers and no
--   migration, so a rebuild would have the triggers and no guard behind them, and nothing would fail at
--   build time.
--
-- Every body below is pg_get_functiondef(oid) output taken from production at 2026-12-27T12:08:25.693813Z. Nothing is redefined,
-- corrected or tidied: the file records what production runs. If a body is wrong, that is a separate card and
-- a separate decision.
--
-- Why these eleven. A name-level comparison of the 97 functions in public against the 84 distinct CREATE
-- FUNCTION names in supabase/migrations plus schema.generated.sql left 18 production-only names. Seven of those
-- are method, not drift: 3 are created inside DO blocks the comparison missed (backfill_canonical_job_dedupe_hashes,
-- jobs_matching_industry_filter, repair_645_run_resumable_backfill) and 4 are defined in sql/ or supabase/scripts/
-- rather than in supabase/migrations/ (claim_extraction_row, candidate_extraction_rows, release_extraction_attempt,
-- jobs_search_vector_update). The remaining 11 are this file. job_function_tag_on_insert and
-- stamp_job_last_seen_on_close are not in the set - 20261224f with 20261227u, and 20261227c, create them.
--
-- EXECUTABLE, unlike the first cut of this file. pg_get_functiondef returns a statement without its terminating
-- semicolon; concatenating eleven of them made the parser run each body straight into the next REVOKE. Every
-- definition below now ends with one.
--
-- Verification, and how to repeat it: the text between the $function$ markers IS prosrc, including any leading
-- or trailing newline. md5(prosrc) for each function is stated above its definition, and every one was
-- re-computed from this file's own bytes before delivery. After applying, re-read md5(prosrc) from pg_proc
-- and compare.
--
-- DO NOT NORMALISE LINE ENDINGS IN THIS FILE. job_lifecycle_events_no_modify has a body with CRLF line endings
-- in production (98 bytes, md5 e728454d6d8fa1262bf71670db15f747). Converting it to LF changes the body and
-- breaks the md5. An editor that rewrites line endings will silently alter this migration.
--
-- ROLLBACK: none, deliberately. These functions are already in production; this file only teaches the
-- migrations what production has. Re-running it is a no-op on production (every statement is create-or-replace
-- with the same body, plus grants that restate what is already granted). Dropping them to "roll back" would
-- break the ingest board-seen path and the two lifecycle guards.
-- ==============================================================================

-- ----------------------------------------------------------------------------
-- public.record_job_boards_seen(jsonb)
-- live caller: scripts/ingest.ts:1758 (writeBoardSeenRow). Absence fails QUIETLY.
-- md5(prosrc) = 03f45aa6f3e4c2357896f84b6abc43b3  (884 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_job_boards_seen(p_boards jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_rows integer;
begin
  if p_boards is null or jsonb_typeof(p_boards) <> 'array' then
    raise exception 'record_job_boards_seen: p_boards must be a jsonb array';
  end if;

  insert into public.job_board_seen (source_id, seen_at, job_count)
  select b.source_id, b.seen_at, coalesce(b.job_count, 0)
    from jsonb_to_recordset(p_boards) as b(source_id text, seen_at timestamptz, job_count integer)
   where b.source_id is not null
     and b.seen_at is not null
  on conflict (source_id) do update
     set seen_at    = greatest(public.job_board_seen.seen_at, excluded.seen_at),
         job_count  = case when excluded.seen_at >= public.job_board_seen.seen_at
                           then excluded.job_count
                           else public.job_board_seen.job_count end,
         updated_at = now();

  get diagnostics v_rows = row_count;
  return v_rows;
end;
$function$;

revoke all on function public.record_job_boards_seen(jsonb) from public;
revoke all on function public.record_job_boards_seen(jsonb) from anon, authenticated;
grant execute on function public.record_job_boards_seen(jsonb) to service_role;


-- ----------------------------------------------------------------------------
-- public.job_lifecycle_events_no_modify()
-- live triggers: 2, with no guard function behind them after a rebuild.
-- md5(prosrc) = e728454d6d8fa1262bf71670db15f747  (98 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_lifecycle_events_no_modify()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION 'job_lifecycle_events is append-only: % is not allowed', TG_OP;
END;
$function$;

revoke all on function public.job_lifecycle_events_no_modify() from public;
revoke all on function public.job_lifecycle_events_no_modify() from anon, authenticated;
grant execute on function public.job_lifecycle_events_no_modify() to service_role;


-- ----------------------------------------------------------------------------
-- public.job_expiry_candidate_count(timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean)
-- live caller: scripts/cleanup.ts:1121 (guarded; falls back, so its degradation is loud).
-- md5(prosrc) = 12f295312bd7e1826b5a3450ae723476  (491 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_expiry_candidate_count(p_now timestamp with time zone, p_unseen_cutoff timestamp with time zone, p_posted_cutoff timestamp with time zone, p_usable_floor timestamp with time zone, p_skip_unseen boolean)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select count(*)::bigint
    from public.jobs j
   where j.is_active = true
     and (
           j.expires_at < p_now
        or (not coalesce(p_skip_unseen, false) and j.last_seen_at < p_unseen_cutoff)
        or (j.posted_at < p_posted_cutoff and j.posted_at >= p_usable_floor)
         )
     and not exists (
           select 1
             from public.job_board_seen b
            where b.source_id = j.source_id
              and b.seen_at >= p_now - interval '7 days'
         );
$function$;

revoke all on function public.job_expiry_candidate_count(timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean) from public;
revoke all on function public.job_expiry_candidate_count(timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean) from anon, authenticated;
grant execute on function public.job_expiry_candidate_count(timestamp with time zone, timestamp with time zone, timestamp with time zone, timestamp with time zone, boolean) to service_role;


-- ----------------------------------------------------------------------------
-- public.advanced_skill_key(text)
-- referenced by 2 production functions: advanced_skill_keys, jobs_without_excluded_skills.
-- md5(prosrc) = c1119ea2187091d440601c3448109de7  (323 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.advanced_skill_key(p_value text)
 RETURNS text
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.translate(pg_catalog.btrim(pg_catalog.regexp_replace(
    p_value, '[' || pg_catalog.chr(32) || pg_catalog.chr(9) || pg_catalog.chr(10) ||
    pg_catalog.chr(13) || pg_catalog.chr(12) || pg_catalog.chr(11) || ']+', ' ', 'g'), ' '),
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz');
$function$;

revoke all on function public.advanced_skill_key(text) from public;
revoke all on function public.advanced_skill_key(text) from anon, authenticated;
grant execute on function public.advanced_skill_key(text) to service_role;


-- ----------------------------------------------------------------------------
-- public.advanced_skill_keys(text[])
-- referenced by jobs_without_excluded_skills.
-- md5(prosrc) = 1de9a04e8d7dd6785d14bcc1a771748c  (174 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.advanced_skill_keys(p_values text[])
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN p_values IS NULL THEN NULL ELSE
    (SELECT pg_catalog.array_agg(DISTINCT public.advanced_skill_key(v)) FROM pg_catalog.unnest(p_values) AS x(v)) END;
$function$;

revoke all on function public.advanced_skill_keys(text[]) from public;
revoke all on function public.advanced_skill_keys(text[]) from anon, authenticated;
grant execute on function public.advanced_skill_keys(text[]) to service_role;


-- ----------------------------------------------------------------------------
-- public.jobs_without_excluded_skills(text[])
-- no live caller: the search route deliberately does not use it (route.ts:857); a test asserts it is NOT called.
-- md5(prosrc) = 856735c034caf83ccddf326ec0e54e25  (399 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.jobs_without_excluded_skills(p_excluded text[])
 RETURNS SETOF jobs
 LANGUAGE sql
 STABLE
AS $function$
  SELECT j.* FROM public.jobs j
  WHERE j.status='active' AND j.is_active=true AND (j.source_type IS NULL OR j.source_type<>'jobspy')
  AND NOT EXISTS (
    SELECT 1 FROM public.jobs x
    WHERE x.id = j.id
    AND public.advanced_skill_keys(x.skills) &&
      (SELECT pg_catalog.array_agg(DISTINCT public.advanced_skill_key(v))
         FROM pg_catalog.unnest(p_excluded) AS x2(v))
  );
$function$;

revoke all on function public.jobs_without_excluded_skills(text[]) from public;
revoke all on function public.jobs_without_excluded_skills(text[]) from anon, authenticated;
grant execute on function public.jobs_without_excluded_skills(text[]) to service_role;


-- ----------------------------------------------------------------------------
-- public.record_job_lifecycle_event(jsonb)
-- no live caller in code; referenced by a staging test and the proposal it came from.
-- md5(prosrc) = 1913b9e32c2a323fd11f77e7855886af  (449 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_job_lifecycle_event(p jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.job_lifecycle_events (version, job_id, kind, at, evidence_fetch_ids, actor, note)
  VALUES (
    p->>'version', (p->>'jobId')::uuid, p->>'kind', (p->>'at')::timestamptz,
    COALESCE((SELECT array_agg(x::uuid) FROM jsonb_array_elements_text(COALESCE(p->'evidenceFetchIds', '[]'::jsonb)) AS t(x)), '{}'::uuid[]),
    p->>'actor', p->>'note'
  ) RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

revoke all on function public.record_job_lifecycle_event(jsonb) from public;
revoke all on function public.record_job_lifecycle_event(jsonb) from anon, authenticated;
grant execute on function public.record_job_lifecycle_event(jsonb) to service_role;


-- ----------------------------------------------------------------------------
-- public.record_job_seen_batch(jsonb)
-- no live caller: the only occurrence in the scraper is a comment (offline_fetch_evidence.py:146).
-- md5(prosrc) = add59fb3f6e8228f4d8ac6734549f6a7  (1675 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_job_seen_batch(p jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_fetch   uuid := (p->>'fetchId')::uuid;
  v_at      timestamptz := (p->>'at')::timestamptz;
  v_source  text;
  v_complete boolean;
  v_ids     uuid[];
  v_requested int;
  v_unique  int;
  v_valid   int;
  v_inserted int;
BEGIN
  SELECT source, complete INTO v_source, v_complete FROM public.job_fetch_evidence WHERE id = v_fetch;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown evidence fetch id'; END IF;
  IF v_complete IS NOT TRUE THEN RAISE EXCEPTION 'evidence fetch is not complete; no seen events'; END IF;
  v_ids := ARRAY(SELECT x::uuid FROM jsonb_array_elements_text(COALESCE(p->'jobIds', '[]'::jsonb)) AS t(x));
  v_requested := COALESCE(cardinality(v_ids), 0);
  IF v_requested > 500 THEN RAISE EXCEPTION 'batch too large (max 500)'; END IF;
  SELECT count(DISTINCT x) INTO v_unique FROM unnest(v_ids) AS u(x);
  SELECT count(*) INTO v_valid FROM public.jobs j WHERE j.id IN (SELECT DISTINCT x FROM unnest(v_ids) AS u(x)) AND j.source = v_source;
  WITH ins AS (
    INSERT INTO public.job_lifecycle_events (version, job_id, kind, at, evidence_fetch_ids, fetch_id, note)
    SELECT 'lifecycle-events-v1', j.id, 'seen', v_at, ARRAY[v_fetch], v_fetch, NULL
    FROM public.jobs j
    WHERE j.id IN (SELECT DISTINCT x FROM unnest(v_ids) AS u(x)) AND j.source = v_source
    ON CONFLICT (job_id, fetch_id) WHERE kind = 'seen' DO NOTHING
    RETURNING 1
  )
  SELECT count(*) INTO v_inserted FROM ins;
  RETURN jsonb_build_object(
    'requested', v_requested,
    'input_duplicates', v_requested - v_unique,
    'inserted', v_inserted,
    'duplicate', v_valid - v_inserted,
    'rejected', v_unique - v_valid
  );
END;
$function$;

revoke all on function public.record_job_seen_batch(jsonb) from public;
revoke all on function public.record_job_seen_batch(jsonb) from anon, authenticated;
grant execute on function public.record_job_seen_batch(jsonb) to service_role;


-- ----------------------------------------------------------------------------
-- public.record_job_seen_set_summary(jsonb)
-- no live caller; appears only in docs/proposed/python_fetch_evidence_schema.md.
-- md5(prosrc) = 8ef4f589623b57d51b99e6b49f967efe  (1389 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_job_seen_set_summary(p jsonb)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_fetch uuid := (p->>'fetchId')::uuid;
  v_complete boolean; v_reason text; v_mapped int; v_persisted int; v_ok boolean;
  v_req int := (p->>'requested')::int;  v_un int := (p->>'unattributed')::int;
  v_cap int := (p->>'skippedCap')::int; v_ne int := (p->>'skippedNoEvidence')::int;
  v_ins int := (p->>'inserted')::int;   v_dup int := (p->>'duplicate')::int;
  v_rej int := (p->>'rejected')::int;   v_fail int := (p->>'failed')::int;
BEGIN
  SELECT complete, completeness_reason, mapped_jobs INTO v_complete, v_reason, v_mapped FROM public.job_fetch_evidence WHERE id = v_fetch;
  IF NOT FOUND THEN RAISE EXCEPTION 'unknown evidence fetch id'; END IF;
  SELECT count(*) INTO v_persisted FROM public.job_lifecycle_events WHERE kind = 'seen' AND fetch_id = v_fetch;
  v_ok := v_complete AND v_reason = 'all_pages_ok_total_matches' AND v_cap = 0 AND v_ne = 0 AND v_rej = 0 AND v_fail = 0 AND v_un = 0 AND v_persisted = v_mapped;
  INSERT INTO public.job_seen_set_summaries
    (fetch_id, requested, unattributed, skipped_cap, skipped_no_evidence, inserted, duplicate, rejected, failed, seen_events_persisted, seen_set_complete)
  VALUES (v_fetch, v_req, v_un, v_cap, v_ne, v_ins, v_dup, v_rej, v_fail, v_persisted, v_ok)
  ON CONFLICT (fetch_id) DO NOTHING;
  RETURN (SELECT seen_set_complete FROM public.job_seen_set_summaries WHERE fetch_id = v_fetch);
END;
$function$;

revoke all on function public.record_job_seen_set_summary(jsonb) from public;
revoke all on function public.record_job_seen_set_summary(jsonb) from anon, authenticated;
grant execute on function public.record_job_seen_set_summary(jsonb) to service_role;


-- ----------------------------------------------------------------------------
-- public.job_purge_candidate_count(timestamp with time zone, timestamp with time zone, boolean)
-- ORPHAN: no code caller, no trigger, no referencing function, no cron.job entry. Tidiness, not repair.
-- md5(prosrc) = 02764681db5a768d43fb8259c39a90a2  (309 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.job_purge_candidate_count(p_posted_cutoff timestamp with time zone, p_seen_cutoff timestamp with time zone, p_is_active boolean)
 RETURNS bigint
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select count(*)::bigint
    from public.jobs j
   where j.is_active = p_is_active
     and j.posted_at < p_posted_cutoff
     and not exists (
           select 1
             from public.job_board_seen b
            where b.source_id = j.source_id
              and b.seen_at >= p_seen_cutoff
         );
$function$;

revoke all on function public.job_purge_candidate_count(timestamp with time zone, timestamp with time zone, boolean) from public;
revoke all on function public.job_purge_candidate_count(timestamp with time zone, timestamp with time zone, boolean) from anon, authenticated;
grant execute on function public.job_purge_candidate_count(timestamp with time zone, timestamp with time zone, boolean) to service_role;


-- ----------------------------------------------------------------------------
-- public.payment_order_late_capture_ready()
-- ORPHAN: no code caller, no trigger, no referencing function, no cron.job entry. 16-byte body. Tidiness, not repair.
-- md5(prosrc) = ad10d2d261acf04c0fdea047663ee33d  (16 bytes)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.payment_order_late_capture_ready()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT true;
$function$;

revoke all on function public.payment_order_late_capture_ready() from public;
revoke all on function public.payment_order_late_capture_ready() from anon, authenticated;
grant execute on function public.payment_order_late_capture_ready() to service_role;


