# 02 Objects and their users

**Captured:** 2026-12-12T04:23:51Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.



## Read this before the tables below

**A code graph cannot tell you that a route reads a table.** The graph in `graphify-out/` knows that
`src/app/api/jobs/recommended/route.ts` imports a Supabase client and calls a helper; it does not know that the
string `'jobs'` inside that helper is a table. Supabase queries are string literals, so an AST graph sees the
call and not the object. Anyone who presents a code graph as a database-to-code map is guessing.

So every usage claim on this page comes from one of two passes, and each row says which:

- **`code:`** a deterministic scan of `src/`, `netlify/`, `workers/`, `scripts/`, `tests/` for the object's name as
  a whole identifier, at the commit named above. The scan records `.from('x')`, `.rpc('x')` and raw SQL. This is
  the pass that proves a route reads a table. It also catches comments and tests, so a name that appears only in a
  test is reported as such and not as production use.
- **`database only:`** the object is referenced by a live view definition, function body, RLS policy or pg_cron
  command, and by no application code. That is a real use, but not a read path.

**`NOTHING USES IT`** means both passes came back empty. That is the claim the owner actually wants, and it is the
one that was wrong three times today when it was made from a file instead of the database.

Counts are raw references, so for a word like `jobs` they include UI copy that names it. The count is evidence
that something uses the object, not a measure of query volume.

Provenance letters in the index table: **A** absent from every migration file, **B** Postgres-generated name for a
constraint a migration declares, **C** appears only in a migration that has no row in `schema_migrations`, **D**
appears in a migration that `schema_migrations` records as applied. Full explanation in `04-drift.md`.



## Headline

- **15 relations and 3 functions are used by nothing at all**: no production reference, no
  test reference, no view, function body, policy or cron job. 2.1 MB of table
  space, all of it backups and one-off repair snapshots except `jobs_feed_public`.
- **93 of 229 indexes have not been scanned once** since the statistics reset on
  2026-12-08 10:02:34.156692+00, 14.6 MB of index space.
- **50 relations are read by code and also used inside the
  database**, which is where a schema change is most likely to break something quietly.

## 2.1 Relations (90 tables, 4 views)

