# 01 Inventory: every object in the live database

**Captured:** 2026-12-12T04:23:51Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

Sizes are `pg_total_relation_size`. Row counts are exact `count(*)` results, not estimates, except where marked.



## Tables and views by area

The grouping is ours, for reading. The database has no such grouping.


### Core job data

| relation | size | rows | cols | RLS | policies | what the database says it is |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs` | 4.0 GB | 700,234 | 75 | on | 1 |  |
| `job_descriptions` | 1.6 GB | 457,219 | 5 | on | 0 | Full job description text. |
| `job_locations` | 148.9 MB | 706,127 | 8 | on | 0 |  |
| `job_fetch_evidence` | 123.2 MB | 332,092 | 14 | on | 0 |  |
| `companies` | 9.4 MB | 30,470 | 26 | on | 1 | Company directory and ATS board config. |
| `company_boards` | 272 KB | 500 | 12 | on | 0 | Company directory and ATS board config. |
| `applications` | 80 KB | 11 | 17 | on | 4 |  |
| `company_logo_rejected_hashes` | 48 KB | 2 | 9 | on | 0 |  |
| `company_logo_reviews` | 48 KB | 2 | 10 | on | 0 |  |
| `company_profile_leadership` | 32 KB | 0 | 7 | on | 0 |  |
| `company_profile_news` | 32 KB | 0 | 7 | on | 0 |  |
| `job_lifecycle_events` | 32 KB | 0 | 10 | on | 0 |  |
| `job_source_snapshots` | 32 KB | 0 | 7 | on | 0 |  |
| `jobs_archive` | 24 KB | 0 | 41 | on | 0 |  |
| `saved_jobs` | 24 KB | 0 | 5 | on | 1 |  |
| `company_logo_runs` | 16 KB | 0 | 14 | on | 0 |  |
| `company_profile_facts` | 16 KB | 0 | 13 | on | 0 |  |
| `company_profile_refresh_state` | 16 KB | 0 | 6 | on | 0 |  |
| `job_seen_set_summaries` | 16 KB | 0 | 13 | on | 0 |  |

### Ingest and sources

| relation | size | rows | cols | RLS | policies | what the database says it is |
| --- | --- | --- | --- | --- | --- | --- |
| `ingest_runs` | 5.9 MB | 1,276 | 10 | on | 1 | Job-ingestion run state. |
| `cron_run_logs` | 104 KB | 46 | 11 | on | 1 | Scheduled job outcomes. 90-day retention. |
| `raw_source_snapshots` | 40 KB | 0 | 13 | on | 0 | Row 25: immutable raw source payloads for parser/dedupe replay. Service role only. Proposed retention 30 days  |
| `jobs_backfill_watermark` | 32 KB | 1 | 3 | OFF | 0 |  |
| `schema_migrations` | 32 KB | 17 | 4 | on | 0 | Tracks applied database migrations with checksums and audit timestamps. |
| `source_controls` | 16 KB | 0 | 5 | on | 0 |  |
| `source_fetch_state` | 16 KB | 0 | 5 | on | 0 |  |

### Users, billing and AI

| relation | size | rows | cols | RLS | policies | what the database says it is |
| --- | --- | --- | --- | --- | --- | --- |
| `tailored_resumes` | 280 KB | 12 | 11 | on | 4 |  |
| `daily_digests` | 240 KB | 79 | 8 | on | 3 |  |
| `candidate_profiles` | 168 KB | 12 | 17 | on | 4 |  |
| `subscriptions` | 144 KB | 18 | 16 | on | 2 |  |
| `plan_usage_events` | 128 KB | 1 | 8 | on | 1 | Per-user and global AI usage accounting. User-linked but not identifying beyond the id. |
| `payment_orders` | 112 KB | 29 | 18 | on | 1 |  |
| `user_preferences` | 88 KB | 51 | 31 | on | 4 |  |
| `gmail_send_log` | 80 KB | 3 | 4 | on | 0 |  |
| `blocked_users` | 72 KB | 0 | 5 | on | 2 |  |
| `deleted_account_tombstones` | 64 KB | 11 | 7 | on | 0 | PII-free account-deletion audit anchor (user id, SHA-256 email hash, purge deadline). 30-day undo window, then |
| `early_access_emails` | 64 KB | 9 | 14 | on | 0 |  |
| `onboarding_resume_profiles` | 64 KB | 13 | 7 | on | 1 | created-by:20261119_onboarding_resume_profiles |
| `profiles` | 64 KB | 46 | 5 | on | 4 |  |
| `ai_concurrency_leases` | 48 KB | 0 | 3 | on | 0 | Per-user and global AI usage accounting. User-linked but not identifying beyond the id. |
| `ai_usage_quotas` | 48 KB | 8 | 8 | on | 1 | Per-user and global AI usage accounting. User-linked but not identifying beyond the id. |
| `early_access_approved` | 48 KB | 2 | 6 | on | 1 |  |
| `onboarding_resume_uploads` | 48 KB | 13 | 6 | on | 1 | created-by:20261118_onboarding_resume_uploads |
| `pricing_offers` | 48 KB | 14 | 6 | on | 0 |  |
| `promo_codes` | 48 KB | 6 | 9 | on | 0 |  |
| `email_suppressions` | 40 KB | 0 | 5 | on | 0 |  |
| `addon_packs` | 32 KB | 3 | 5 | on | 1 | Product catalog (names, prices, quotas). |
| `inbound_replies` | 32 KB | 0 | 9 | on | 0 |  |
| `outbox` | 32 KB | 0 | 13 | on | 0 |  |
| `plans` | 32 KB | 3 | 10 | on | 1 | Product catalog (names, prices, quotas). |
| `push_subscriptions` | 32 KB | 0 | 9 | on | 4 |  |
| `resumes` | 32 KB | 0 | 10 | on | 1 |  |
| `user_addon_credits` | 32 KB | 0 | 8 | on | 1 |  |
| `webhook_events` | 32 KB | 3 | 4 | on | 0 | Provider webhook receipts (event ids, no payload PII). 90-day retention. |
| `ai_global_budget_daily` | 24 KB | 9 | 4 | on | 0 | Per-user and global AI usage accounting. User-linked but not identifying beyond the id. |
| `dunning_logs` | 24 KB | 0 | 12 | on | 1 |  |
| `search_alert_dispatches` | 16 KB | 0 | 3 | on | 0 |  |
| `search_alert_windows` | 8 KB | 0 | 3 | on | 0 |  |

### Telemetry and operations

| relation | size | rows | cols | RLS | policies | what the database says it is |
| --- | --- | --- | --- | --- | --- | --- |
| `web_vitals` | 10.4 MB | 42,118 | 7 | on | 0 | Anonymous performance telemetry (no identifiers by design). |
| `user_events` | 5.8 MB | 4,336 | 8 | on | 0 |  |
| `page_views` | 5.4 MB | 15,421 | 8 | on | 1 |  |
| `rate_limits` | 1.2 MB | 4,883 | 4 | on | 0 | Rate-limit buckets keyed by route/ip hash. |
| `funnel_events` | 336 KB | 513 | 8 | on | 0 | Signup->onboard->apply funnel events, inserted by /api/track (eventType=funnel). Service-role only. NOTE: add  |
| `row_change_history` | 304 KB | 453 | 9 | on | 0 |  |
| `admin_audit_log` | 120 KB | 130 | 8 | on | 0 | Append-only administrative audit log. Updates and deletes are prohibited by trigger tr_prevent_admin_audit_log |
| `failed_events` | 64 KB | 10 | 10 | on | 0 | Webhook/event replay queue. Replayed/dead rows purged after 90 days. |
| `matview_refresh_log` | 48 KB | 47 | 4 | on | 0 | Materialized-view refresh telemetry (when, duration). Service-role only |
| `radar_aggregate_cache` | 48 KB | 1 | 5 | on | 0 | Single-row cache of the /api/radar aggregate. Service role only. Payload capped at 256 KB. The API rebuilds a  |
| `skill_suggestions` | 48 KB | 81 | 4 | on | 1 |  |
| `error_events` | 24 KB | 0 | 7 | on | 0 |  |
| `admin_flag_overrides` | 16 KB | 0 | 5 | on | 0 |  |
| `admin_runtime_controls` | 16 KB | 0 | 4 | on | 0 |  |

### Other

| relation | size | rows | cols | RLS | policies | what the database says it is |
| --- | --- | --- | --- | --- | --- | --- |
| `radar_snapshot` | 48 KB | 1 | 6 | on | 0 | Single-row Radar aggregate snapshot (id = 1). Written at the end of an ingest run by scripts/refresh-radar-cac |
| `jobs_country_name_map` | 16 KB | 54 | 2 | OFF | 0 |  |
| `worldwide_company_counts` (matview) | - | - | 4 | OFF | 0 | matview |
| `jobs_duplicate_roles` (view) | - | - | 4 | OFF | 0 | view |
| `jobs_feed_public` (view) | - | - | 16 | OFF | 0 | view |
| `jobs_public` (view) | - | - | 32 | OFF | 0 | view |


## Views and the materialized view, verbatim

These are the live definitions from `pg_get_viewdef`. If a migration in the repo shows something else, the repo is wrong.


### `public.jobs_feed_public`

```sql
SELECT id,
    title,
    location,
    category,
    remote,
    remote_scope,
    remote_eligibility,
    country_code,
    job_type,
    verified,
    posted_at,
    created_at,
    first_seen_at,
    status,
    is_active,
    source_type
   FROM jobs
  WHERE (is_active = true);
