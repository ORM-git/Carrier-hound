# 04 Drift: where the migrations folder and production disagree

**Captured:** 2026-12-11T03:28:38Z (UTC) from the live database of project `szakevhxhwpeskidvtfs`, Postgres 17.6.

**This page describes production as it was at that moment.** A file in `supabase/migrations` is a claim about production, not evidence for it. If the two disagree, this page and the live catalog win, and the disagreement is logged in `04-drift.md`.

**This is the public copy.** Exact row counts for the users, billing and AI tables are withheld, and the verbatim body of the `jobs_public` view is withheld, because this repository is public. Withheld means withheld, not zero: the counts and the view body exist in the private copy of this document. Everything else here is as captured.



## The ledger does not cover the folder

`schema_migrations` holds 17 rows. The folder holds 116 files. The earliest row is
2026-11-09 09:30:50.858+00, applied by one of: ASUS, instinct-agent, postgres. The table did not exist before that date, so for older files a
missing row means "applied by hand before anyone was recording", not "never applied". That is why there are five
buckets below, not three.

- **A** absent from every migration file
- **B** Postgres-generated name for a constraint a migration declares
- **C** only in a migration with no ledger row, written after the ledger existed
- **P** only in a migration older than the ledger, so absence proves nothing
- **D** defined in a migration the ledger records as applied


- Relations: A=23, B=0, C=40, P=2, D=28
- Indexes: A=43, B=71, C=49, P=51, D=13
- Functions: A=10, B=0, C=47, P=2, D=16
- Triggers: A=16, B=0, C=11, P=1, D=6

## The divergences that have already produced a wrong answer

**`jobs_public`.** The repo's migration `20261203a_jobs_public_signed_in_salary.sql` ends its view with
`WHERE is_active = true OR status = 'active'` and gates salary on `auth.uid()` and the `is_anonymous` claim. The live
view ends with `WHERE jobs.is_active = true` and gates salary, location and currency on a `viewer` CTE that reads
`subscriptions` for the caller's paid state. Three differences, all load-bearing: the row filter, what is masked, and
what the gate depends on. Anyone who reads the migration and reports the filter is describing a view that is not
running.

**`jobs_feed_public`.** Exists in production, is a plain `SELECT ... FROM jobs WHERE is_active = true`, and appears
in no migration file and in no line of code. Something created it by hand.

**The two `created_at` indexes.** `idx_jobs_active_created_at` (10.3 MB) and `idx_jobs_created_at_all` (10.1 MB)
exist in production and in no migration file. A reader of the folder concludes there is no index on
`jobs.created_at`. There are two.



## Relations with no migration of their own (65)