| relation | kind | size | rows | code | in-database use | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs` | table | 4.0 GB | 700,234 | 6133 refs / 2774 mentions | function archive_expired_jobs, function claim_company_logo_batch | code: 6133 refs in 399 production files |
| `job_descriptions` | table | 1.6 GB | 457,219 | 66 refs / 24 mentions | function analyze_after_ingest, function archive_expired_jobs | code: 66 refs in 11 production files |
| `job_locations` | table | 148.9 MB | 706,127 | 6 refs / 3 mentions | - | code: 6 refs in 3 production files |
| `job_fetch_evidence` | table | 123.2 MB | 332,092 | 28 refs / 5 mentions | function record_job_fetch_evidence, function record_job_seen_batch | code: 28 refs in 9 production files |
| `web_vitals` | table | 10.4 MB | 42,118 | 28 refs / 2 mentions | - | code: 28 refs in 4 production files |
| `companies` | table | 9.4 MB | 30,470 | 669 refs / 439 mentions | function analyze_after_ingest, function claim_company_logo_batch | code: 669 refs in 89 production files |
| `ingest_runs` | table | 5.9 MB | 1,276 | 76 refs / 21 mentions | - | code: 76 refs in 18 production files |
| `user_events` | table | 5.8 MB | 4,336 | 8 refs / 1 mentions | - | code: 8 refs in 4 production files |
| `page_views` | table | 5.4 MB | 15,421 | 70 refs / 30 mentions | function purge_operational_logs, function purge_soft_deleted_account_data | code: 70 refs in 7 production files |
| `rate_limits` | table | 1.2 MB | 4,883 | 4 refs / 4 mentions | function check_rate_limit, function cleanup_expired_rate_limits | code: 4 refs in 3 production files |
| `jobs_seniority_backup_20261013` | table | 1.1 MB | 17,426 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `_backfill_backup_20261020` | table | 448 KB | 5,781 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `funnel_events` | table | 336 KB | 513 | 19 refs / 17 mentions | function purge_operational_logs | code: 19 refs in 4 production files |
| `recovery_642_restore48_20261116` | table | 304 KB | 48 | 4 refs / 0 mentions | - | code: tests only (4 refs) |
| `row_change_history` | table | 304 KB | 453 | 1 refs / 2 mentions | function log_row_change, function purge_row_change_history | code: 1 ref in 1 production file |
| `tailored_resumes` | table | 280 KB | 12 | 28 refs / 2 mentions | function purge_soft_deleted_account_data | code: 28 refs in 6 production files |
| `company_boards` | table | 272 KB | 500 | 30 refs / 14 mentions | - | code: 30 refs in 6 production files |
| `daily_digests` | table | 240 KB | 79 | 18 refs / 1 mentions | function purge_soft_deleted_account_data | code: 18 refs in 7 production files |
| `candidate_profiles` | table | 168 KB | 12 | 71 refs / 19 mentions | function purge_soft_deleted_account_data | code: 71 refs in 12 production files |
| `subscriptions` | table | 144 KB | 18 | 291 refs / 130 mentions | function fulfil_payment_order, function fulfil_subscription_renewal | code: 291 refs in 38 production files |
| `plan_usage_events` | table | 128 KB | 1 | 11 refs / 3 mentions | function consume_addon_set, function consume_plan_set | code: 11 refs in 5 production files |
| `salary_backfill_20261210_undo` | table | 128 KB | 1,374 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `admin_audit_log` | table | 120 KB | 130 | 11 refs / 11 mentions | function prevent_admin_audit_log_mutation, function purge_operational_logs | code: 11 refs in 3 production files |
| `jobs_country_backfill_20261202` | table | 112 KB | 691 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `payment_orders` | table | 112 KB | 29 | 166 refs / 38 mentions | function fulfil_payment_order, function fulfil_subscription_renewal | code: 166 refs in 26 production files |
| `cron_run_logs` | table | 104 KB | 46 | 27 refs / 3 mentions | function db_health_snapshot, function purge_operational_logs | code: 27 refs in 4 production files |
| `user_preferences` | table | 88 KB | 51 | 174 refs / 71 mentions | function purge_soft_deleted_account_data | code: 174 refs in 17 production files |
| `worldwide_company_counts` | matview | 80 KB | 12 | 17 refs / 12 mentions | function refresh_worldwide_company_counts | code: 17 refs in 1 production file |
| `applications` | table | 80 KB | 11 | 120 refs / 36 mentions | function purge_soft_deleted_account_data | code: 120 refs in 31 production files |
| `gmail_send_log` | table | 80 KB | 3 | 26 refs / 11 mentions | function purge_operational_logs | code: 26 refs in 2 production files |
| `blocked_users` | table | 72 KB | 0 | 56 refs / 17 mentions | function fulfil_subscription_renewal, function handle_subscription_lifecycle_event | code: 56 refs in 8 production files |
| `jobs_country_backfill2_20261202` | table | 72 KB | 319 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `deleted_account_tombstones` | table | 64 KB | 11 | 56 refs / 4 mentions | function purge_soft_deleted_account_data | code: 56 refs in 6 production files |
| `early_access_emails` | table | 64 KB | 9 | 37 refs / 14 mentions | function purge_soft_deleted_account_data | code: 37 refs in 7 production files |
| `failed_events` | table | 64 KB | 10 | 41 refs / 43 mentions | function purge_operational_logs | code: 41 refs in 6 production files |
| `onboarding_resume_profiles` | table | 64 KB | 13 | 37 refs / 12 mentions | function save_onboarding_resume_profile | code: 37 refs in 3 production files |
| `profiles` | table | 64 KB | 46 | 105 refs / 95 mentions | - | code: 105 refs in 10 production files |
| `repair_645_backfill_progress` | table | 64 KB | 2 | 6 refs / 1 mentions | - | code: tests only (6 refs) |
| `ai_concurrency_leases` | table | 48 KB | 0 | 9 refs / 0 mentions | function ai_concurrency_acquire, function ai_concurrency_release | code: 9 refs in 1 production file |
| `ai_usage_quotas` | table | 48 KB | 8 | 34 refs / 4 mentions | function purge_soft_deleted_account_data | code: 34 refs in 6 production files |
| `company_logo_rejected_hashes` | table | 48 KB | 2 | 8 refs / 1 mentions | function company_logo_hash_rejected, function set_company_logo_hash_rejection | code: 8 refs in 3 production files |
| `company_logo_reviews` | table | 48 KB | 2 | 12 refs / 2 mentions | function company_logo_blocked, function company_logo_coverage | code: 12 refs in 2 production files |
| `early_access_approved` | table | 48 KB | 2 | 20 refs / 8 mentions | - | code: 20 refs in 4 production files |
| `matview_refresh_log` | table | 48 KB | 47 | 4 refs / 4 mentions | function refresh_worldwide_company_counts | code: 4 refs in 1 production file |
| `onboarding_resume_uploads` | table | 48 KB | 13 | 39 refs / 5 mentions | function list_onboarding_resume_orphans, function save_onboarding_resume_profile | code: 39 refs in 5 production files |
| `pricing_offers` | table | 48 KB | 14 | 1 refs / 0 mentions | function get_pricing_offer, function issue_pricing_offer | code: 1 ref in 1 production file |
| `promo_codes` | table | 48 KB | 6 | 10 refs / 1 mentions | - | code: 10 refs in 3 production files |
| `radar_aggregate_cache` | table | 48 KB | 1 | 4 refs / 3 mentions | - | code: 4 refs in 2 production files |
| `radar_snapshot` | table | 48 KB | 1 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `skill_suggestions` | table | 48 KB | 81 | 5 refs / 1 mentions | function refresh_skill_suggestions | code: 5 refs in 2 production files |
| `email_suppressions` | table | 40 KB | 0 | 26 refs / 13 mentions | - | code: 26 refs in 3 production files |
| `raw_source_snapshots` | table | 40 KB | 0 | 18 refs / 2 mentions | function purge_raw_source_snapshots, function raw_source_snapshots_immutable | code: 18 refs in 1 production file |
| `addon_packs` | table | 32 KB | 3 | 8 refs / 2 mentions | function fulfil_payment_order | code: 8 refs in 1 production file |
| `canonical_dedupe_hash_backfill_progress` | table | 32 KB | 1 | 2 refs / 0 mentions | - | code: tests only (2 refs) |
| `company_profile_leadership` | table | 32 KB | 0 | 24 refs / 13 mentions | function record_company_profile_leadership_observation | code: 24 refs in 6 production files |
| `company_profile_news` | table | 32 KB | 0 | 24 refs / 12 mentions | function record_company_profile_news_observation | code: 24 refs in 6 production files |
| `country_name_map_20261202` | table | 32 KB | 88 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `inbound_replies` | table | 32 KB | 0 | 11 refs / 4 mentions | - | code: 11 refs in 3 production files |
| `job_lifecycle_events` | table | 32 KB | 0 | 1 refs / 6 mentions | function job_lifecycle_events_no_modify, function record_job_lifecycle_event | code: 1 ref in 1 production file |
| `job_source_snapshots` | table | 32 KB | 0 | 1 refs / 0 mentions | - | code: 1 ref in 1 production file |
| `jobs_backfill_watermark` | table | 32 KB | 1 | 1 refs / 0 mentions | - | code: 1 ref in 1 production file |
| `jobs_country_backfill_snapshot` | table | 32 KB | 117 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `jobs_country_fix_iso3_20261202` | table | 32 KB | 15 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `outbox` | table | 32 KB | 0 | 22 refs / 12 mentions | function outbox_ack, function outbox_claim_batch | code: 22 refs in 6 production files |
| `plans` | table | 32 KB | 3 | 176 refs / 102 mentions | function fulfil_payment_order, function fulfil_subscription_renewal | code: 176 refs in 23 production files |
| `push_subscriptions` | table | 32 KB | 0 | 2 refs / 0 mentions | - | code: 2 refs in 1 production file |
| `r21b_eur_period_repair_backup` | table | 32 KB | 37 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `resumes` | table | 32 KB | 0 | 139 refs / 38 mentions | function list_onboarding_resume_orphans, function purge_soft_deleted_account_data | code: 139 refs in 16 production files |
| `schema_migrations` | table | 32 KB | 17 | 15 refs / 9 mentions | - | code: 15 refs in 2 production files |
| `user_addon_credits` | table | 32 KB | 0 | 29 refs / 9 mentions | function consume_addon_set, function fulfil_payment_order | code: 29 refs in 7 production files |
| `webhook_events` | table | 32 KB | 3 | 78 refs / 16 mentions | function purge_operational_logs | code: 78 refs in 4 production files |
| `ai_global_budget_daily` | table | 24 KB | 9 | 3 refs / 0 mentions | function ai_global_budget_reserve, function ai_global_budget_settle | code: 3 refs in 1 production file |
| `country_iso3_map_20261202` | table | 24 KB | 75 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `dunning_logs` | table | 24 KB | 0 | 4 refs / 7 mentions | - | code: 4 refs in 4 production files |
| `error_events` | table | 24 KB | 0 | 11 refs / 6 mentions | function analyze_after_ingest | code: 11 refs in 6 production files |
| `jobs_archive` | table | 24 KB | 0 | 11 refs / 5 mentions | function archive_expired_jobs | code: 11 refs in 2 production files |
| `saved_jobs` | table | 24 KB | 0 | 58 refs / 19 mentions | function purge_soft_deleted_account_data | code: 58 refs in 4 production files |
| `admin_flag_overrides` | table | 16 KB | 0 | 11 refs / 4 mentions | - | code: 11 refs in 5 production files |
| `admin_runtime_controls` | table | 16 KB | 0 | 6 refs / 1 mentions | - | code: 6 refs in 3 production files |
| `company_logo_runs` | table | 16 KB | 0 | 6 refs / 0 mentions | - | code: 6 refs in 2 production files |
| `company_profile_facts` | table | 16 KB | 0 | 40 refs / 22 mentions | function company_profile_fact_allowlists | code: 40 refs in 6 production files |
| `company_profile_refresh_state` | table | 16 KB | 0 | 25 refs / 8 mentions | - | code: 25 refs in 6 production files |
| `job_seen_set_summaries` | table | 16 KB | 0 | 11 refs / 0 mentions | function record_job_seen_set_summary | code: 11 refs in 5 production files |
| `jobs_country_name_map` | table | 16 KB | 54 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `jobs_seniority_backup_20261014b` | table | 16 KB | 18 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `r21_eur_monthly_repair_backup` | table | 16 KB | 0 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `search_alert_dispatches` | table | 16 KB | 0 | 5 refs / 5 mentions | - | code: 5 refs in 2 production files |
| `source_controls` | table | 16 KB | 0 | 10 refs / 1 mentions | - | code: 10 refs in 4 production files |
| `source_fetch_state` | table | 16 KB | 0 | 3 refs / 1 mentions | - | code: 3 refs in 2 production files |
| `subscriptions_pro_grant_backup` | table | 16 KB | 0 | 0 refs / 0 mentions | - | NOTHING USES IT |
| `search_alert_windows` | table | 8 KB | 0 | 3 refs / 0 mentions | function claim_search_alert_window, function release_search_alert_window | code: 3 refs in 1 production file |
| `jobs_duplicate_roles` | view | 0 B | n/a | 0 refs / 4 mentions | - | name only: 4 mentions in 1 file |
| `jobs_feed_public` | view | 0 B | n/a | 2 refs / 0 mentions | - | code: 2 refs in 1 production file |
| `jobs_public` | view | 0 B | n/a | 218 refs / 107 mentions | - | code: 218 refs in 27 production files |

## 2.2 What nothing uses

16 relations have no code reference and no in-database use.

| relation | kind | size | rows | what it looks like |
| --- | --- | --- | --- | --- |
| `jobs_seniority_backup_20261013` | table | 1.1 MB | 17,426 | backup or one-off repair snapshot |
| `_backfill_backup_20261020` | table | 448 KB | 5,781 | backup or one-off repair snapshot |
| `salary_backfill_20261210_undo` | table | 128 KB | 1,374 | backup or one-off repair snapshot |
| `jobs_country_backfill_20261202` | table | 112 KB | 691 | backup or one-off repair snapshot |
| `jobs_country_backfill2_20261202` | table | 72 KB | 319 | backup or one-off repair snapshot |
| `radar_snapshot` | table | 48 KB | 1 | unused |
| `country_name_map_20261202` | table | 32 KB | 88 | backup or one-off repair snapshot |
| `jobs_country_backfill_snapshot` | table | 32 KB | 117 | backup or one-off repair snapshot |
| `jobs_country_fix_iso3_20261202` | table | 32 KB | 15 | backup or one-off repair snapshot |
| `r21b_eur_period_repair_backup` | table | 32 KB | 37 | backup or one-off repair snapshot |
| `country_iso3_map_20261202` | table | 24 KB | 75 | backup or one-off repair snapshot |
| `jobs_country_name_map` | table | 16 KB | 54 | unused |
| `jobs_seniority_backup_20261014b` | table | 16 KB | 18 | backup or one-off repair snapshot |
| `r21_eur_monthly_repair_backup` | table | 16 KB | 0 | backup or one-off repair snapshot |
| `subscriptions_pro_grant_backup` | table | 16 KB | 0 | backup or one-off repair snapshot |
| `jobs_duplicate_roles` | view | 0 B | n/a | unused |

## 2.3 Indexes

229 indexes in `public`. Scan counts run from the statistics reset at 2026-12-08 10:02:34.156692+00.


### `jobs` (41 indexes, 1.8 GB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_feed_covering_idx` | 212.6 MB | 1,146 | 2026-12-12 02:49:02 | no | A | used |
| `jobs_active_match_covering_idx` | 176.8 MB | 4,727 | 2026-12-12 03:55:35 | no | A | used |
| `idx_jobs_title_trgm` | 115.3 MB | 121,293 | 2026-12-12 04:03:10 | no | P | used |
| `jobs_apply_url_unique` | 102.2 MB | 53,341 | 2026-12-11 16:44:04 | yes | P | used |
| `idx_jobs_active_category_first_seen` | 86.3 MB | 14,470 | 2026-12-11 12:11:34 | no | A | used |
| `jobs_feed_order_idx` | 78.9 MB | 2,239 | 2026-12-12 02:55:51 | no | A | used |
| `idx_jobs_location_trgm` | 76.0 MB | 2,333 | 2026-12-12 03:55:39 | no | P | used |
| `jobs_company_active_posted_idx` | 75.8 MB | 31,407 | 2026-12-12 02:56:08 | no | C | used |
| `jobs_search_vector_idx` | 73.6 MB | 355 | 2026-12-12 03:34:15 | no | P | used |
| `jobs_salary_usd_feed_idx` | 69.4 MB | 36 | 2026-12-11 11:00:35 | no | A | used |
| `idx_jobs_active_remote_scope_first_seen` | 60.3 MB | 73 | 2026-12-12 01:52:50 | no | A | used |
| `idx_jobs_company_trgm` | 60.1 MB | 593 | 2026-12-12 03:34:15 | no | P | used |
| `idx_jobs_source_id_source_job_id_uniq_all` | 59.0 MB | 4,472 | 2026-12-12 04:24:30 | yes | A | used |
| `jobs_active_country_type_posted_idx` | 57.5 MB | 4,849 | 2026-12-12 04:03:14 | no | A | used |
| `idx_jobs_source_job_id` | 55.1 MB | 160,693 | 2026-12-12 04:24:31 | no | A | used |
| `idx_jobs_active_posted_first_seen` | 54.2 MB | 78 | 2026-12-12 01:35:04 | no | A | used |
| `idx_jobs_active_first_seen_id` | 49.6 MB | 580 | 2026-12-11 06:35:27 | no | A | used |
| `jobs_active_discovered_idx` | 48.3 MB | 1 | 2026-12-04 01:28:36 | no | C | used |
| `jobs_active_posted_at_id_idx` | 40.6 MB | 14,185 | 2026-12-12 04:10:36 | no | A | used |
| `idx_jobs_active_category_posted_at` | 40.1 MB | 327 | 2026-12-11 16:29:08 | no | A | used |
| `idx_jobs_active_cat_srctype_id` | 36.4 MB | 480 | 2026-12-12 04:03:10 | no | A | used |
| `jobs_pkey` | 29.0 MB | 12,628,819 | 2026-12-12 04:24:33 | yes | C | used |
| `idx_jobs_active_posted_at_desc` | 16.0 MB | 172 | 2026-12-12 04:15:38 | no | C | used |
| `jobs_company_id_idx` | 13.8 MB | 154,623 | 2026-12-10 08:35:13 | no | P | used |
| `jobs_company_idx` | 13.2 MB | 105,934 | 2026-12-11 16:32:31 | no | A | used |
| `idx_jobs_active_category` | 13.0 MB | 1,590 | 2026-12-12 03:32:12 | no | C | used |
| `jobs_active_verified_idx` | 11.8 MB | 8,487 | 2026-12-12 03:15:13 | no | P | used |
| `idx_jobs_active_role_category` | 11.5 MB | 24 | 2026-12-12 03:34:03 | no | C | used |
| `idx_jobs_active_country` | 11.2 MB | 10 | 2026-12-12 02:05:35 | no | C | used |
| `idx_jobs_active_salary_min_first_seen` | 11.2 MB | 464 | 2026-12-11 10:22:09 | no | A | used |
| `idx_jobs_active_created_at` | 10.9 MB | 7,189 | 2026-12-12 03:55:39 | no | A | used |
| `idx_jobs_created_at_all` | 10.7 MB | 32,656 | 2026-12-12 04:22:06 | no | A | used |
| `idx_jobs_active_similarity_hash_v2` | 10.5 MB | 61 | 2026-12-11 02:05:36 | no | C | used |
| `jobs_status_idx` | 9.7 MB | 27,989 | 2026-12-12 04:24:02 | no | A | used |
| `jobs_verified_status_idx` | 9.7 MB | 1,243 | 2026-12-12 04:15:39 | no | P | used |
| `jobs_type_country_active_idx` | 9.2 MB | 1,935 | 2026-12-12 04:03:14 | no | A | used |
| `jobs_skill_keys_gin` | 3.1 MB | 9 | 2026-12-12 03:55:39 | no | A | used |
| `idx_jobs_active_remote_posted` | 2.6 MB | 279 | 2026-12-11 18:17:12 | no | A | used |
| `jobs_categories_gin_idx` | 2.2 MB | 0 | - | no | P | no scans since reset |
| `jobs_part_time_match_sort_idx` | 792 KB | 91 | 2026-12-09 17:47:08 | no | A | used |
| `idx_jobs_part_time_active_posted` | 272 KB | 222 | 2026-12-09 10:55:53 | no | A | used |