```


### `public.jobs_duplicate_roles`

```sql
SELECT jobs_role_key(company, title, location) AS role_key,
    count(*) AS active_rows,
    array_agg(id ORDER BY first_seen_at, id) AS job_ids,
    array_agg(DISTINCT source) AS sources
   FROM jobs
  WHERE (is_active IS TRUE)
  GROUP BY (jobs_role_key(company, title, location))
 HAVING (count(*) > 1);
```


### `public.jobs_public`

```sql
SELECT jobs.id,
    jobs.title,
        CASE
            WHEN viewer.is_paid THEN jobs.location
            ELSE ''::text
        END AS location,
    jobs.remote,
    jobs.remote_scope,
    jobs.remote_eligibility,
    jobs.job_type,
    jobs.category,
    jobs.country,
    jobs.country_code,
    jobs.seniority,
    jobs.verified,
    jobs.source_type,
    jobs.first_seen_at,
    jobs.last_seen_at,
    jobs.discovered_at,
    jobs.posted_at,
    jobs.created_at,
    jobs.status,
    jobs.is_active,
    'Verified Employer'::text AS company,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_text
            ELSE NULL::text
        END AS salary_text,
    NULL::text AS description,
    NULL::text AS apply_url,
    '{}'::text[] AS skills,
    jobs.role_category,
    COALESCE(jobs.top_keywords, '{}'::text[]) AS top_keywords,
    COALESCE(jobs.is_remote, jobs.remote, false) AS is_remote,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_min
            ELSE NULL::numeric
        END AS salary_min,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_max
            ELSE NULL::numeric
        END AS salary_max,
        CASE
            WHEN viewer.is_paid THEN jobs.currency
            ELSE NULL::text
        END AS currency,
        CASE
            WHEN viewer.is_paid THEN jobs.salary_period
            ELSE NULL::text
        END AS salary_period
   FROM (jobs
     CROSS JOIN LATERAL ( SELECT ((COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text) OR COALESCE(( SELECT (((s.status = 'in_grace_period'::text) AND (s.grace_period_end > now())) OR ((s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND ((s.current_period_end IS NULL) OR (s.current_period_end > now()))))
                   FROM subscriptions s
                  WHERE (s.user_id = ( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false)) AS is_paid) viewer)
  WHERE (jobs.is_active = true);
```


### `public.worldwide_company_counts`

```sql
SELECT c.name,
    c.slug,
    COALESCE(c.country, (c.country_code)::text, 'Worldwide'::text) AS country,
    (count(j.id))::integer AS active_job_count
   FROM (companies c
     JOIN jobs j ON (((j.company_id = c.id) OR (lower(TRIM(BOTH FROM j.company)) = lower(TRIM(BOTH FROM c.name))))))
  WHERE (((j.is_active = true) OR (j.status = 'active'::text)) AND ((j.remote_scope = 'worldwide'::text) OR (j.remote_eligibility = 'worldwide'::text) OR (j.location ~~* '%worldwide%'::text) OR (j.location ~~* '%anywhere%'::text) OR (j.location ~~* '%global%'::text) OR (j.location ~~* '%work from anywhere%'::text)) AND (c.slug = ANY (ARRAY['openai'::text, 'harvey'::text, 'plaid'::text, 'cohere'::text, 'notion'::text, 'supabase'::text, 'cloudflare'::text, 'databricks'::text, 'vanta'::text, 'baseten'::text, 'perplexity'::text, 'samsara'::text, 'cursor'::text, 'synthesia'::text, 'temporal'::text, 'sentry'::text, 'elevenlabs'::text, 'stripe'::text, 'twilio'::text, 'drata'::text, 'gitlab'::text, 'clickhouse'::text, 'snowflake'::text, 'webflow'::text, 'bitwarden'::text, 'zapier'::text, 'roblox'::text, 'discord'::text, 'midjourney'::text, 'anyscale'::text, 'llamaindex'::text, 'replit'::text, 'deepgram'::text, 'hopper'::text, 'amplitude'::text, 'coinbase'::text, 'chainguard'::text, 'zscaler'::text, 'toast'::text, 'sierra'::text, 'langchain'::text, 'posthog'::text, 'planetscale'::text, 'airbnb'::text, 'elastic'::text, 'linear'::text, 'watershed'::text, 'runway'::text, 'confluent'::text, '1password'::text, 'klaviyo'::text, 'lyft'::text, 'duolingo'::text, 'docker'::text, 'coalition-technologies'::text, 'datadog'::text, 'modal'::text, 'pinecone'::text, 'intercom'::text, 'clickup'::text, 'character-ai'::text, 'infisical'::text, 'deliveroo'::text, 'unio-digital'::text, 'credit-wellness-llc'::text, 'instacart'::text, 'secureframe'::text, 'snyk'::text, 'warp'::text, 'flexport'::text, 'neon'::text, 'anthropic'::text, 'launchdarkly'::text, 'faire'::text, 'sanctuary-computer-inc'::text, 'iapwe'::text, 'ramp'::text])))
  GROUP BY c.slug, c.name, c.country, c.country_code
 HAVING (count(j.id) > 0)
  ORDER BY ((count(j.id))::integer) DESC;
```


## Leftovers, backups and one-off repair tables

These are tables nothing reads: no code reference, no view, no function, no cron job. Several are snapshots taken before a repair. They are listed here as removal candidates with their size and row count. Nothing in this document drops them, and no DDL was run to produce it.

| table | size | rows | RLS |
| --- | --- | --- | --- |
| `jobs_seniority_backup_20261013` | 1.1 MB | 17,426 | on |
| `_backfill_backup_20261020` | 448 KB | 5,781 | on |
| `salary_backfill_20261210_undo` | 128 KB | 1,374 | OFF |
| `jobs_country_backfill_20261202` | 112 KB | 691 | on |
| `jobs_country_backfill2_20261202` | 72 KB | 319 | on |
| `country_name_map_20261202` | 32 KB | 88 | on |
| `jobs_country_backfill_snapshot` | 32 KB | 117 | OFF |
| `jobs_country_fix_iso3_20261202` | 32 KB | 15 | on |
| `r21b_eur_period_repair_backup` | 32 KB | 37 | on |
| `country_iso3_map_20261202` | 24 KB | 75 | on |
| `jobs_seniority_backup_20261014b` | 16 KB | 18 | on |
| `r21_eur_monthly_repair_backup` | 16 KB | 0 | on |
| `subscriptions_pro_grant_backup` | 16 KB | 0 | on |

13 tables, 2.0 MB total. Nothing in the codebase or in the database reads any of them.


These look like leftovers by name but are referenced, so they are **not** removal candidates:

- `canonical_dedupe_hash_backfill_progress` (32 KB, 1 rows): code: tests only (2 refs)
- `recovery_642_restore48_20261116` (304 KB, 48 rows): code: tests only (4 refs)
- `repair_645_backfill_progress` (64 KB, 2 rows): code: tests only (6 refs)