| object | on | bucket | note |
| --- | --- | --- | --- |
| `_backfill_backup_20261020` | table | A | 448 KB, 5,781 rows |
| `country_iso3_map_20261202` | table | A | 24 KB, 75 rows |
| `country_name_map_20261202` | table | A | 32 KB, 88 rows |
| `job_fetch_evidence` | table | A | 107.2 MB, 299,119 rows |
| `job_lifecycle_events` | table | A | 32 KB, 0 rows |
| `job_locations` | table | A | 141.0 MB, 668,608 rows |
| `job_seen_set_summaries` | table | A | 16 KB, 0 rows |
| `job_source_snapshots` | table | A | 32 KB, 0 rows |
| `jobs_backfill_watermark` | table | A | 32 KB, 1 rows |
| `jobs_country_backfill2_20261202` | table | A | 72 KB, 319 rows |
| `jobs_country_backfill_20261202` | table | A | 112 KB, 691 rows |
| `jobs_country_backfill_snapshot` | table | A | 32 KB, 117 rows |
| `jobs_country_fix_iso3_20261202` | table | A | 32 KB, 15 rows |
| `jobs_country_name_map` | table | A | 16 KB, 54 rows |
| `jobs_seniority_backup_20261013` | table | A | 1.1 MB, 17,426 rows |
| `jobs_seniority_backup_20261014b` | table | A | 16 KB, 18 rows |
| `r21_eur_monthly_repair_backup` | table | A | 16 KB, 0 rows |
| `r21b_eur_period_repair_backup` | table | A | 32 KB, 37 rows |
| `radar_aggregate_cache` | table | A | 48 KB, 1 rows |
| `salary_backfill_20261210_undo` | table | A | 128 KB, 1,374 rows |
| `source_fetch_state` | table | A | 16 KB, 0 rows |
| `subscriptions_pro_grant_backup` | table | A | 16 KB, 0 rows |
| `jobs_feed_public` | view | A | 0 B, n/a rows |
| `admin_runtime_controls` | table | C | 16 KB, 0 rows |
| `ai_concurrency_leases` | table | C | 48 KB, 0 rows |
| `ai_global_budget_daily` | table | C | 24 KB, 9 rows |
| `ai_usage_quotas` | table | C | 48 KB, 9 rows |
| `applications` | table | C | 80 KB, 11 rows |
| `candidate_profiles` | table | C | 152 KB, 13 rows |
| `company_boards` | table | C | 272 KB, 500 rows |
| `company_logo_rejected_hashes` | table | C | 48 KB, 2 rows |
| `company_logo_reviews` | table | C | 48 KB, 2 rows |
| `company_logo_runs` | table | C | 16 KB, 0 rows |
| `company_profile_facts` | table | C | 16 KB, 0 rows |
| `company_profile_leadership` | table | C | 32 KB, 0 rows |
| `company_profile_news` | table | C | 32 KB, 0 rows |
| `company_profile_refresh_state` | table | C | 16 KB, 0 rows |
| `daily_digests` | table | C | 224 KB, 97 rows |
| `deleted_account_tombstones` | table | C | 64 KB, 10 rows |
| `error_events` | table | C | 24 KB, 0 rows |
| `inbound_replies` | table | C | 32 KB, 0 rows |
| `ingest_runs` | table | C | 5.4 MB, 1,255 rows |
| `jobs_archive` | table | C | 24 KB, 0 rows |
| `onboarding_resume_profiles` | table | C | 64 KB, 10 rows |
| `onboarding_resume_uploads` | table | C | 48 KB, 10 rows |
| `outbox` | table | C | 32 KB, 0 rows |
| `plan_usage_events` | table | C | 128 KB, 3 rows |
| `pricing_offers` | table | C | 48 KB, 14 rows |
| `profiles` | table | C | 64 KB, 42 rows |
| `promo_codes` | table | C | 48 KB, 6 rows |
| `push_subscriptions` | table | C | 32 KB, 0 rows |
| `rate_limits` | table | C | 1.1 MB, 4,345 rows |
| `recovery_642_restore48_20261116` | table | C | 304 KB, 48 rows |
| `repair_645_backfill_progress` | table | C | 64 KB, 2 rows |
| `saved_jobs` | table | C | 24 KB, 0 rows |
| `search_alert_dispatches` | table | C | 16 KB, 0 rows |
| `search_alert_windows` | table | C | 8 KB, 0 rows |
| `skill_suggestions` | table | C | 48 KB, 81 rows |
| `source_controls` | table | C | 16 KB, 0 rows |
| `tailored_resumes` | table | C | 280 KB, 15 rows |
| `web_vitals` | table | C | 9.3 MB, 35,610 rows |
| `jobs_duplicate_roles` | view | C | 0 B, n/a rows |
| `jobs_public` | view | C | 0 B, n/a rows |
| `dunning_logs` | table | P | 24 KB, 0 rows |
| `early_access_approved` | table | P | 48 KB, 2 rows |

## Indexes with no migration of their own (143)

