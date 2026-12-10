-- ============================================================================
-- Migration: 20261211a_jobs_salary_min_usd_yearly.sql
-- STATUS: NOT APPLIED. The owner applies this himself, in the order of the steps below.
-- Record after applying: node scripts/record-migration.cjs 20261211a_jobs_salary_min_usd_yearly
--
-- What this does:
--   Adds public.jobs.salary_min_usd_yearly, a STORED generated column: salary_min converted to USD per year
--   with the same static rates and period factors as src/lib/salary/fx.ts (STATIC_FX_RATES) and
--   src/lib/salary/normalize.ts (ANNUALIZATION_FACTORS). It lets the min-salary filter (SALARY_MIN_COLUMN_ENABLED,
--   default OFF) send one range predicate instead of a 30-branch or().
--
-- Meaning is the same as the or() in src/lib/salary/minFilter.ts:
--   currency NULL = USD; period NULL = yearly; currency matched exactly and case-sensitively (as the or() does);
--   a currency with no static rate, or a period other than yearly/monthly/hourly, gives NULL, so the row
--   matches nothing, exactly as it does today.
--   Rates: USD 1, EUR 0.92, GBP 0.79, INR 84, CAD 1.38, AUD 1.52. Factors: yearly 1, monthly 12, hourly 2080.
--   Changing a rate or factor later means a new migration (the filter is deterministic, never the live FX cache).
--
-- The exactness rests on salary_min being on the cent lattice (no value with a fraction below one cent):
--   measured as zero off-lattice rows in the active set (see the PR body for the coverage number). Check again right
--   before applying:  select count(*) from public.jobs where salary_min <> round(salary_min, 2);   -- expect 0
--
-- COST, read before applying: ADD COLUMN ... GENERATED ... STORED rewrites the whole jobs table under an
--   ACCESS EXCLUSIVE lock; reads and writes on jobs wait until it finishes. Pause ingestion and run it in a quiet
--   window. Check size first:  select pg_size_pretty(pg_total_relation_size('public.jobs'));
--   The column is NULL-safe and nothing reads it until the flag is on.
-- PRE:    select column_name from information_schema.columns
--           where table_schema='public' and table_name='jobs' and column_name='salary_min_usd_yearly';   -- expect no row
-- VERIFY: select count(*) filter (where salary_min_usd_yearly is not null), count(*) from public.jobs where salary_min is not null;
--         select salary_min, currency, salary_period, salary_min_usd_yearly from public.jobs
--           where salary_min is not null limit 10;     -- spot-check: INR 5000000/yearly -> about 59523.8095
-- Then apply 20261211b (the index) as its own statement, outside any transaction.
-- ============================================================================

ALTER TABLE public.jobs
  ADD COLUMN IF NOT EXISTS salary_min_usd_yearly numeric
  GENERATED ALWAYS AS (
    CASE
      WHEN salary_min IS NULL THEN NULL
      ELSE
        salary_min
        * (CASE COALESCE(salary_period, 'yearly')
             WHEN 'yearly'  THEN 1
             WHEN 'monthly' THEN 12
             WHEN 'hourly'  THEN 2080
           END)
        / (CASE COALESCE(currency, 'USD')
             WHEN 'USD' THEN 1.0
             WHEN 'EUR' THEN 0.92
             WHEN 'GBP' THEN 0.79
             WHEN 'INR' THEN 84.0
             WHEN 'CAD' THEN 1.38
             WHEN 'AUD' THEN 1.52
           END)
    END
  ) STORED;

-- ============================================================================
-- ROLLBACK (run manually; turn SALARY_MIN_COLUMN_ENABLED off first, and drop 20261211b's index first):
--   ALTER TABLE public.jobs DROP COLUMN IF EXISTS salary_min_usd_yearly;
-- ============================================================================
