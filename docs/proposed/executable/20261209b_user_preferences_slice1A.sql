-- PART A of the 20261126b split (QA2 r394): user_preferences columns + checks ONLY. Cheap and metadata-only:
-- 4 ADD COLUMN IF NOT EXISTS and two CHECKs, all inside one transaction with a 3s lock_timeout.
-- The jobs type-widening (integer->numeric, experience_years_source, jobs checks) is part B: a separate file for a
-- 1-2 AM quiet window with ingest paused, held until QA2 says. Preferred-skills ranking and the years preferences
-- need only this part A.
-- PROPOSED, NOT APPLIED. Owner-run after QA2 GO. No backfill, no defaults, no RLS/grant changes.
-- PRE-CHECK: SELECT attname FROM pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname IN ('required_years_min','required_years_max','preferred_skills','excluded_skills');  -- expect 0 rows (a subset means a partial earlier apply; this file is still safe)
BEGIN;
SET LOCAL lock_timeout = '3s';

-- Preflight 1: existing columns must have the expected types. experience_level must already exist (reused, not added).
DO $types$
DECLARE item record; actual text;
BEGIN
  IF pg_catalog.to_regclass('public.user_preferences') IS NULL THEN
    RAISE EXCEPTION 'advanced preferences A: user_preferences must already exist' USING ERRCODE = '42P01';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('user_preferences', 'experience_level', 'text', false),
    ('user_preferences', 'required_years_min', 'numeric', true),
    ('user_preferences', 'required_years_max', 'numeric', true),
    ('user_preferences', 'preferred_skills', 'ARRAY', true),
    ('user_preferences', 'excluded_skills', 'ARRAY', true)
  ) AS cols(tbl, col, typ, optional)
  LOOP
    SELECT pg_catalog.format_type(a.atttypid, a.atttypmod) INTO actual FROM pg_catalog.pg_attribute a
      WHERE a.attrelid = pg_catalog.to_regclass('public.' || item.tbl)
        AND a.attname = item.col AND a.attnum > 0 AND NOT a.attisdropped;
    IF actual IS NULL THEN
      IF NOT item.optional THEN
        RAISE EXCEPTION 'advanced preferences A: missing %.%', item.tbl, item.col USING ERRCODE = '42703';
      END IF;
    ELSIF (item.typ = 'ARRAY' AND actual <> 'text[]') OR (item.typ <> 'ARRAY' AND actual <> item.typ) THEN
      RAISE EXCEPTION 'advanced preferences A: unexpected type %.%: %, expected %', item.tbl, item.col, actual, item.typ USING ERRCODE = '42804';
    END IF;
  END LOOP;
END $types$;

-- Preflight 2: reject invalid existing data BEFORE adding constraints (partial-migration safe).
DO $preflight$
DECLARE item record; bad boolean; col_exists boolean; have_min boolean; have_max boolean;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('user_preferences','required_years_min'), ('user_preferences','required_years_max')
  ) AS cols(tbl,col)
  LOOP
    SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid=pg_catalog.to_regclass('public.'||item.tbl) AND attname=item.col AND NOT attisdropped) INTO col_exists;
    IF col_exists THEN
      EXECUTE pg_catalog.format('SELECT EXISTS(SELECT 1 FROM public.%I WHERE %I < 0 OR %I::text IN (''NaN'',''Infinity'',''-Infinity''))',item.tbl,item.col,item.col) INTO bad;
      IF bad THEN RAISE EXCEPTION 'advanced preferences A: invalid existing %.%',item.tbl,item.col USING ERRCODE='23514'; END IF;
    END IF;
  END LOOP;
  SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname='required_years_min' AND NOT attisdropped),
         EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname='required_years_max' AND NOT attisdropped)
    INTO have_min, have_max;
  IF have_min AND have_max THEN
    EXECUTE 'SELECT EXISTS(SELECT 1 FROM public.user_preferences WHERE required_years_min > required_years_max)' INTO bad;
    IF bad THEN RAISE EXCEPTION 'advanced preferences A: inverted existing preference years' USING ERRCODE='23514'; END IF;
  END IF;
  FOR item IN SELECT * FROM (VALUES ('preferred_skills'),('excluded_skills')) AS cols(col) LOOP
    IF EXISTS(SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname=item.col AND NOT attisdropped) THEN
      EXECUTE pg_catalog.format('SELECT EXISTS(SELECT 1 FROM public.user_preferences WHERE cardinality(%I)>50)',item.col) INTO bad;
      IF bad THEN RAISE EXCEPTION 'advanced preferences A: oversized existing %',item.col USING ERRCODE='23514'; END IF;
    END IF;
  END LOOP;
