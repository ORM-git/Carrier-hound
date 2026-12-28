-- =============================================================================
-- Migration: 20261228h_jobs_search_vector_plain_column.sql
--
-- Makes a database built from the repo reproduce production's search_vector: a PLAIN tsvector
-- column maintained by the BEFORE trigger jobs_search_vector_update, not a GENERATED ALWAYS one.
--
-- Why this file exists (read from production's catalog on 2026-12-28):
--   1. Production's column is plain: pg_attribute.attgenerated is '' (empty), pg_attrdef holds
--      no default and no generation expression, and the only thing that writes it is
--      trg_jobs_search_vector_update (BEFORE INSERT OR UPDATE OF title, company, description,
--      location). That trigger carries LOCATION at weight D - a field the generated expression
--      in 20261001_filter_upgrades.sql does not have.
--   2. public.schema_migrations holds 53 rows and none of them is 20261001_filter_upgrades.sql,
--      so production has no record that the file was ever applied.
--   3. The mechanism is a silent no-op. 20261001 does
--        ADD COLUMN IF NOT EXISTS search_vector tsvector GENERATED ALWAYS AS (...) STORED
--      and ADD COLUMN IF NOT EXISTS skips the WHOLE clause, including the generated expression,
--      when the column already exists. The column had been created by hand first (its trigger
--      function is one of the eleven hand-built functions recorded in
--      20261227v_production_functions_without_migrations.sql), so the file reported success
--      while creating nothing.
--
-- The trap this closes: on a repo-built database the column IS generated, and 20261228d applies
-- cleanly on top of it - CREATE OR REPLACE FUNCTION does not validate the body, and CREATE
-- TRIGGER is allowed on a table with generated columns. The failure lands on the first INSERT or
-- UPDATE of public.jobs, when the trigger assigns NEW.search_vector:
--     ERROR 428C9: column "search_vector" can only be updated to DEFAULT
-- So the migration log shows every file applied and the ingest fails on every row from the first
-- one. Proven on a scratch temp table with a generated tsvector on 2026-12-28.
--
-- 20261001_filter_upgrades.sql is SUPERSEDED on this one point and its body is not edited: an
-- applied file is checksummed, so the correction lives forward in this file.
--
-- Idempotent: a no-op on production (already plain, function and trigger present) and complete on
-- a fresh build (converts the generated column, then installs the function and the trigger).
-- Rollback at the end of this file.
-- =============================================================================

-- 1. The column, plain.
do $$
begin
  if not exists (
    select 1 from pg_attribute
     where attrelid = 'public.jobs'::regclass
       and attname = 'search_vector'
       and not attisdropped
  ) then
    alter table public.jobs add column search_vector tsvector;
  else
    -- DROP EXPRESSION converts a generated column to a plain one and keeps the stored values.
    -- On production, where the column is already plain, IF EXISTS makes this a no-op.
    alter table public.jobs alter column search_vector drop expression if exists;
  end if;
end $$;

-- 2. The function production runs: pg_get_functiondef read 2026-12-28, md5
--    067731794544134426480e92a4cc0772, 466 bytes. Four arms - A title, B company,
--    C description, D location.
create or replace function public.jobs_search_vector_update()
returns trigger
language plpgsql
as $function$
begin
  new.search_vector :=
       setweight(to_tsvector('english', coalesce(new.title, '')), 'A')
    || setweight(to_tsvector('english', coalesce(new.company, '')), 'B')
    || setweight(to_tsvector('english', coalesce(new.description, '')), 'C')
    || setweight(to_tsvector('english', coalesce(new.location, '')), 'D');
  return new;
end;
$function$;

-- 3. The trigger, installed only if it is not already there.
do $$
begin
  if not exists (
    select 1 from pg_trigger
     where tgrelid = 'public.jobs'::regclass
       and tgname = 'trg_jobs_search_vector_update'
       and not tgisinternal
  ) then
    create trigger trg_jobs_search_vector_update
      before insert or update of title, company, description, location
      on public.jobs
      for each row execute function public.jobs_search_vector_update();
  end if;
end $$;

-- 4. The GIN index 20261001 also creates, kept here so a fresh build ends in the same shape.
create index if not exists jobs_search_vector_idx on public.jobs using gin (search_vector);

-- Not done by this file: rows written before the trigger existed still carry the three-field
-- vector. public.jobs_backfill_search_vector_location(rows, pause_ms, batches) from 20261228d
-- fills the location arm and is deliberately not run here.

-- ROLLBACK
--   drop trigger if exists trg_jobs_search_vector_update on public.jobs;
--   drop function if exists public.jobs_search_vector_update();
--   The column is left in place on purpose: it predates this file on production, and dropping it
--   would discard the only copy of every row's vector.