### `job_locations` (2 indexes, 63.8 MB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `job_locations_pkey` | 55.8 MB | 13,582,997 | 2026-12-12 04:24:29 | yes | A | used |
| `job_locations_country_code_idx` | 8.0 MB | 0 | - | no | A | no scans since reset |

### `job_fetch_evidence` (2 indexes, 34.4 MB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `job_fetch_evidence_board_recent_idx` | 21.5 MB | 16 | 2026-12-11 02:50:49 | no | A | used |
| `job_fetch_evidence_pkey` | 12.9 MB | 58 | 2026-12-12 04:24:02 | yes | A | used |

### `job_descriptions` (1 indexes, 18.1 MB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `job_descriptions_pkey` | 18.1 MB | 11,421,485 | 2026-12-12 04:24:33 | yes | B | used |

### `web_vitals` (3 indexes, 6.0 MB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_web_vitals_name_route_created_at` | 2.6 MB | 0 | - | no | C | no scans since reset |
| `web_vitals_pkey` | 1.8 MB | 1 | 2026-12-10 11:22:51 | yes | B | used |
| `idx_web_vitals_created_at` | 1.6 MB | 10 | 2026-12-11 03:37:35 | no | C | used |

### `companies` (6 indexes, 4.5 MB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_companies_slug_uniq` | 1.4 MB | 191,495 | 2026-12-12 04:19:23 | yes | C | used |
| `companies_slug_key` | 1.3 MB | 19,996 | 2026-12-11 16:24:51 | yes | B | used |
| `companies_pkey` | 1.2 MB | 5,168,812 | 2026-12-12 04:03:16 | yes | C | used |
| `companies_logo_queue_idx` | 392 KB | 1,881 | 2026-12-11 16:29:23 | no | C | used |
| `idx_companies_category` | 296 KB | 8 | 2026-12-12 02:43:58 | no | C | used |
| `companies_logo_hash_idx` | 8 KB | 122 | 2026-12-10 09:27:01 | no | C | used |