| object | on | bucket | note |
| --- | --- | --- | --- |
| `jobs_feed_covering_idx` | jobs | A | 197.2 MB, 985 scans |
| `jobs_active_match_covering_idx` | jobs | A | 172.0 MB, 3,795 scans |
| `idx_jobs_active_category_first_seen` | jobs | A | 83.1 MB, 13,279 scans |
| `jobs_feed_order_idx` | jobs | A | 72.7 MB, 1,767 scans |
| `jobs_salary_usd_feed_idx` | jobs | A | 63.8 MB, 34 scans |
| `idx_jobs_active_remote_scope_first_seen` | jobs | A | 57.1 MB, 70 scans |
| `jobs_active_country_type_posted_idx` | jobs | A | 53.8 MB, 844 scans |
| `job_locations_pkey` | job_locations | A | 53.0 MB, 11,407,549 scans |
| `idx_jobs_active_posted_first_seen` | jobs | A | 52.7 MB, 72 scans |
| `idx_jobs_source_job_id` | jobs | A | 52.2 MB, 6,004 scans |
| `idx_jobs_active_first_seen_id` | jobs | A | 47.0 MB, 570 scans |
| `jobs_active_posted_at_id_idx` | jobs | A | 39.2 MB, 9,955 scans |
| `job_fetch_evidence_board_recent_idx` | job_fetch_evidence | A | 19.2 MB, 16 scans |
| `jobs_company_idx` | jobs | A | 12.5 MB, 105,318 scans |
| `idx_jobs_active_salary_min_first_seen` | jobs | A | 10.9 MB, 430 scans |
| `job_fetch_evidence_pkey` | job_fetch_evidence | A | 10.9 MB, 55 scans |
| `idx_jobs_active_created_at` | jobs | A | 10.3 MB, 7,178 scans |
| `idx_jobs_created_at_all` | jobs | A | 10.1 MB, 30,991 scans |
| `jobs_status_idx` | jobs | A | 9.3 MB, 27,425 scans |
| `jobs_type_country_active_idx` | jobs | A | 8.3 MB, 110 scans |
| `job_locations_country_code_idx` | job_locations | A | 7.6 MB, 0 scans |
| `jobs_skill_keys_gin` | jobs | A | 3.1 MB, 5 scans |
| `idx_jobs_active_remote_posted` | jobs | A | 2.5 MB, 102 scans |
| `jobs_part_time_match_sort_idx` | jobs | A | 744 KB, 91 scans |
| `idx_jobs_part_time_active_posted` | jobs | A | 248 KB, 222 scans |
| `jobs_country_backfill_20261202_pkey` | jobs_country_backfill_20261202 | A | 40 KB, 14 scans |
| `jobs_country_backfill2_20261202_pkey` | jobs_country_backfill2_20261202 | A | 32 KB, 0 scans |
| `r21b_eur_period_repair_backup_pkey` | r21b_eur_period_repair_backup | A | 16 KB, 37 scans |
| `country_name_map_20261202_pkey` | country_name_map_20261202 | A | 16 KB, 88 scans |
| `country_iso3_map_20261202_pkey` | country_iso3_map_20261202 | A | 16 KB, 75 scans |
| `jobs_country_fix_iso3_20261202_pkey` | jobs_country_fix_iso3_20261202 | A | 16 KB, 0 scans |
| `radar_aggregate_cache_pkey` | radar_aggregate_cache | A | 16 KB, 61 scans |
| `jobs_country_backfill_snapshot_pkey` | jobs_country_backfill_snapshot | A | 16 KB, 126 scans |
| `jobs_backfill_watermark_pkey` | jobs_backfill_watermark | A | 16 KB, 5 scans |
| `job_source_snapshots_pkey` | job_source_snapshots | A | 8 KB, 0 scans |
| `job_source_snapshots_job_source_idx` | job_source_snapshots | A | 8 KB, 1,660 scans |
| `job_source_snapshots_retention_idx` | job_source_snapshots | A | 8 KB, 2 scans |
| `r21_eur_monthly_repair_backup_pkey` | r21_eur_monthly_repair_backup | A | 8 KB, 0 scans |
| `job_lifecycle_events_pkey` | job_lifecycle_events | A | 8 KB, 0 scans |
| `job_lifecycle_events_job_idx` | job_lifecycle_events | A | 8 KB, 0 scans |
| `source_fetch_state_pkey` | source_fetch_state | A | 8 KB, 0 scans |
| `job_lifecycle_events_seen_once` | job_lifecycle_events | A | 8 KB, 3 scans |
| `job_seen_set_summaries_pkey` | job_seen_set_summaries | A | 8 KB, 0 scans |
| `idx_jobs_source_id_source_job_id_uniq` | jobs | C | 80.0 MB, 1,432,868 scans |
| `jobs_company_active_posted_idx` | jobs | C | 71.8 MB, 30,162 scans |
| `jobs_source_source_job_id_unique` | jobs | C | 61.2 MB, 1,391,427 scans |
| `jobs_active_discovered_idx` | jobs | C | 46.0 MB, 1 scans |
| `jobs_pkey` | jobs | C | 27.1 MB, 11,368,460 scans |
| `idx_jobs_active_posted_at_desc` | jobs | C | 15.3 MB, 140 scans |
| `idx_jobs_active_category` | jobs | C | 12.5 MB, 660 scans |
| `idx_jobs_active_role_category` | jobs | C | 11.1 MB, 8 scans |
| `idx_jobs_active_country` | jobs | C | 10.7 MB, 2 scans |
| `idx_jobs_active_similarity_hash_v2` | jobs | C | 10.3 MB, 61 scans |
| `idx_web_vitals_name_route_created_at` | web_vitals | C | 2.2 MB, 0 scans |
| `idx_web_vitals_created_at` | web_vitals | C | 1.4 MB, 8 scans |
| `companies_pkey` | companies | C | 1.0 MB, 4,946,188 scans |
| `idx_companies_slug_uniq` | companies | C | 1,008 KB, 183,357 scans |
| `companies_logo_queue_idx` | companies | C | 352 KB, 1,880 scans |
| `idx_companies_category` | companies | C | 280 KB, 1 scans |
| `subscriptions_user_unique` | subscriptions | C | 16 KB, 9 scans |
| `idx_subscriptions_user_id` | subscriptions | C | 16 KB, 0 scans |
| `idx_subscriptions_user_id_unique` | subscriptions | C | 16 KB, 28 scans |
| `idx_failed_events_source_event` | failed_events | C | 16 KB, 5 scans |
| `idx_failed_events_pending_retry` | failed_events | C | 16 KB, 0 scans |
| `idx_candidate_profiles_deleted_at` | candidate_profiles | C | 16 KB, 0 scans |
| `idx_applications_deleted_at` | applications | C | 16 KB, 0 scans |
| `idx_deleted_account_tombstones_user_id` | deleted_account_tombstones | C | 16 KB, 6,020 scans |
| `idx_deleted_account_tombstones_purge_due` | deleted_account_tombstones | C | 16 KB, 28 scans |
| `company_logo_rejected_hashes_active_uniq` | company_logo_rejected_hashes | C | 16 KB, 470 scans |
| `company_logo_reviews_active_uniq` | company_logo_reviews | C | 16 KB, 49,197 scans |
| `payment_orders_one_open_order_per_offer_plan` | payment_orders | C | 16 KB, 0 scans |
| `promo_codes_code_key` | promo_codes | C | 16 KB, 11 scans |
| `skill_suggestions_count_idx` | skill_suggestions | C | 16 KB, 0 scans |
| `company_profile_leadership_company_idx` | company_profile_leadership | C | 8 KB, 0 scans |
| `company_profile_leadership_identity_idx` | company_profile_leadership | C | 8 KB, 5,188 scans |
| `company_profile_news_company_idx` | company_profile_news | C | 8 KB, 5,188 scans |
| `companies_logo_hash_idx` | companies | C | 8 KB, 122 scans |
| `idx_email_suppressions_lower_email` | email_suppressions | C | 8 KB, 0 scans |
| `idx_email_suppressions_created_at` | email_suppressions | C | 8 KB, 1 scans |
| `saved_jobs_user_id_job_id_key` | saved_jobs | C | 8 KB, 11,482 scans |
| `idx_saved_jobs_user_id` | saved_jobs | C | 8 KB, 25 scans |
| `idx_resumes_deleted_at` | resumes | C | 8 KB, 26 scans |
| `payment_orders_one_promo_order_per_user` | payment_orders | C | 8 KB, 0 scans |
| `idx_push_subscriptions_user` | push_subscriptions | C | 8 KB, 0 scans |
| `idx_inbound_replies_received` | inbound_replies | C | 8 KB, 0 scans |
| `search_alert_dispatches_created_at_idx` | search_alert_dispatches | C | 8 KB, 1 scans |
| `outbox_dedupe_key_uidx` | outbox | C | 8 KB, 0 scans |
| `outbox_claim_idx` | outbox | C | 8 KB, 0 scans |
| `jobs_archive_pkey` | jobs_archive | C | 8 KB, 0 scans |
| `idx_jobs_archive_archived_at` | jobs_archive | C | 8 KB, 0 scans |
| `payment_orders_one_pending_mandate_per_user` | payment_orders | C | 8 KB, 0 scans |
| `idx_error_events_occurred_at` | error_events | C | 8 KB, 1 scans |
| `idx_jobs_title_trgm` | jobs | P | 110.6 MB, 84,435 scans |
| `jobs_apply_url_unique` | jobs | P | 96.6 MB, 52,649 scans |
| `idx_jobs_location_trgm` | jobs | P | 72.0 MB, 2,217 scans |
| `jobs_search_vector_idx` | jobs | P | 70.8 MB, 300 scans |
| `idx_jobs_company_trgm` | jobs | P | 56.3 MB, 525 scans |
| `jobs_company_id_idx` | jobs | P | 13.0 MB, 154,623 scans |
| `jobs_active_verified_idx` | jobs | P | 11.1 MB, 8,388 scans |
| `jobs_verified_status_idx` | jobs | P | 9.3 MB, 1,230 scans |
| `jobs_categories_gin_idx` | jobs | P | 2.2 MB, 0 scans |
| `idx_page_views_created_at` | page_views | P | 520 KB, 240 scans |
| `idx_rate_limits_expires_at` | rate_limits | P | 296 KB, 2 scans |
| `idx_page_views_path` | page_views | P | 288 KB, 1 scans |
| `idx_page_views_ip_hash` | page_views | P | 240 KB, 0 scans |
| `idx_page_views_user_id` | page_views | P | 136 KB, 513 scans |
| `company_boards_ats_slug_unique` | company_boards | P | 56 KB, 164,362 scans |
| `company_boards_lookup_idx` | company_boards | P | 16 KB, 0 scans |
| `applications_user_stage_idx` | applications | P | 16 KB, 0 scans |
| `applications_user_created_idx` | applications | P | 16 KB, 0 scans |
| `idx_cron_run_logs_started_at` | cron_run_logs | P | 16 KB, 13 scans |
| `idx_cron_run_logs_status` | cron_run_logs | P | 16 KB, 8 scans |
| `daily_digests_user_date_unique` | daily_digests | P | 16 KB, 0 scans |
| `idx_daily_digests_user_date` | daily_digests | P | 16 KB, 31 scans |
| `idx_daily_digests_status` | daily_digests | P | 16 KB, 0 scans |
| `idx_subscriptions_status` | subscriptions | P | 16 KB, 0 scans |
| `idx_subscriptions_provider` | subscriptions | P | 16 KB, 0 scans |
| `idx_blocked_users_email` | blocked_users | P | 16 KB, 0 scans |
| `idx_blocked_users_blocked_at` | blocked_users | P | 16 KB, 0 scans |
| `tailored_resumes_user_job_unique` | tailored_resumes | P | 16 KB, 29 scans |
| `ai_usage_quotas_user_date_op_key` | ai_usage_quotas | P | 16 KB, 27 scans |
| `idx_admin_audit_log_admin_user_created_at` | admin_audit_log | P | 16 KB, 0 scans |
| `idx_admin_audit_log_action` | admin_audit_log | P | 16 KB, 0 scans |
| `idx_admin_audit_log_created_at` | admin_audit_log | P | 16 KB, 22 scans |
| `idx_early_access_emails_created_at` | early_access_emails | P | 16 KB, 0 scans |
| `idx_gmail_send_log_sent_at` | gmail_send_log | P | 16 KB, 13 scans |
| `idx_gmail_send_log_recipient_kind` | gmail_send_log | P | 16 KB, 0 scans |
| `idx_gmail_send_log_kind_sent_at` | gmail_send_log | P | 16 KB, 5 scans |
| `idx_early_access_approved_lookup` | early_access_approved | P | 16 KB, 0 scans |
| `idx_worldwide_company_counts_slug` | worldwide_company_counts | P | 16 KB, 0 scans |
| `idx_worldwide_company_counts_active_job_count` | worldwide_company_counts | P | 16 KB, 0 scans |
| `plan_usage_user_time` | plan_usage_events | P | 16 KB, 16 scans |
| `plan_usage_events_user_kind_idempotency_unique` | plan_usage_events | P | 16 KB, 0 scans |
| `idx_plan_usage_user_kind_idempotency` | plan_usage_events | P | 16 KB, 30 scans |
| `idx_early_access_emails_status_created_at` | early_access_emails | P | 16 KB, 0 scans |
| `idx_payment_orders_mode` | payment_orders | P | 16 KB, 0 scans |
| `idx_ai_concurrency_leases_expires` | ai_concurrency_leases | P | 16 KB, 6 scans |
| `tailored_resumes_user_updated_idx` | tailored_resumes | P | 16 KB, 2 scans |
| `idx_user_addon_credits_order_id` | user_addon_credits | P | 8 KB, 21 scans |
| `idx_plan_usage_credit_id` | plan_usage_events | P | 8 KB, 0 scans |
| `idx_resumes_user_id` | resumes | P | 8 KB, 25 scans |
| `idx_dunning_logs_user_id` | dunning_logs | P | 8 KB, 14 scans |
| `addon_credits_user_expiry` | user_addon_credits | P | 8 KB, 22 scans |

