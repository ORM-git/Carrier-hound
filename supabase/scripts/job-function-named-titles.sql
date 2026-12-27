-- What decided the titles in row 377. Read only. It answers what the code cannot: the title map's rows are not in the repo.
--
-- map_rule    = the classifier rule that placed the title in the map. NULL with in_map = false: the title was never classified.
-- live_source = which writer put the value on the job (18 Dec backfill, "+ingest" stamp, "+subject" = this card's repair).
SELECT lower(btrim(j.title)) AS title,
       m.title_key IS NOT NULL AS in_map,
       m.category AS map_category, m.section AS map_section, m.rule AS map_rule,
       j.job_function_category AS live_category, j.job_function_section AS live_section, j.job_function_source AS live_source,
       count(*) AS live_jobs
FROM public.jobs j
LEFT JOIN public.job_function_title_map m ON m.title_key = lower(btrim(j.title))
WHERE j.is_active AND j.status = 'active'
  AND (j.title ~* '\mfire (protection|alarm|sprinkler|suppression|safety)\M'
       OR j.title ~* '\m(hil|prototypes?|prototyping)\M.*\m(engineer|designer)\M'
       OR j.title ~* '^\s*medical director\s*$')
GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
ORDER BY live_jobs DESC, title;