### `page_views` (5 indexes, 1.9 MB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_page_views_created_at` | 624 KB | 278 | 2026-12-12 02:44:17 | no | P | used |
| `page_views_pkey` | 600 KB | 1 | 2026-12-11 07:26:35 | yes | B | used |
| `idx_page_views_path` | 336 KB | 1 | 2026-12-10 13:27:48 | no | P | used |
| `idx_page_views_ip_hash` | 264 KB | 0 | - | no | P | no scans since reset |
| `idx_page_views_user_id` | 168 KB | 550 | 2026-12-12 04:24:02 | no | P | used |

### `rate_limits` (2 indexes, 712 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `rate_limits_pkey` | 376 KB | 112,320 | 2026-12-12 04:22:05 | yes | B | used |
| `idx_rate_limits_expires_at` | 336 KB | 4 | 2026-12-12 01:28:52 | no | P | used |

### `user_events` (3 indexes, 640 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_user_events_type_created` | 240 KB | 6 | 2026-12-12 01:58:26 | no | D | used |
| `idx_user_events_user_created` | 232 KB | 131 | 2026-12-12 04:24:02 | no | D | used |
| `user_events_pkey` | 168 KB | 0 | - | yes | B | no scans since reset |

### `funnel_events` (5 indexes, 232 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_funnel_events_event_created_at` | 56 KB | 10 | 2026-12-11 07:26:40 | no | D | used |
| `idx_funnel_events_anonymous_id` | 48 KB | 0 | - | no | D | no scans since reset |
| `idx_funnel_events_user_id` | 48 KB | 15 | 2026-12-11 12:24:42 | no | D | used |
| `idx_funnel_events_created_at` | 40 KB | 36 | 2026-12-12 01:31:34 | no | D | used |
| `funnel_events_pkey` | 40 KB | 0 | - | yes | B | no scans since reset |

### `row_change_history` (3 indexes, 128 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_row_change_history_table_row` | 64 KB | 10 | 2026-12-11 09:00:49 | no | D | used |
| `idx_row_change_history_changed_at` | 32 KB | 8 | 2026-12-12 01:31:38 | no | D | used |
| `row_change_history_pkey` | 32 KB | 0 | - | yes | B | no scans since reset |

### `company_boards` (3 indexes, 128 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_boards_pkey` | 56 KB | 0 | - | yes | B | no scans since reset |
| `company_boards_ats_slug_unique` | 56 KB | 165,610 | 2026-12-12 02:25:43 | yes | P | used |
| `company_boards_lookup_idx` | 16 KB | 0 | - | no | P | no scans since reset |

### `subscriptions` (6 indexes, 96 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `subscriptions_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `subscriptions_user_unique` | 16 KB | 10 | 2026-12-11 12:29:28 | yes | C | used |
| `idx_subscriptions_user_id` | 16 KB | 0 | - | no | C | no scans since reset |
| `idx_subscriptions_status` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_subscriptions_provider` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_subscriptions_user_id_unique` | 16 KB | 35 | 2026-12-11 12:29:48 | yes | C | used |

### `payment_orders` (7 indexes, 96 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `payment_orders_pkey` | 16 KB | 3 | 2026-11-18 06:32:25 | yes | B | used |
| `payment_orders_provider_order_id_key` | 16 KB | 8 | 2026-11-18 06:32:25 | yes | B | used |
| `idx_payment_orders_mode` | 16 KB | 0 | - | no | P | no scans since reset |
| `payment_orders_one_open_order_per_offer_plan` | 16 KB | 0 | - | yes | C | no scans since reset |
| `payment_orders_provider_payment_id_key` | 16 KB | 0 | - | yes | D | no scans since reset |
| `payment_orders_one_promo_order_per_user` | 8 KB | 0 | - | yes | C | no scans since reset |
| `payment_orders_one_pending_mandate_per_user` | 8 KB | 0 | - | yes | C | no scans since reset |

### `ingest_runs` (1 indexes, 72 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `ingest_runs_pkey` | 72 KB | 0 | - | yes | B | no scans since reset |

### `plan_usage_events` (5 indexes, 72 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `plan_usage_events_pkey` | 16 KB | 3 | 2026-11-15 08:53:31 | yes | B | used |
| `plan_usage_user_time` | 16 KB | 19 | 2026-12-11 11:20:29 | no | P | used |
| `plan_usage_events_user_kind_idempotency_unique` | 16 KB | 0 | - | yes | P | no scans since reset |
| `idx_plan_usage_user_kind_idempotency` | 16 KB | 31 | 2026-12-11 12:24:42 | no | P | used |
| `idx_plan_usage_credit_id` | 8 KB | 0 | - | no | P | no scans since reset |

### `applications` (4 indexes, 64 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `applications_pkey` | 16 KB | 23 | 2026-12-10 06:13:08 | yes | B | used |
| `applications_user_stage_idx` | 16 KB | 0 | - | no | P | no scans since reset |
| `applications_user_created_idx` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_applications_deleted_at` | 16 KB | 0 | - | no | C | no scans since reset |

### `daily_digests` (4 indexes, 64 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `daily_digests_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `daily_digests_user_date_unique` | 16 KB | 0 | - | yes | P | no scans since reset |
| `idx_daily_digests_user_date` | 16 KB | 33 | 2026-12-11 12:24:42 | no | P | used |
| `idx_daily_digests_status` | 16 KB | 0 | - | no | P | no scans since reset |

