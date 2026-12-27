-- Live jobs that have no job-function section, and what the title map can do for them. Read-only.
-- A live job is is_active AND status = 'active', the definition that the feed and its counts use.
-- Run it before and after scripts/backfill-job-function-section.ts. It reads every live row, so allow it some minutes.
--
-- without_section  = title_can_fill + category_differs + title_has_no_section + title_not_in_map
-- coverage_target  = the coverage when title_can_fill is 0. That is the pass mark for the backfill.
WITH live AS (
  SELECT j.source,
         j.job_function_category AS category,
         j.job_function_section IS NULL AS missing,
         m.title_key IS NOT NULL AS mapped,
         m.category IS NOT NULL AND m.section IS NOT NULL AS placed,
         j.job_function_category IS NULL OR j.job_function_category = m.category AS agrees
  FROM public.jobs j
  LEFT JOIN public.job_function_title_map m ON m.title_key = lower(btrim(j.title))
  WHERE j.is_active AND j.status = 'active'
)
SELECT CASE WHEN GROUPING(category) = 0 THEN 'category' WHEN GROUPING(source) = 0 THEN 'source' ELSE 'all live jobs' END AS split,
       CASE WHEN GROUPING(category) = 0 THEN COALESCE(category, '(no category)') WHEN GROUPING(source) = 0 THEN COALESCE(source, '(no source)') END AS name,
       count(*) AS live_jobs,
       count(*) FILTER (WHERE missing) AS without_section,
       count(*) FILTER (WHERE missing AND placed AND agrees) AS title_can_fill,
       count(*) FILTER (WHERE missing AND placed AND NOT agrees) AS category_differs,
       count(*) FILTER (WHERE missing AND mapped AND NOT placed) AS title_has_no_section,
       count(*) FILTER (WHERE missing AND NOT mapped) AS title_not_in_map,
       round(100.0 * count(*) FILTER (WHERE NOT missing) / count(*), 1) AS coverage_now,
       round(100.0 * count(*) FILTER (WHERE NOT missing OR (placed AND agrees)) / count(*), 1) AS coverage_target
FROM live
GROUP BY GROUPING SETS ((), (category), (source))
ORDER BY 1, 4 DESC;