## Functions with no migration of their own (59)

| object | on | bucket | note |
| --- | --- | --- | --- |
| `advanced_skill_key` |  | A |  |
| `advanced_skill_keys` |  | A |  |
| `job_lifecycle_events_no_modify` |  | A |  |
| `jobs_matching_industry_filter` |  | A |  |
| `jobs_search_vector_update` |  | A |  |
| `jobs_without_excluded_skills` |  | A |  |
| `record_job_fetch_evidence` |  | A | security definer |
| `record_job_lifecycle_event` |  | A | security definer |
| `record_job_seen_batch` |  | A | security definer |
| `record_job_seen_set_summary` |  | A | security definer |
| `ai_concurrency_acquire` |  | C | security definer |
| `ai_concurrency_release` |  | C | security definer |
| `ai_global_budget_reserve` |  | C | security definer |
| `ai_global_budget_settle` |  | C | security definer |
| `archive_expired_jobs` |  | C | security definer |
| `bump_row_version` |  | C |  |
| `check_rate_limit` |  | C | security definer |
| `claim_company_logo_batch` |  | C |  |
| `claim_search_alert_window` |  | C | security definer |
| `cleanup_expired_rate_limits` |  | C | security definer |
| `companies_logo_review_guard` |  | C | security definer |
| `company_logo_blocked` |  | C | security definer |
| `company_logo_coverage` |  | C |  |
| `company_logo_eligible` |  | C |  |
| `company_logo_hash_rejected` |  | C | security definer |
| `company_profile_fact_allowlists` |  | C |  |
| `consume_addon_set` |  | C | security definer |
| `consume_plan_set` |  | C | security definer |
| `consume_user_set` |  | C | security definer |
| `db_health_snapshot` |  | C | security definer |
| `dedupe_jobs_by_role` |  | C | security definer |
| `enqueue_company_logos` |  | C |  |
| `get_pricing_offer` |  | C |  |
| `ingest_db_connection_usage` |  | C | security definer |
| `issue_pricing_offer` |  | C |  |
| `jobs_role_key` |  | C |  |
| `jobs_slug` |  | C |  |
| `list_onboarding_resume_orphans` |  | C | security definer |
| `merge_job_by_dedupe_priority` |  | C | security definer |
| `outbox_ack` |  | C | security definer |
| `outbox_claim_batch` |  | C | security definer |
| `outbox_enqueue` |  | C | security definer |
| `outbox_fail` |  | C | security definer |
| `purge_soft_deleted_account_data` |  | C | security definer |
| `record_company_profile_leadership_observation` |  | C |  |
| `record_company_profile_news_observation` |  | C |  |
| `record_plan_usage_result` |  | C | security definer |
| `refresh_skill_suggestions` |  | C | security definer |
| `refund_plan_or_addon_set` |  | C | security definer |
| `reindex_bloated_indexes` |  | C | security definer |
| `release_search_alert_window` |  | C | security definer |
| `repair_645_run_resumable_backfill` |  | C |  |
| `save_onboarding_resume_profile` |  | C | security definer |
| `set_company_logo_hash_rejection` |  | C | security definer |
| `set_company_logo_review` |  | C | security definer |
| `touch_job_last_seen` |  | C | security definer |
| `touch_updated_at` |  | C |  |
| `on_ingest_run_completed_refresh_worldwide` |  | P | security definer |
| `prevent_admin_audit_log_mutation` |  | P |  |