### `admin_audit_log` (4 indexes, 64 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_admin_audit_log_admin_user_created_at` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_admin_audit_log_action` | 16 KB | 0 | - | no | P | no scans since reset |
| `admin_audit_log_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_admin_audit_log_created_at` | 16 KB | 24 | 2026-12-12 01:31:34 | no | P | used |

### `gmail_send_log` (4 indexes, 64 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `gmail_send_log_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_gmail_send_log_sent_at` | 16 KB | 14 | 2026-12-12 01:31:34 | no | P | used |
| `idx_gmail_send_log_recipient_kind` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_gmail_send_log_kind_sent_at` | 16 KB | 5 | 2026-11-20 23:27:13 | no | P | used |

### `cron_run_logs` (3 indexes, 48 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `cron_run_logs_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_cron_run_logs_started_at` | 16 KB | 14 | 2026-12-12 01:31:34 | no | P | used |
| `idx_cron_run_logs_status` | 16 KB | 8 | 2026-12-11 03:15:39 | no | P | used |

### `blocked_users` (3 indexes, 48 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `blocked_users_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_blocked_users_email` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_blocked_users_blocked_at` | 16 KB | 0 | - | no | P | no scans since reset |

### `tailored_resumes` (3 indexes, 48 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `tailored_resumes_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `tailored_resumes_user_job_unique` | 16 KB | 29 | 2026-12-09 12:20:57 | yes | P | used |
| `tailored_resumes_user_updated_idx` | 16 KB | 12 | 2026-12-11 12:24:42 | no | P | used |

### `early_access_emails` (3 indexes, 48 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `early_access_emails_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_early_access_emails_created_at` | 16 KB | 0 | - | no | P | no scans since reset |
| `idx_early_access_emails_status_created_at` | 16 KB | 0 | - | no | P | no scans since reset |

### `failed_events` (3 indexes, 48 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `failed_events_pkey` | 16 KB | 1 | 2026-11-18 23:40:01 | yes | B | used |
| `idx_failed_events_source_event` | 16 KB | 5 | 2026-11-20 23:27:15 | yes | C | used |
| `idx_failed_events_pending_retry` | 16 KB | 0 | - | no | C | no scans since reset |

### `deleted_account_tombstones` (3 indexes, 48 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `deleted_account_tombstones_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_deleted_account_tombstones_user_id` | 16 KB | 6,898 | 2026-12-12 03:51:16 | yes | C | used |
| `idx_deleted_account_tombstones_purge_due` | 16 KB | 29 | 2026-12-12 03:15:00 | no | C | used |

### `jobs_country_backfill_20261202` (1 indexes, 40 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_country_backfill_20261202_pkey` | 40 KB | 14 | 2026-12-02 10:08:11 | yes | A | used |

### `jobs_country_backfill2_20261202` (1 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_country_backfill2_20261202_pkey` | 32 KB | 0 | - | yes | A | no scans since reset |

### `pricing_offers` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `pricing_offers_pkey` | 16 KB | 11 | 2026-12-10 09:28:46 | yes | B | used |
| `pricing_offers_user_id_key` | 16 KB | 234 | 2026-12-12 02:57:27 | yes | B | used |

### `candidate_profiles` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `candidate_profiles_pkey` | 16 KB | 3,550 | 2026-12-12 04:03:00 | yes | B | used |
| `idx_candidate_profiles_deleted_at` | 16 KB | 0 | - | no | C | no scans since reset |

### `ai_usage_quotas` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `ai_usage_quotas_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `ai_usage_quotas_user_date_op_key` | 16 KB | 29 | 2026-12-11 12:24:42 | yes | P | used |

### `early_access_approved` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `early_access_approved_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_early_access_approved_lookup` | 16 KB | 0 | - | no | P | no scans since reset |

### `worldwide_company_counts` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_worldwide_company_counts_slug` | 16 KB | 0 | - | yes | P | no scans since reset |
| `idx_worldwide_company_counts_active_job_count` | 16 KB | 0 | - | no | P | no scans since reset |

### `ai_concurrency_leases` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `ai_concurrency_leases_pkey` | 16 KB | 12 | 2026-11-15 08:53:31 | yes | B | used |
| `idx_ai_concurrency_leases_expires` | 16 KB | 6 | 2026-11-15 08:53:28 | no | P | used |

### `matview_refresh_log` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `matview_refresh_log_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `idx_matview_refresh_log_name_time` | 16 KB | 2 | 2026-12-12 01:45:09 | no | D | used |

### `onboarding_resume_uploads` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `onboarding_resume_uploads_pkey` | 16 KB | 30,688 | 2026-12-12 04:03:13 | yes | B | used |
| `onboarding_resume_uploads_storage_path_key` | 16 KB | 88 | 2026-12-11 14:15:02 | yes | B | used |

### `company_logo_rejected_hashes` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_logo_rejected_hashes_active_uniq` | 16 KB | 470 | 2026-12-10 09:27:01 | yes | C | used |
| `company_logo_rejected_hashes_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |

### `company_logo_reviews` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_logo_reviews_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `company_logo_reviews_active_uniq` | 16 KB | 50,224 | 2026-12-11 16:41:49 | yes | C | used |

### `promo_codes` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `promo_codes_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `promo_codes_code_key` | 16 KB | 11 | 2026-12-07 15:56:20 | yes | C | used |

### `skill_suggestions` (2 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `skill_suggestions_pkey` | 16 KB | 0 | - | yes | B | no scans since reset |
| `skill_suggestions_count_idx` | 16 KB | 0 | - | no | C | no scans since reset |

### `raw_source_snapshots` (4 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `raw_source_snapshots_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `raw_source_snapshots_identity` | 8 KB | 0 | - | yes | D | no scans since reset |
| `raw_source_snapshots_source_fetched` | 8 KB | 0 | - | no | D | no scans since reset |
| `raw_source_snapshots_retention` | 8 KB | 0 | - | no | D | no scans since reset |

### `email_suppressions` (4 indexes, 32 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `email_suppressions_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `idx_email_suppressions_lower_email` | 8 KB | 0 | - | yes | C | no scans since reset |
| `idx_email_suppressions_created_at` | 8 KB | 1 | 2026-12-10 11:21:42 | no | C | used |
| `email_suppressions_email_key` | 8 KB | 0 | - | yes | D | no scans since reset |

### `user_addon_credits` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `idx_user_addon_credits_order_id` | 8 KB | 22 | 2026-12-11 12:24:42 | yes | P | used |
| `user_addon_credits_pkey` | 8 KB | 2 | 2026-12-11 07:26:33 | yes | B | used |
| `addon_credits_user_expiry` | 8 KB | 25 | 2026-12-11 12:24:42 | no | P | used |

### `job_source_snapshots` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `job_source_snapshots_pkey` | 8 KB | 0 | - | yes | A | no scans since reset |
| `job_source_snapshots_job_source_idx` | 8 KB | 1,862 | 2026-12-11 05:52:33 | no | A | used |
| `job_source_snapshots_retention_idx` | 8 KB | 2 | 2026-12-10 12:14:59 | no | A | used |

### `saved_jobs` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `saved_jobs_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `saved_jobs_user_id_job_id_key` | 8 KB | 11,684 | 2026-12-11 05:52:33 | yes | C | used |
| `idx_saved_jobs_user_id` | 8 KB | 35 | 2026-12-11 12:24:42 | no | C | used |

### `resumes` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `resumes_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `idx_resumes_user_id` | 8 KB | 48 | 2026-12-12 02:10:04 | no | P | used |
| `idx_resumes_deleted_at` | 8 KB | 27 | 2026-12-12 03:15:00 | no | C | used |

### `push_subscriptions` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `push_subscriptions_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `push_subscriptions_endpoint_key` | 8 KB | 0 | - | yes | B | no scans since reset |
| `idx_push_subscriptions_user` | 8 KB | 0 | - | no | C | no scans since reset |

