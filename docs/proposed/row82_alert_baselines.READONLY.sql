-- PROPOSED, READ-ONLY. Row 82 live baselines for scripts/config/row82-alerts.json. The owner runs this in the
-- Supabase SQL editor. SELECT only: no data or schema change. Same population as scripts/row82-alerts.ts:
-- active (is_active OR status = 'active') and visible (source_type IS NULL OR <> 'jobspy') rows of public.jobs.
-- Paste the outputs into the PR; thresholds are then set from them (the config values are PROPOSAL until then).

-- PRE-CHECK 1: the columns read below exist. Expect 9 rows. If fewer, stop and report which are missing.
SELECT column_name
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'jobs'
  AND column_name IN ('source', 'source_type', 'company', 'title', 'country_code', 'apply_url',
                      'last_seen_at', 'role_category', 'is_active')
ORDER BY 1;

-- PRE-CHECK 2: is the repost column applied? 0 rows = repost rate is unverifiable; skip query D.
SELECT column_name FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'jobs' AND column_name = 'repost_count';

SET statement_timeout = '60s'; -- session-only; no data change

-- A) Freshness lag (hours since last_seen_at), overall and per source: p50 / p90 / p99.
--    percentile_cont matches the runner's linear interpolation.
SELECT coalesce(source, 'unknown') AS source,
       count(*) AS active_jobs,
       round((percentile_cont(0.50) WITHIN GROUP (ORDER BY extract(epoch FROM now() - last_seen_at) / 3600))::numeric, 1) AS p50_h,
       round((percentile_cont(0.90) WITHIN GROUP (ORDER BY extract(epoch FROM now() - last_seen_at) / 3600))::numeric, 1) AS p90_h,
       round((percentile_cont(0.99) WITHIN GROUP (ORDER BY extract(epoch FROM now() - last_seen_at) / 3600))::numeric, 1) AS p99_h,
       count(*) FILTER (WHERE last_seen_at IS NULL OR last_seen_at > now()) AS unknown_lag
FROM public.jobs
WHERE (is_active = true OR status = 'active') AND (source_type IS NULL OR source_type <> 'jobspy')
GROUP BY ROLLUP (coalesce(source, 'unknown'))
ORDER BY active_jobs DESC;

-- B) Duplicate rate, APPROXIMATE: same lower(company) + lower(title) + country_code + apply URL without query string.
--    The runner uses roleDedupeKey (NFKC similarity hash + normalizeApplyUrl), which can only merge MORE rows than
--    this, so treat this as a lower bound when choosing maxDuplicateRate.
WITH k AS (
  SELECT lower(trim(company)) || '|' || lower(trim(title)) || '|' || coalesce(upper(country_code), 'any') || '|' ||
         lower(split_part(split_part(apply_url, '?', 1), '#', 1)) AS key
  FROM public.jobs
  WHERE (is_active = true OR status = 'active') AND (source_type IS NULL OR source_type <> 'jobspy')
    AND company IS NOT NULL AND title IS NOT NULL AND apply_url IS NOT NULL
)
SELECT count(*) AS hashable_rows,
       count(*) - count(DISTINCT key) AS duplicate_copies,
       round((count(*) - count(DISTINCT key))::numeric / nullif(count(*), 0), 4) AS duplicate_rate
FROM k;

-- C) Country x occupation coverage (role_category). The tracked cells in the config are US/IN/GB/DE/CA x
--    SDE/AI_ML/CLOUD/DATA; this lists every cell so the owner can pick the tracked set and the minimum.
SELECT coalesce(upper(country_code), 'unknown') AS country, coalesce(role_category, 'unknown') AS occupation, count(*) AS jobs
FROM public.jobs
WHERE (is_active = true OR status = 'active') AND (source_type IS NULL OR source_type <> 'jobspy')
GROUP BY 1, 2
ORDER BY 1, 2;

-- D) Repost rate. Run ONLY if PRE-CHECK 2 returned a row (otherwise this errors: the column does not exist).
-- SELECT count(*) FILTER (WHERE repost_count > 0) AS reposted, count(*) AS rows,
--        round(count(*) FILTER (WHERE repost_count > 0)::numeric / nullif(count(*), 0), 4) AS repost_rate
-- FROM public.jobs
-- WHERE (is_active = true OR status = 'active') AND (source_type IS NULL OR source_type <> 'jobspy');
