-- ============================================================================
-- Migration: 20270101o_statement_timeouts_as_live.sql
-- STATUS: NOT APPLIED - apply manually in the Supabase SQL editor, then record:
--   node scripts/record-migration.cjs 20270101o_statement_timeouts_as_live
--
-- Writes down the time limits production already has (row 457). On production it is meant to change nothing.
--
-- WHY. These limits were set by hand, and no file in this folder carries them. A database rebuilt from here would come up
-- with other ones: signed-in readers at 15 s instead of 30, the service role with none of its own instead of 150 s, the
-- radar count with none instead of 120 s, and the post-ingest ANALYZE at 15 s instead of 120.
--
-- WHERE THE VALUES COME FROM. Read in production and reported on 1 Jan 2027. Twelve functions there carry a limit of their
-- own. This file records the five that no applied file states as they are. The other seven are believed to be the ones that
-- docs/statement-timeouts.md lists from the migrations that create them. The second query below names all twelve.
--
-- IT NEVER LOWERS A LIMIT. Where production has a longer one than this file, or none at all by choice ('0'), it stops with
-- an error and changes nothing. Where the values agree it does nothing. Where the live value is missing or shorter, as after
-- a rebuild, it sets the recorded one. A function that does not exist is skipped.
--
-- READ THESE FIRST. Every value should match the list in the block below, which then has nothing to do.
--   SELECT COALESCE(r.rolname, '(all)') AS role, s.setconfig FROM pg_db_role_setting s LEFT JOIN pg_roles r ON r.oid = s.setrole ORDER BY 1;
--   SELECT p.oid::regprocedure AS function, p.proconfig FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
--     AND array_to_string(p.proconfig, ',') LIKE '%statement_timeout%' ORDER BY 1;
--
-- ONE STATEMENT. It can be sent as a single request with no transaction around it.
--
-- ROLLBACK. None is needed where nothing changed. Elsewhere: ALTER ROLE <role> RESET statement_timeout, or
-- ALTER FUNCTION <function> RESET statement_timeout, for each line the block said it set.
-- ============================================================================

DO $limits$
DECLARE
  r record;
  v_live text;
  v_changed_role boolean := false;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('role',     'authenticator',                                                         '15s'),
      ('role',     'anon',                                                                  '15s'),
      ('role',     'authenticated',                                                         '30s'),
      ('role',     'service_role',                                                          '150s'),
      ('function', 'public.radar_location_groups()',                                        '120s'),
      ('function', 'public.job_function_facet_counts(text[], text[])',                      '150s'),
      ('function', 'public.analyze_after_ingest()',                                         '120s'),
      ('function', 'public.jobs_matching_job_function_pill_count(text[])',                  '900ms'),
      ('function', 'public.jobs_matching_job_function_count(text[], text[], text[])',       '900ms')
    ) AS recorded(kind, name, wanted)
  LOOP
    IF r.kind = 'function' AND to_regprocedure(r.name) IS NULL THEN
      RAISE NOTICE '% does not exist here: skipped', r.name;
      CONTINUE;
    END IF;

    IF r.kind = 'role' THEN
      SELECT split_part(c, '=', 2) INTO v_live
      FROM pg_db_role_setting s, unnest(s.setconfig) c
      WHERE s.setrole = (SELECT oid FROM pg_roles WHERE rolname = r.name) AND c LIKE 'statement_timeout=%'
        AND s.setdatabase IN (0, (SELECT oid FROM pg_database WHERE datname = current_database()))
      ORDER BY s.setdatabase DESC LIMIT 1;
    ELSE
      SELECT split_part(c, '=', 2) INTO v_live
      FROM pg_proc p, unnest(p.proconfig) c
      WHERE p.oid = to_regprocedure(r.name) AND c LIKE 'statement_timeout=%';
    END IF;

    -- A bare number is milliseconds in Postgres, and an interval reads it as seconds.
    IF v_live ~ '^[0-9]+$' THEN
      v_live := v_live || 'ms';
    END IF;
    CONTINUE WHEN v_live::interval = r.wanted::interval;
    IF v_live::interval = interval '0' OR v_live::interval > r.wanted::interval THEN
      RAISE EXCEPTION '% % has statement_timeout % here and % in this file. This file must not lower a limit: correct the file, then run it again.', r.kind, r.name, v_live, r.wanted;
    END IF;

    IF r.kind = 'role' THEN
      EXECUTE format('ALTER ROLE %I SET statement_timeout = %L', r.name, r.wanted);
      v_changed_role := true;
    ELSE
      EXECUTE format('ALTER FUNCTION %s SET statement_timeout = %L', r.name, r.wanted);
    END IF;
    RAISE NOTICE '% %: statement_timeout was %, now %', r.kind, r.name, COALESCE(v_live, 'not set'), r.wanted;
  END LOOP;

  IF v_changed_role THEN
    PERFORM pg_notify('pgrst', 'reload config');  -- PostgREST reads role settings when its configuration loads
  END IF;
END
$limits$;