### `inbound_replies` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `inbound_replies_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `inbound_replies_message_id_key` | 8 KB | 0 | - | yes | B | no scans since reset |
| `idx_inbound_replies_received` | 8 KB | 0 | - | no | C | no scans since reset |

### `outbox` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `outbox_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `outbox_dedupe_key_uidx` | 8 KB | 0 | - | yes | C | no scans since reset |
| `outbox_claim_idx` | 8 KB | 0 | - | no | C | no scans since reset |

### `job_lifecycle_events` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `job_lifecycle_events_pkey` | 8 KB | 0 | - | yes | A | no scans since reset |
| `job_lifecycle_events_job_idx` | 8 KB | 0 | - | no | A | no scans since reset |
| `job_lifecycle_events_seen_once` | 8 KB | 3 | 2026-12-01 07:41:14 | yes | A | used |

### `company_profile_leadership` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_profile_leadership_pkey` | 8 KB | 18 | 2026-11-24 09:11:46 | yes | B | used |
| `company_profile_leadership_company_idx` | 8 KB | 0 | - | no | C | no scans since reset |
| `company_profile_leadership_identity_idx` | 8 KB | 6,624 | 2026-12-12 02:56:08 | yes | C | used |

### `company_profile_news` (3 indexes, 24 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_profile_news_pkey` | 8 KB | 18 | 2026-11-24 09:11:46 | yes | B | used |
| `company_profile_news_company_id_source_url_key` | 8 KB | 0 | - | yes | B | no scans since reset |
| `company_profile_news_company_idx` | 8 KB | 6,624 | 2026-12-12 02:56:08 | no | C | used |

### `r21b_eur_period_repair_backup` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `r21b_eur_period_repair_backup_pkey` | 16 KB | 37 | 2026-12-03 03:50:28 | yes | A | used |

### `profiles` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `profiles_pkey` | 16 KB | 1,678 | 2026-12-11 14:41:26 | yes | B | used |

### `user_preferences` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `user_preferences_pkey` | 16 KB | 45,038 | 2026-12-12 04:03:13 | yes | B | used |

### `webhook_events` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `webhook_events_pkey` | 16 KB | 7 | 2026-12-11 04:31:35 | yes | B | used |

### `plans` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `plans_pkey` | 16 KB | 66 | 2026-12-11 11:20:27 | yes | B | used |

### `addon_packs` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `addon_packs_pkey` | 16 KB | 1 | 2026-11-17 10:08:12 | yes | B | used |

### `ai_global_budget_daily` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `ai_global_budget_daily_pkey` | 16 KB | 52 | 2026-12-09 18:20:29 | yes | B | used |

### `schema_migrations` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `schema_migrations_pkey` | 16 KB | 20 | 2026-12-12 04:24:16 | yes | B | used |

### `onboarding_resume_profiles` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `onboarding_resume_profiles_pkey` | 16 KB | 30,638 | 2026-12-12 04:03:13 | yes | B | used |

### `repair_645_backfill_progress` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `repair_645_backfill_progress_pkey` | 16 KB | 60 | 2026-11-19 12:58:39 | yes | B | used |

### `canonical_dedupe_hash_backfill_progress` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `canonical_dedupe_hash_backfill_progress_pkey` | 16 KB | 153 | 2026-11-24 05:05:03 | yes | B | used |

### `country_name_map_20261202` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `country_name_map_20261202_pkey` | 16 KB | 88 | 2026-12-02 09:52:55 | yes | A | used |

### `country_iso3_map_20261202` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `country_iso3_map_20261202_pkey` | 16 KB | 75 | 2026-12-02 10:05:28 | yes | A | used |

### `jobs_country_fix_iso3_20261202` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_country_fix_iso3_20261202_pkey` | 16 KB | 0 | - | yes | A | no scans since reset |

### `radar_aggregate_cache` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `radar_aggregate_cache_pkey` | 16 KB | 136 | 2026-12-12 03:55:23 | yes | A | used |

### `jobs_country_backfill_snapshot` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_country_backfill_snapshot_pkey` | 16 KB | 126 | 2026-12-09 10:50:08 | yes | A | used |

### `jobs_backfill_watermark` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_backfill_watermark_pkey` | 16 KB | 6 | 2026-12-11 04:52:02 | yes | A | used |

### `radar_snapshot` (1 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `radar_snapshot_pkey` | 16 KB | 3 | 2026-12-11 05:59:31 | yes | A | used |

### `search_alert_dispatches` (2 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `search_alert_dispatches_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `search_alert_dispatches_created_at_idx` | 8 KB | 1 | 2026-12-10 11:22:42 | no | C | used |

### `jobs_archive` (2 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `jobs_archive_pkey` | 8 KB | 0 | - | yes | C | no scans since reset |
| `idx_jobs_archive_archived_at` | 8 KB | 0 | - | no | C | no scans since reset |

### `dunning_logs` (2 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `dunning_logs_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `idx_dunning_logs_user_id` | 8 KB | 15 | 2026-12-11 12:24:42 | no | P | used |

### `error_events` (2 indexes, 16 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `error_events_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |
| `idx_error_events_occurred_at` | 8 KB | 4 | 2026-12-12 01:46:44 | no | C | used |

### `source_controls` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `source_controls_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |

### `r21_eur_monthly_repair_backup` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `r21_eur_monthly_repair_backup_pkey` | 8 KB | 0 | - | yes | A | no scans since reset |

### `search_alert_windows` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `search_alert_windows_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |

### `admin_flag_overrides` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `admin_flag_overrides_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |

### `source_fetch_state` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `source_fetch_state_pkey` | 8 KB | 0 | - | yes | A | no scans since reset |

### `job_seen_set_summaries` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `job_seen_set_summaries_pkey` | 8 KB | 0 | - | yes | A | no scans since reset |

### `admin_runtime_controls` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `admin_runtime_controls_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |

### `company_profile_facts` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_profile_facts_pkey` | 8 KB | 6,624 | 2026-12-12 02:56:08 | yes | B | used |

### `company_profile_refresh_state` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_profile_refresh_state_pkey` | 8 KB | 6,642 | 2026-12-12 02:56:08 | yes | B | used |

### `company_logo_runs` (1 indexes, 8 KB total)

| index | size | scans | last scan | unique | prov. | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `company_logo_runs_pkey` | 8 KB | 0 | - | yes | B | no scans since reset |

## 2.4 Functions