END $preflight$;

ALTER TABLE public.user_preferences
  ADD COLUMN IF NOT EXISTS required_years_min numeric,
  ADD COLUMN IF NOT EXISTS required_years_max numeric,
  ADD COLUMN IF NOT EXISTS preferred_skills text[],
  ADD COLUMN IF NOT EXISTS excluded_skills text[];

-- Compare PostgreSQL's canonical check rendering, not substring/name-only checks.
-- ADD CHECK validates every existing row before it can commit. NaN compares above finite
-- numbers in Postgres, so explicit text checks are required as well as lower bounds.
DO $checks$
DECLARE target record; expected text; existing text; kind text;
BEGIN
  CREATE TEMP TABLE advanced_preferences_a_check_probe (
    required_years_min numeric, required_years_max numeric,
    preferred_skills text[], excluded_skills text[]
  ) ON COMMIT DROP;
  FOR target IN SELECT * FROM (VALUES
    ('user_preferences', 'user_preferences_required_years_check',
     '(required_years_min IS NULL OR (required_years_min >= 0 AND required_years_min::text NOT IN (''NaN'', ''Infinity'', ''-Infinity''))) AND (required_years_max IS NULL OR (required_years_max >= 0 AND required_years_max::text NOT IN (''NaN'', ''Infinity'', ''-Infinity''))) AND (required_years_min IS NULL OR required_years_max IS NULL OR required_years_min <= required_years_max)'),
    ('user_preferences', 'user_preferences_skill_list_sizes_check',
     'coalesce(cardinality(preferred_skills), 0) <= 50 AND coalesce(cardinality(excluded_skills), 0) <= 50')
  ) AS checks(tbl, cname, expr)
  LOOP
    EXECUTE pg_catalog.format('ALTER TABLE pg_temp.advanced_preferences_a_check_probe ADD CONSTRAINT probe CHECK (%s)', target.expr);
    SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO expected
      FROM pg_catalog.pg_constraint c WHERE c.conrelid = 'pg_temp.advanced_preferences_a_check_probe'::regclass AND c.conname = 'probe';
    SELECT pg_catalog.pg_get_constraintdef(c.oid), c.contype::text INTO existing, kind
      FROM pg_catalog.pg_constraint c WHERE c.conrelid = pg_catalog.to_regclass('public.' || target.tbl) AND c.conname = target.cname;
    IF existing IS NULL THEN
      EXECUTE pg_catalog.format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s)', target.tbl, target.cname, target.expr);
    ELSIF kind <> 'c' OR pg_catalog.regexp_replace(existing, ' NOT VALID$', '') <> expected THEN
      RAISE EXCEPTION 'advanced preferences A: conflicting check %.%', target.tbl, target.cname USING ERRCODE = '42710';
    ELSE
      -- An identical pre-existing NOT VALID check is not proof existing rows are valid.
      EXECUTE pg_catalog.format('ALTER TABLE public.%I VALIDATE CONSTRAINT %I', target.tbl, target.cname);
    END IF;
    ALTER TABLE pg_temp.advanced_preferences_a_check_probe DROP CONSTRAINT probe;
  END LOOP;
END $checks$;
COMMIT;

-- POST-CHECK / verify (expect pref_cols=4, pref_checks=2):
-- SELECT (SELECT count(*) FROM pg_attribute WHERE attrelid='public.user_preferences'::regclass AND attname IN ('required_years_min','required_years_max','preferred_skills','excluded_skills') AND NOT attisdropped) AS pref_cols, (SELECT count(*) FROM pg_constraint WHERE conrelid='public.user_preferences'::regclass AND conname IN ('user_preferences_required_years_check','user_preferences_skill_list_sizes_check')) AS pref_checks;
-- ROLLBACK (owner review; only after application readers stop): DROP the two checks, then the four columns if no other migration owns them.
