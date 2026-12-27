-- 20261224c_job_function_tags.sql
--
-- One job, more than one job function. The single column public.jobs.job_function_category stays as the
-- job's PRIMARY function (rank 1); this table is where a second and third function will live once the rule
-- set that produces them is proven. Nothing reads it differently today: rank 1 is seeded from the column,
-- so every reader sees exactly what it saw before this migration.
--
-- Why a join table and not a text[] column on jobs (measured 24 Dec 2026):
--   * the feed filter is an ordered walk of a jobs index with a membership test per row; a GIN array match
--     returns a bitmap and loses that order, so every request would sort the whole matching set (88,868
--     rows for Software) before paging - the 16-second shape removed on 7 Dec;
--   * the backfill here is ~554,000 inserts into a new table (24 s measured). The array version is an
--     UPDATE of every jobs row rewriting the row and every index on it, 12-28 ms a row under ingest load,
--     roughly a gigabyte of WAL;
--   * every future ingest insert pays array maintenance on the hot table, and none of it is reversible by
--     dropping a table.
--
-- What it costs: one primary-key probe per returned row in the filter (noise against a 60-120 ms feed
-- page), and one extra insert per ingested job from the AFTER trigger below.
--
-- ROLLBACK (manual, in the SQL editor) - the table is the whole feature; nothing else needs undoing:
--   DROP TRIGGER IF EXISTS trg_job_function_tag_on_insert ON public.jobs;
--   DROP FUNCTION IF EXISTS public.job_function_tag_on_insert();
--   DROP TABLE IF EXISTS public.job_function_tags;
--   -- then restore the two single-column definitions of job_function_facet_counts and
--   -- jobs_matching_job_function_filter from migrations 20261220c / the production dump of 24 Dec 2026.
-- Dropping the table while the functions above still read it makes the filter return nothing and the
-- facet count return one row; restore the old function bodies in the same transaction as the drop.

-- ============================================================================
-- 1. The table
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.job_function_tags (
  job_id     uuid     NOT NULL,
  rank       smallint NOT NULL DEFAULT 1,
  category   text,
  section    text,
  pill       text,
  rule       text,
  source     text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_function_tags_pkey PRIMARY KEY (job_id, rank),
  CONSTRAINT job_function_tags_job_fk FOREIGN KEY (job_id) REFERENCES public.jobs(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS job_function_tags_cat_idx     ON public.job_function_tags (category, job_id);
CREATE INDEX IF NOT EXISTS job_function_tags_cat_sec_idx ON public.job_function_tags (category, section, job_id);
CREATE INDEX IF NOT EXISTS job_function_tags_pill_idx    ON public.job_function_tags (pill, job_id) WHERE pill IS NOT NULL;

ALTER TABLE public.job_function_tags ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.job_function_tags FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.job_function_tags TO service_role;

COMMENT ON TABLE public.job_function_tags IS
  'One row per job function a job carries. rank 1 is the function public.jobs.job_function_category holds; ranks 2+ are secondary functions, added only once the rule set that produces them is proven. A reader uses rank 1 today, so the table says exactly what the column says.';

-- ============================================================================
-- 2. Seed rank 1 from the single column. Idempotent: a re-run changes nothing.
-- ============================================================================

INSERT INTO public.job_function_tags (job_id, rank, category, section, pill, rule, source)
SELECT j.id, 1, j.job_function_category, j.job_function_section, p.pill, m.rule, j.job_function_source
FROM public.jobs j
LEFT JOIN public.job_function_pill_map p
  ON p.title_key = lower(btrim(j.title)) AND p.category = j.job_function_category
LEFT JOIN public.job_function_title_map m
  ON m.title_key = lower(btrim(j.title))
WHERE j.job_function_category IS NOT NULL
ON CONFLICT (job_id, rank) DO NOTHING;

-- ============================================================================
-- 3. The counts, read from tags
-- ============================================================================
-- Counts DISTINCT JOBS per facet, not tag rows. Once a job carries two categories it counts once in each,
-- so category counts overlap and their sum exceeds the corpus: the sheet shows a per-category count and
-- nobody adds them up. The uncategorized row keeps the shape the snapshot reader already expects.

CREATE OR REPLACE FUNCTION public.job_function_facet_counts(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[])
 RETURNS TABLE(category text, section text, pill text, jobs bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT t.category AS category,
         t.section  AS section,
         t.pill     AS pill,
         count(DISTINCT t.job_id)::bigint AS jobs
  FROM public.job_function_tags t
  JOIN public.jobs j ON j.id = t.job_id
  WHERE j.is_active
    AND (p_category IS NULL OR t.category = ANY (p_category))
    AND (p_section  IS NULL OR t.section  = ANY (p_section))
  GROUP BY 1, 2, 3
  UNION ALL
  SELECT NULL::text, NULL::text, NULL::text, count(*)::bigint
  FROM public.jobs j
  WHERE j.is_active AND j.job_function_category IS NULL
    AND p_category IS NULL AND p_section IS NULL;
$function$;

-- ============================================================================
-- 4. The feed filter, read from tags
-- ============================================================================
-- Same signature and same return as before, so no caller changes. Membership is an EXISTS per row against
-- the tag primary key, which keeps the caller's ORDER BY and LIMIT walking a jobs index - the shape that
-- made the single-column filter fast. The all-null guard still returns nothing rather than the corpus.

CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter(p_category text[] DEFAULT NULL::text[], p_section text[] DEFAULT NULL::text[], p_pill text[] DEFAULT NULL::text[])
 RETURNS SETOF jobs
 LANGUAGE sql
 STABLE
AS $function$
  select j.* from public.jobs j
   where j.is_active
     and p_pill is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id
                    and t.pill = any (p_pill)
                    and (p_category is null or t.category = any (p_category))
                    and (p_section  is null or t.section  = any (p_section)))
  union all
  select j.* from public.jobs j
   where j.is_active
     and p_pill is null
     and p_category is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id
                    and t.category = any (p_category)
                    and (p_section is null or t.section = any (p_section)))
  union all
  select j.* from public.jobs j
   where j.is_active
     and p_pill is null
     and p_category is null
     and p_section is not null
     and exists (select 1 from public.job_function_tags t
                  where t.job_id = j.id and t.section = any (p_section))
  union all
  select j.* from public.jobs j where false;
$function$;

-- ============================================================================
-- 5. A new job arrives with a tag that agrees with its column
-- ============================================================================
-- AFTER INSERT, not BEFORE: a tag row must not outlive a job insert that rolls back. The BEFORE trigger
-- (job_function_stamp_on_insert) still sets the column; this one reads the row's own values.

create or replace function public.job_function_tag_on_insert()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $function$
begin
  if new.job_function_category is null then
    return new;
  end if;
  insert into public.job_function_tags(job_id, rank, category, section, pill, source)
  values (new.id, 1, new.job_function_category, new.job_function_section,
          (select p.pill from public.job_function_pill_map p
            where p.title_key = lower(btrim(new.title)) and p.category = new.job_function_category),
          new.job_function_source)
  on conflict (job_id, rank) do update
    set category = excluded.category, section = excluded.section,
        pill = excluded.pill, source = excluded.source;
  return new;
end;
$function$;

drop trigger if exists trg_job_function_tag_on_insert on public.jobs;
create trigger trg_job_function_tag_on_insert
after insert on public.jobs
for each row execute function public.job_function_tag_on_insert();

-- ============================================================================
-- 6. Verify: the same 368 facets the column produced, to within ingest drift
-- ============================================================================

select count(*) as facet_rows, sum(jobs) as total_including_uncategorized
from public.job_function_facet_counts(null, null);