| function | arguments | returns | security definer | code | in-database use | verdict |
| --- | --- | --- | --- | --- | --- | --- |
| `advanced_skill_key` | p_value text | text | no | 2 | function advanced_skill_keys, function jobs_without_excluded_skills | database only: function advanced_skill_keys, function jobs_without_excluded_skills |
| `advanced_skill_keys` | p_values text[] | text[] | no | 0 | function jobs_without_excluded_skills | database only: function jobs_without_excluded_skills |
| `ai_concurrency_acquire` | p_lease_id text, p_cap integer, p_ttl_second | boolean | yes | 21 | - | code: 21 refs in 1 production file |
| `ai_concurrency_release` | p_lease_id text | boolean | yes | 14 | - | code: 14 refs in 1 production file |
| `ai_global_budget_reserve` | p_period date, p_tokens bigint, p_cap bigint | TABLE(allowed boolean, remai | yes | 22 | - | code: 22 refs in 1 production file |
| `ai_global_budget_settle` | p_period date, p_reserved bigint, p_actual b | void | yes | 20 | - | code: 20 refs in 1 production file |
| `analyze_after_ingest` |  | void | yes | 9 | - | code: 9 refs in 1 production file |
| `archive_expired_jobs` | dry_run boolean, older_than interval | TABLE(cutoff timestamp with  | yes | 5 | - | code: 5 refs in 2 production files |
| `backfill_canonical_job_dedupe_hashes` | IN p_batch_size integer |  | no | 2 | - | code: tests only (2 refs) |
| `bump_row_version` |  | trigger | no | 0 | trigger applications.trg_row_version_applications, trigger candidate_profiles.trg_row_version_candidate_profiles | database only: trigger applications.trg_row_version_applications, trigger candidate_profiles.trg_row_version_candidate_profiles, trigger resumes.trg_row_version_resumes |
| `check_rate_limit` | p_key text, p_max_requests integer, p_window | TABLE(allowed boolean, retry | yes | 9 | - | code: 9 refs in 3 production files |
| `claim_company_logo_batch` | p_limit integer, p_origin text, p_lease_seco | TABLE(id uuid, name text, sl | no | 12 | - | code: 12 refs in 1 production file |
| `claim_search_alert_window` | p_alert_id uuid, p_min_interval_seconds inte | timestamp with time zone | yes | 4 | - | code: 4 refs in 1 production file |
| `cleanup_expired_rate_limits` |  | integer | yes | 0 | - | name only: 1 mention in 1 file |
| `companies_logo_review_guard` |  | trigger | yes | 0 | trigger companies.companies_logo_review_guard | database only: trigger companies.companies_logo_review_guard |
| `company_logo_blocked` | p_company_id uuid | boolean | yes | 2 | function claim_company_logo_batch, function companies_logo_review_guard | database only: function claim_company_logo_batch, function companies_logo_review_guard, function enqueue_company_logos |
| `company_logo_coverage` | p_origin text | jsonb | no | 17 | - | code: 17 refs in 4 production files |
| `company_logo_eligible` | p_url text, p_origin text | boolean | no | 1 | function claim_company_logo_batch, function company_logo_coverage | database only: function claim_company_logo_batch, function company_logo_coverage, function enqueue_company_logos |
| `company_logo_hash_rejected` | p_company_id uuid, p_sha256 text | boolean | yes | 0 | function companies_logo_review_guard, function set_company_logo_hash_rejection | database only: function companies_logo_review_guard, function set_company_logo_hash_rejection |
| `company_profile_fact_allowlists` |  | TABLE(column_name text, defi | no | 4 | - | code: 4 refs in 2 production files |
| `compute_job_dedupe_hash` | p_company text, p_title text, p_country text | text | no | 16 | function merge_job_by_dedupe_priority | code: 16 refs in 1 production file |
| `compute_job_similarity_hash_v2` | p_company text, p_title text, p_country text | text | no | 12 | function compute_job_dedupe_hash | code: 12 refs in 1 production file |
| `compute_legacy_job_dedupe_hash` | p_company text, p_title text, p_country text | text | no | 1 | - | code: tests only (1 refs) |
| `consume_addon_set` | p_user_id uuid, p_kind text, p_idempotency_k | jsonb | yes | 2 | function consume_user_set | code: 2 refs in 1 production file |
| `consume_plan_set` | p_user_id uuid, p_kind text, p_idempotency_k | jsonb | yes | 2 | function consume_user_set | code: 2 refs in 1 production file |
| `consume_user_set` | p_user_id uuid, p_kind text, p_idempotency_k | jsonb | yes | 2 | - | code: 2 refs in 1 production file |
| `db_health_snapshot` |  | jsonb | yes | 5 | - | code: 5 refs in 1 production file |
| `dedupe_jobs_by_role` | p_apply boolean | TABLE(role_key text, kept_id | yes | 2 | - | code: tests only (2 refs) |
| `enqueue_company_logos` | p_ids uuid[], p_origin text | integer | no | 24 | - | code: 24 refs in 3 production files |
| `fulfil_payment_order` | p_provider_order_id text, p_user_id uuid, p_ | jsonb | yes | 70 | - | code: 70 refs in 5 production files |
| `fulfil_subscription_renewal` | p_razorpay_subscription_id text, p_payment_i | jsonb | yes | 62 | - | code: 62 refs in 3 production files |
| `get_pricing_offer` | p_user_id uuid | TABLE(id uuid, plan_code tex | no | 3 | function issue_pricing_offer | code: 3 refs in 1 production file |
| `handle_subscription_lifecycle_event` | p_razorpay_subscription_id text, p_event_typ | jsonb | yes | 32 | - | code: 32 refs in 2 production files |
| `ingest_db_connection_usage` |  | jsonb | yes | 1 | - | code: 1 ref in 1 production file |
| `issue_pricing_offer` | p_user_id uuid, p_percent integer, p_minutes | TABLE(id uuid, plan_code tex | no | 2 | - | code: 2 refs in 1 production file |
| `job_lifecycle_events_no_modify` |  | trigger | no | 0 | trigger job_lifecycle_events.trg_job_lifecycle_events_no_truncate, trigger job_lifecycle_events.trg_job_lifecycle_events_no_update_delete | database only: trigger job_lifecycle_events.trg_job_lifecycle_events_no_truncate, trigger job_lifecycle_events.trg_job_lifecycle_events_no_update_delete |
| `jobs_matching_industry_filter` | p_include text[], p_exclude text[] | SETOF jobs | no | 1 | - | code: 1 ref in 1 production file |
| `jobs_role_key` | p_company text, p_title text, p_location tex | text | no | 0 | function dedupe_jobs_by_role, view definition | database only: function dedupe_jobs_by_role, view definition |
| `jobs_search_vector_update` |  | trigger | no | 0 | trigger jobs.trg_jobs_search_vector_update | database only: trigger jobs.trg_jobs_search_vector_update |
| `jobs_slug` | p_text text | text | no | 0 | function jobs_role_key | database only: function jobs_role_key |
| `jobs_without_excluded_skills` | p_excluded text[] | SETOF jobs | no | 17 | - | code: 17 refs in 1 production file |
| `list_onboarding_resume_orphans` | p_older_than interval, p_limit integer | TABLE(object_name text) | yes | 6 | - | code: 6 refs in 1 production file |
| `log_row_change` |  | trigger | yes | 0 | trigger payment_orders.trg_change_history_payment_orders, trigger subscriptions.trg_change_history_subscriptions | database only: trigger payment_orders.trg_change_history_payment_orders, trigger subscriptions.trg_change_history_subscriptions, trigger user_addon_credits.trg_change_history_user_addon_credits |
| `merge_job_by_dedupe_priority` |  | trigger | yes | 5 | - | code: tests only (5 refs) |
| `on_ingest_run_completed_refresh_worldwide` |  | trigger | yes | 2 | - | code: tests only (2 refs) |
| `outbox_ack` | p_id uuid, p_worker text, p_attempt integer | boolean | yes | 7 | - | code: 7 refs in 1 production file |
| `outbox_claim_batch` | p_topic text, p_limit integer, p_lease_secon | SETOF outbox | yes | 3 | - | code: 3 refs in 1 production file |
| `outbox_enqueue` | p_topic text, p_payload jsonb, p_max_attempt | uuid | yes | 4 | - | code: 4 refs in 1 production file |
| `outbox_fail` | p_id uuid, p_worker text, p_attempt integer, | text | yes | 4 | - | code: 4 refs in 1 production file |
| `prevent_admin_audit_log_mutation` |  | trigger | no | 0 | trigger admin_audit_log.tr_prevent_admin_audit_log_mutation | database only: trigger admin_audit_log.tr_prevent_admin_audit_log_mutation |
| `purge_operational_logs` | dry_run boolean | TABLE(table_name text, cutof | yes | 11 | pg_cron job | code: 11 refs in 1 production file |
| `purge_raw_source_snapshots` | dry_run boolean, batch_size integer | TABLE(cutoff timestamp with  | yes | 11 | - | code: 11 refs in 1 production file |
| `purge_row_change_history` | dry_run boolean | TABLE(table_name text, cutof | yes | 5 | - | code: 5 refs in 1 production file |
| `purge_soft_deleted_account_data` | retention interval | TABLE(purged_table text, pur | yes | 2 | pg_cron job | database only: pg_cron job |
| `radar_location_groups` |  | jsonb | yes | 0 | - | NOTHING USES IT |
| `raw_source_snapshots_immutable` |  | trigger | no | 0 | trigger raw_source_snapshots.raw_source_snapshots_no_update | database only: trigger raw_source_snapshots.raw_source_snapshots_no_update |
| `record_company_profile_leadership_observation` | p_observations jsonb | void | no | 7 | - | code: 7 refs in 1 production file |
| `record_company_profile_news_observation` | p_observations jsonb | void | no | 4 | - | code: 4 refs in 1 production file |
| `record_job_fetch_evidence` | p jsonb | uuid | yes | 9 | - | code: 9 refs in 4 production files |
| `record_job_lifecycle_event` | p jsonb | uuid | yes | 0 | - | name only: 2 mentions in 1 file |
| `record_job_seen_batch` | p jsonb | jsonb | yes | 0 | - | name only: 1 mention in 1 file |
| `record_job_seen_set_summary` | p jsonb | boolean | yes | 0 | - | NOTHING USES IT |
| `record_plan_usage_result` | p_user_id uuid, p_kind text, p_idempotency_k | boolean | yes | 1 | - | code: tests only (1 refs) |
| `record_raw_source_snapshot` | p_source_key text, p_source_url text, p_cont | TABLE(snapshot_id uuid, sha2 | yes | 8 | - | code: 8 refs in 4 production files |
| `refresh_skill_suggestions` |  | integer | yes | 0 | - | NOTHING USES IT |
| `refresh_worldwide_company_counts` |  | void | yes | 16 | function on_ingest_run_completed_refresh_worldwide, pg_cron job | database only: function on_ingest_run_completed_refresh_worldwide, pg_cron job |
| `refund_plan_or_addon_set` | p_user_id uuid, p_idempotency_key text, p_ki | jsonb | yes | 2 | - | code: 2 refs in 1 production file |
| `reindex_bloated_indexes` | min_size_mb integer, dry_run boolean | TABLE(schema_name name, tabl | yes | 8 | - | code: 8 refs in 1 production file |
| `release_search_alert_window` | p_alert_id uuid, p_claimed_at timestamp with | boolean | yes | 3 | - | code: 3 refs in 1 production file |
| `repair_645_run_resumable_backfill` | IN p_batch_size integer |  | no | 6 | - | code: tests only (6 refs) |
| `save_onboarding_resume_profile` | p_user_id uuid, p_storage_path text, p_parse | boolean | yes | 13 | - | code: 13 refs in 1 production file |
| `set_company_logo_hash_rejection` | p_company_id uuid, p_sha256 text, p_action t | integer | yes | 4 | - | code: tests only (4 refs) |
| `set_company_logo_review` | p_company_id uuid, p_decision text, p_reason | bigint | yes | 15 | function companies_logo_review_guard | database only: function companies_logo_review_guard |
| `touch_job_last_seen` |  | trigger | yes | 10 | trigger jobs.jobs_touch_last_seen | database only: trigger jobs.jobs_touch_last_seen |
| `touch_updated_at` |  | trigger | no | 2 | trigger applications.trg_touch_updated_at_applications, trigger candidate_profiles.trg_touch_updated_at_candidate_profiles | database only: trigger applications.trg_touch_updated_at_applications, trigger candidate_profiles.trg_touch_updated_at_candidate_profiles, trigger resumes.trg_touch_updated_at_resumes |
| `trg_email_suppressions_lowercase` |  | trigger | no | 0 | trigger email_suppressions.trg_email_suppressions_lowercase | database only: trigger email_suppressions.trg_email_suppressions_lowercase |

## 2.5 Triggers

A trigger is used by definition: it fires on writes to its table. The question here is whether anything writes that table, which is answered in 2.1.

| table | trigger | function | enabled |
| --- | --- | --- | --- |
| `admin_audit_log` | `tr_prevent_admin_audit_log_mutation` | `prevent_admin_audit_log_mutation` | O |
| `applications` | `trg_row_version_applications` | `bump_row_version` | O |
| `applications` | `trg_touch_updated_at_applications` | `touch_updated_at` | O |
| `buckets` | `enforce_bucket_name_length_trigger` | `enforce_bucket_name_length` | O |
| `buckets` | `enforce_versioning_status_transition` | `enforce_versioning_status_transition` | O |
| `buckets` | `protect_active_lifecycle_states` | `protect_active_lifecycle_states` | O |
| `buckets` | `protect_bucket_control_insert` | `protect_bucket_control_columns` | O |
| `buckets` | `protect_bucket_control_update` | `protect_bucket_control_columns` | O |
| `buckets` | `protect_bucket_control_update_role` | `enforce_bucket_lifecycle_service_role` | O |
| `buckets` | `protect_buckets_delete` | `protect_delete` | O |
| `buckets` | `wake_lifecycle_on_policy_write` | `wake_lifecycle_state` | O |
| `buckets` | `wake_lifecycle_on_versioning_enable` | `wake_lifecycle_state` | O |
| `candidate_profiles` | `trg_row_version_candidate_profiles` | `bump_row_version` | O |
| `candidate_profiles` | `trg_touch_updated_at_candidate_profiles` | `touch_updated_at` | O |
| `companies` | `companies_logo_review_guard` | `companies_logo_review_guard` | O |
| `email_suppressions` | `trg_email_suppressions_lowercase` | `trg_email_suppressions_lowercase` | O |
| `job` | `cron_job_cache_invalidate` | `job_cache_invalidate` | O |
| `job_lifecycle_events` | `trg_job_lifecycle_events_no_truncate` | `job_lifecycle_events_no_modify` | O |
| `job_lifecycle_events` | `trg_job_lifecycle_events_no_update_delete` | `job_lifecycle_events_no_modify` | O |
| `jobs` | `jobs_touch_last_seen` | `touch_job_last_seen` | O |
| `jobs` | `trg_jobs_search_vector_update` | `jobs_search_vector_update` | O |
| `objects` | `protect_objects_delete` | `protect_delete` | O |
| `objects` | `update_objects_updated_at` | `update_updated_at_column` | O |
| `payment_orders` | `trg_change_history_payment_orders` | `log_row_change` | O |
| `raw_source_snapshots` | `raw_source_snapshots_no_update` | `raw_source_snapshots_immutable` | O |
| `resumes` | `trg_row_version_resumes` | `bump_row_version` | O |
| `resumes` | `trg_touch_updated_at_resumes` | `touch_updated_at` | O |
| `subscription` | `tr_check_filters` | `subscription_check_filters` | O |
| `subscriptions` | `trg_change_history_subscriptions` | `log_row_change` | O |
| `tailored_resumes` | `trg_touch_updated_at_tailored_resumes` | `touch_updated_at` | O |
| `user_addon_credits` | `trg_change_history_user_addon_credits` | `log_row_change` | O |
| `user_preferences` | `trg_change_history_user_preferences` | `log_row_change` | O |
| `user_preferences` | `trg_row_version_user_preferences` | `bump_row_version` | O |
| `user_preferences` | `trg_touch_updated_at_user_preferences` | `touch_updated_at` | O |