## Triggers with no migration of their own (28)

| object | on | bucket | note |
| --- | --- | --- | --- |
| `cron_job_cache_invalidate` | job | A |  |
| `trg_job_lifecycle_events_no_truncate` | job_lifecycle_events | A |  |
| `trg_job_lifecycle_events_no_update_delete` | job_lifecycle_events | A |  |
| `trg_jobs_search_vector_update` | jobs | A |  |
| `tr_check_filters` | subscription | A |  |
| `enforce_bucket_name_length_trigger` | buckets | A |  |
| `enforce_versioning_status_transition` | buckets | A |  |
| `protect_active_lifecycle_states` | buckets | A |  |
| `protect_bucket_control_insert` | buckets | A |  |
| `protect_bucket_control_update` | buckets | A |  |
| `protect_bucket_control_update_role` | buckets | A |  |
| `protect_buckets_delete` | buckets | A |  |
| `wake_lifecycle_on_policy_write` | buckets | A |  |
| `wake_lifecycle_on_versioning_enable` | buckets | A |  |
| `protect_objects_delete` | objects | A |  |
| `update_objects_updated_at` | objects | A |  |
| `trg_row_version_applications` | applications | C |  |
| `trg_touch_updated_at_applications` | applications | C |  |
| `trg_row_version_candidate_profiles` | candidate_profiles | C |  |
| `trg_touch_updated_at_candidate_profiles` | candidate_profiles | C |  |
| `companies_logo_review_guard` | companies | C |  |
| `jobs_touch_last_seen` | jobs | C |  |
| `trg_row_version_resumes` | resumes | C |  |
| `trg_touch_updated_at_resumes` | resumes | C |  |
| `trg_touch_updated_at_tailored_resumes` | tailored_resumes | C |  |
| `trg_row_version_user_preferences` | user_preferences | C |  |
| `trg_touch_updated_at_user_preferences` | user_preferences | C |  |
| `tr_prevent_admin_audit_log_mutation` | admin_audit_log | P |  |

## What this means in practice

Bucket C is the dangerous one: an object that exists in production, is described only in a file the ledger does not
record, and would be created or overwritten the first time someone replays the folder on a fresh database. Bucket A
is worse in a different way: nothing in the folder describes the object at all, so a replay produces a database
missing it entirely.

The fix is not to delete files. It is to stop treating the folder as the description of production, and to reconcile
the two deliberately, one object at a time, from this list.

