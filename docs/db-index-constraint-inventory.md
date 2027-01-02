# Database Index & Constraint Inventory (Database sheet: Index & Constraint Inventory)

This document provides a machine-checked inventory and architectural reference of all custom indexes, primary keys, foreign keys, unique constraints, and check constraints declared across CareerMonke's Supabase migrations (`supabase/migrations/*.sql`). Guarded offline by `scripts/test-index-constraint-inventory.ts`.

---

## 1. Architectural Rules for Database Indexes

1. **Immutable Predicates on Partial Indexes**:
   - PostgreSQL requires functions in index predicates to be `IMMUTABLE` (`ERROR 42P17: functions in index predicate must be marked IMMUTABLE`).
   - Volatile functions like `NOW()` or `CURRENT_TIMESTAMP` must never appear in `WHERE` clauses of index definitions. Time-based windowing is handled via active state flags (e.g., `WHERE is_active = true AND status = 'active'`).

2. **Covering Indexes (`INCLUDE` Clause)**:
   - Covering indexes (e.g., `jobs_active_list_covering_idx` in `20261106n`) include payload columns in leaf pages without adding them to the btree search key, allowing index-only scans for high-throughput public endpoints (`/jobs`).

3. **Composite Index Ordering**:
   - Multi-column indexes follow equality-first, range/sort-second ordering. For keyset pagination, sort columns are indexed in descending order matching PostgREST queries: `(first_seen_at DESC, id DESC)`.

4. **Trigram & Text Search**:
   - Full-text search leverages GIN indexes over `search_vector` (`tsvector`) or `gin_trgm_ops` on `title`, `company`, and `location` using the `pg_trgm` extension.

---

## 2. Custom Index Inventory (197 Unique Indexes)

| Table | Index Name | Type | Key Columns | Covering (`INCLUDE`) / Predicate | Owning Migration |
|---|---|---|---|---|---|
| `jobs` | `jobs_active_discovered_idx` | btree | `discovered_at DESC, id DESC` | WHERE is_active = true AND status = 'active' | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_search_vector_idx` | gin | `search_vector` | - | `20261001_filter_upgrades.sql` |
| `jobs` | `idx_jobs_title_trgm` | gin | `title gin_trgm_ops` | - | `20261001_filter_upgrades.sql` |
| `jobs` | `idx_jobs_company_trgm` | gin | `company gin_trgm_ops` | - | `20261001_filter_upgrades.sql` |
| `jobs` | `idx_jobs_location_trgm` | gin | `location gin_trgm_ops` | - | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_categories_gin_idx` | gin | `categories` | - | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_salary_min_idx` | btree | `salary_min` | WHERE status = 'active' | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_seniority_idx` | btree | `seniority` | WHERE status = 'active' | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_country_code_idx` | btree | `country_code` | WHERE status = 'active' | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_remote_scope_idx` | btree | `remote_scope` | WHERE status = 'active' | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_source_source_job_id_unique` | unique btree | `source, source_job_id` | WHERE source IS NOT NULL AND source_job_id IS NOT NULL | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_apply_url_unique` | unique btree | `apply_url` | WHERE apply_url IS NOT NULL | `20261001_ingestion_pipeline.sql` |
| `jobs` | `jobs_is_active_idx` | btree | `is_active` | - | `20261001_ingestion_pipeline.sql` |
| `jobs` | `jobs_last_seen_at_idx` | btree | `last_seen_at` | - | `20261001_ingestion_pipeline.sql` |
| `jobs` | `jobs_active_last_seen_at_id_idx` | btree | `last_seen_at ASC NULLS FIRST, id ASC` | WHERE is_active | `20261230e_jobs_last_seen_at_expiry_index.sql` |
| `jobs` | `jobs_active_stated_years_feed_idx` | btree | `country_code, posted_at DESC NULLS LAST, id DESC` | WHERE is_active = true AND status = 'active' AND (experience_years_min IS NOT NULL OR experience_years_max IS NOT NULL) | `20270102g_jobs_stated_years_feed_idx.sql` |
| `jobs` | `jobs_active_unstated_years_feed_idx` | btree | `country_code, posted_at DESC NULLS LAST, id DESC` | WHERE is_active = true AND status = 'active' AND experience_years_min IS NULL AND experience_years_max IS NULL | `20270102i_jobs_unstated_years_feed_idx.sql` |
| `jobs` | `jobs_posted_at_idx` | btree | `posted_at` | - | `20261001_ingestion_pipeline.sql` |
| `jobs` | `jobs_active_verified_idx` | btree | `country_code, seniority, job_type` | WHERE is_active = true AND status = 'active' | `20261001_phase1_storage_optimization.sql` |
| `jobs` | `jobs_company_id_idx` | btree | `company_id` | WHERE is_active = true | `20261001_phase1_storage_optimization.sql` |
| `jobs` | `jobs_verified_status_idx` | btree | `verified, is_active` | - | `20261001_phase1_storage_optimization.sql` |
| `company_boards` | `company_boards_lookup_idx` | btree | `ats_type, enabled` | WHERE enabled = true | `20261001_phase1_storage_optimization.sql` |
| `applications` | `applications_user_stage_idx` | btree | `user_id, stage` | - | `20261008_phase1_candidate_and_tracker.sql` |
| `applications` | `applications_user_created_idx` | btree | `user_id, created_at desc` | - | `20261008_phase1_candidate_and_tracker.sql` |
| `cron_run_logs` | `idx_cron_run_logs_started_at` | btree | `started_at DESC` | - | `20261008_phase2_daily_digest_cron.sql` |
| `cron_run_logs` | `idx_cron_run_logs_status` | btree | `status` | - | `20261008_phase2_daily_digest_cron.sql` |
| `daily_digests` | `idx_daily_digests_user_date` | btree | `user_id, digest_date DESC` | - | `20261008_phase2_daily_digest_cron.sql` |
| `daily_digests` | `idx_daily_digests_status` | btree | `status` | - | `20261008_phase2_daily_digest_cron.sql` |
| `subscriptions` | `idx_subscriptions_user_id` | btree | `user_id` | - | `20261008_phase3_subscriptions_and_billing.sql` |
| `subscriptions` | `idx_subscriptions_status` | btree | `status` | - | `20261008_phase3_subscriptions_and_billing.sql` |
| `subscriptions` | `idx_subscriptions_provider` | btree | `provider, subscription_id` | - | `20261008_phase3_subscriptions_and_billing.sql` |
| `dunning_logs` | `idx_dunning_logs_user_id` | btree | `user_id` | - | `20261008_phase3_subscriptions_and_billing.sql` |
| `tailored_resumes` | `tailored_resumes_user_job_idx` | btree | `user_id, job_id` | - | `20261010_tailored_resumes.sql` |
| `tailored_resumes` | `tailored_resumes_user_updated_idx` | btree | `user_id, updated_at DESC` | - | `20261010_tailored_resumes.sql` |
| `page_views` | `idx_page_views_path` | btree | `path` | - | `20261011_admin_page_views_and_blocked_users.sql` |
| `page_views` | `idx_page_views_created_at` | btree | `created_at DESC` | - | `20261011_admin_page_views_and_blocked_users.sql` |
| `page_views` | `idx_page_views_user_id` | btree | `user_id` | - | `20261011_admin_page_views_and_blocked_users.sql` |
| `page_views` | `idx_page_views_ip_hash` | btree | `ip_hash` | - | `20261011_admin_page_views_and_blocked_users.sql` |
| `blocked_users` | `idx_blocked_users_email` | btree | `email` | - | `20261011_admin_page_views_and_blocked_users.sql` |
| `blocked_users` | `idx_blocked_users_blocked_at` | btree | `blocked_at DESC` | - | `20261011_admin_page_views_and_blocked_users.sql` |
| `ai_usage_quotas` | `ai_usage_quotas_user_date_idx` | btree | `user_id, period_date` | - | `20261011_ai_usage_quotas.sql` |
| `ai_usage_quotas` | `ai_usage_quotas_user_idx` | btree | `user_id` | - | `20261011_ai_usage_quotas.sql` |
| `admin_audit_log` | `idx_admin_audit_log_created_at` | btree | `created_at DESC` | - | `20261020_admin_audit_log.sql` |
| `admin_audit_log` | `idx_admin_audit_log_admin_user_created_at` | btree | `admin_user_id, created_at DESC` | - | `20261020_admin_audit_log.sql` |
| `admin_audit_log` | `idx_admin_audit_log_action` | btree | `action` | - | `20261020_admin_audit_log.sql` |
| `rate_limits` | `idx_rate_limits_expires_at` | btree | `expires_at` | - | `20261020_rate_limits.sql` |
| `company_token_registry` | `company_token_registry_ats_active_idx` | btree | `ats, is_active` | WHERE is_active = true | `20261028_ats_board_ingestion.sql` |
| `early_access_emails` | `idx_early_access_emails_created_at` | btree | `created_at DESC` | - | `20261029_early_access_emails.sql` |
| `gmail_send_log` | `idx_gmail_send_log_sent_at` | btree | `sent_at DESC` | - | `20261029_early_access_emails.sql` |
| `gmail_send_log` | `idx_gmail_send_log_recipient_kind` | btree | `recipient_email, kind` | - | `20261029_early_access_emails.sql` |
| `gmail_send_log` | `idx_gmail_send_log_kind_sent_at` | btree | `kind, sent_at DESC` | - | `20261029_early_access_emails.sql` |
| `early_access_approved` | `idx_early_access_approved_lookup` | btree | `email` | WHERE approved = TRUE | `20261030_early_access_approved.sql` |
| `saved_jobs` | `idx_saved_jobs_user_id` | btree | `user_id` | - | `20261031_account_delete_and_private_resumes.sql` |
| `resumes` | `idx_resumes_user_id` | btree | `user_id` | - | `20261031_account_delete_and_private_resumes.sql` |
| `worldwide_company_counts` | `idx_worldwide_company_counts_slug` | btree | `slug` | - | `20261101_lock_scraper_metadata.sql` |
| `worldwide_company_counts` | `idx_worldwide_company_counts_active_job_count` | btree | `active_job_count DESC` | - | `20261101_lock_scraper_metadata.sql` |
| `user_addon_credits` | `addon_credits_user_expiry` | btree | `user_id, expires_at` | - | `20261103_plans_addons_usage.sql` |
| `plan_usage_events` | `plan_usage_user_time` | btree | `user_id, created_at` | - | `20261103_plans_addons_usage.sql` |
| `user_addon_credits` | `idx_user_addon_credits_order_id` | btree | `order_id` | WHERE order_id is not null | `20261103c_fulfil_payment_fn.sql` |
| `plan_usage_events` | `idx_plan_usage_credit_id` | btree | `credit_id` | WHERE credit_id is not null | `20261103d_consume_atomic_fn.sql` |
| `subscriptions` | `idx_subscriptions_user_id_unique` | unique btree | `user_id` | - | `20261103f_subscriptions_unique_user.sql` |
| `plan_usage_events` | `idx_plan_usage_user_kind_idempotency` | btree | `user_id, kind, idempotency_key` | - | `20261103h_ai_idempotency_scoped.sql` |
| `early_access_emails` | `idx_early_access_emails_status_created_at` | btree | `status, created_at DESC` | - | `20261104_early_access_approval_fields.sql` |
| `ai_concurrency_leases` | `idx_ai_concurrency_leases_expires` | btree | `expires_at` | - | `20261104a_global_ai_budget.sql` |
| `payment_orders` | `idx_payment_orders_mode` | btree | `mode` | - | `20261104b_payment_order_mode_isolation.sql` |
| `payment_orders` | `payment_orders_one_open_order_per_offer_plan` | unique btree | `user_id, offer_id, plan_code` | WHERE offer_id IS NOT NULL AND status IN ('created', 'paid') | `20270102h_billing_as_live.sql` |
| `payment_orders` | `payment_orders_one_wheel_order_per_user` | unique btree | `user_id` | WHERE status = 'paid' AND offer_id IS NOT NULL AND promo_code_id IS NULL | `20270102h_billing_as_live.sql` |
| `failed_events` | `idx_failed_events_source_event` | btree | `source, event_id` | - | `20261105a_failed_events.sql` |
| `failed_events` | `idx_failed_events_pending_retry` | btree | `status, next_retry_at` | WHERE status = 'pending' | `20261105a_failed_events.sql` |
| `email_suppressions` | `idx_email_suppressions_lower_email` | btree | `lower(email)` | - | `20261105b_email_suppressions.sql` |
| `email_suppressions` | `idx_email_suppressions_created_at` | btree | `created_at desc` | - | `20261105b_email_suppressions.sql` |
| `web_vitals` | `idx_web_vitals_name_route_created_at` | btree | `name, route, created_at desc` | - | `20261105b_web_vitals.sql` |
| `web_vitals` | `idx_web_vitals_created_at` | btree | `created_at desc` | - | `20261105b_web_vitals.sql` |
| `row_change_history` | `idx_row_change_history_table_row` | btree | `table_name, row_id, changed_at desc` | - | `20261106c_change_history_triggers.sql` |
| `row_change_history` | `idx_row_change_history_changed_at` | btree | `changed_at desc` | - | `20261106c_change_history_triggers.sql` |
| `matview_refresh_log` | `idx_matview_refresh_log_name_time` | btree | `matview_name, refreshed_at desc` | - | `20261106d_matview_refresh_log.sql` |
| `funnel_events` | `idx_funnel_events_event_created_at` | btree | `event, created_at desc` | - | `20261106e_funnel_events.sql` |
| `funnel_events` | `idx_funnel_events_created_at` | btree | `created_at desc` | - | `20261106e_funnel_events.sql` |
| `funnel_events` | `idx_funnel_events_user_id` | btree | `user_id, created_at desc` | - | `20261106e_funnel_events.sql` |
| `funnel_events` | `idx_funnel_events_anonymous_id` | btree | `anonymous_id, created_at desc` | - | `20261106e_funnel_events.sql` |
| `funnel_events` | `funnel_events_one_per_payment` | unique btree | `coalesce(metadata ->> 'payment_id', metadata ->> 'order_id')` | WHERE event = 'payment_completed' | `20270102e_funnel_events_payment_completed.sql` |
| `candidate_profiles` | `idx_candidate_profiles_deleted_at` | btree | `deleted_at` | WHERE deleted_at IS NOT NULL | `20261106h_soft_delete_tombstones.sql` |
| `resumes` | `idx_resumes_deleted_at` | btree | `deleted_at` | WHERE deleted_at IS NOT NULL | `20261106h_soft_delete_tombstones.sql` |
| `applications` | `idx_applications_deleted_at` | btree | `deleted_at` | WHERE deleted_at IS NOT NULL | `20261106h_soft_delete_tombstones.sql` |
| `job_applications` | `idx_job_applications_deleted_at` | btree | `deleted_at` | WHERE deleted_at IS NOT NULL | `20261106h_soft_delete_tombstones.sql` |
| `deleted_account_tombstones` | `idx_deleted_account_tombstones_user_id` | unique btree | `user_id` | - | `20261106h_soft_delete_tombstones.sql` |
| `deleted_account_tombstones` | `idx_deleted_account_tombstones_purge_due` | btree | `hard_delete_after` | WHERE purged_at IS NULL | `20261106h_soft_delete_tombstones.sql` |
| `push_subscriptions` | `idx_push_subscriptions_user` | btree | `user_id` | WHERE revoked_at is null | `20261106i_push_subscriptions.sql` |
| `inbound_replies` | `idx_inbound_replies_received` | btree | `received_at desc` | - | `20261106j_inbound_replies.sql` |
| `jobs` | `jobs_title_trgm_idx` | gin | `title gin_trgm_ops` | - | `20261106k_autocomplete_pg_trgm.sql` |
| `jobs_archive` | `idx_jobs_archive_archived_at` | btree | `archived_at` | - | `20261106l_job_archival.sql` |
| `jobs` | `jobs_active_list_covering_idx` | btree | `first_seen_at DESC, id DESC` | INCLUDE (is_active, title, company, location, remote, remote_scope, job_type, salary_text, last_seen_at, posted_at, category, country, country_code, apply_url) WHERE status = 'active' | `20261106n_covering_index_jobs_list.sql` |
| `jobs` | `jobs_role_key_active_idx` | btree | `public.jobs_role_key(company, title, location)` | WHERE is_active IS TRUE | `20261107a_jobs_role_dedupe.sql` |
| `search_alert_dispatches` | `search_alert_dispatches_created_at_idx` | btree | `created_at` | - | `20261107b_search_alert_dispatches.sql` |
| `outbox` | `outbox_dedupe_key_uidx` | unique btree | `dedupe_key` | WHERE dedupe_key IS NOT NULL | `20261107c_outbox_queue.sql` |
| `outbox` | `outbox_claim_idx` | btree | `topic, available_at` | WHERE status IN ('pending', 'processing') | `20261107c_outbox_queue.sql` |

---

### 2b. Indexes the migrations create that this document did not list

Read in the other direction on 2 Jan 2027: every `CREATE INDEX` in `supabase/migrations` that no later migration drops, and that the inventory above never named. The guard fails when one of these is missing, so this section cannot silently fall behind again. Columns that only the migration's own DDL settles (key columns, and a predicate the parser could not read) are left as `-`; the owning migration is named so the definition can be read there.

Two shapes this section's own reading had to settle. DDL a `DO` block executes is read from the block body, both as plain statements and as the strings it `EXECUTE`s - ten statements in the migrations are written that way, and reading the file as flat text gave them a garbled table and predicate. An index that a `UNIQUE` rule on a table makes has no `CREATE INDEX` statement at all, so no parser here sees it; those are known exceptions, listed by their constraint name in section 3 rather than here.

| Table | Index Name | Type | Key Columns | Covering (`INCLUDE`) / Predicate | Owning Migration |
|---|---|---|---|---|---|
| `ai_generations` | `idx_ai_generations_feature_created` | btree | - | - | `20261116b_ten_million_system_design_schema.sql` |
| `ai_generations` | `idx_ai_generations_user_created` | btree | - | - | `20261116b_ten_million_system_design_schema.sql` |
| `category_rewrite_runs` | `category_rewrite_runs_started_at_idx` | btree | - | - | `20261213a_category_rewrite_runs.sql` |
| `companies` | `companies_logo_hash_idx` | btree | - | logo_hash IS NOT NULL | `20261122_company_logo_contract.sql` |
| `companies` | `companies_logo_queue_idx` | btree | - | - | `20261122_company_logo_contract.sql` |
| `companies` | `idx_companies_canonical_domain` | btree | - | canonical_domain IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `companies` | `idx_companies_category` | btree | - | category IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `companies` | `idx_companies_slug_uniq` | btree | - | - | `20261116b_ten_million_system_design_schema.sql` |
| `company_logo_rejected_hashes` | `company_logo_rejected_hashes_active_uniq` | btree | - | cleared_at IS NULL | `20261123_company_logo_review_state.sql` |
| `company_logo_reviews` | `company_logo_reviews_active_uniq` | btree | - | cleared_at IS NULL | `20261123_company_logo_review_state.sql` |
| `company_profile_leadership` | `company_profile_leadership_company_idx` | btree | - | - | `20261122a_company_profile_data.sql` |
| `company_profile_leadership` | `company_profile_leadership_identity_idx` | btree | - | - | `20261122a_company_profile_data.sql` |
| `company_profile_news` | `company_profile_news_company_idx` | btree | - | - | `20261122a_company_profile_data.sql` |
| `consent_logs` | `idx_consent_logs_created_at` | btree | - | - | `20261116b_ten_million_system_design_schema.sql` |
| `consent_logs` | `idx_consent_logs_session_id` | btree | - | session_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `consent_logs` | `idx_consent_logs_user_id` | btree | - | - | `20261116b_ten_million_system_design_schema.sql` |
| `error_events` | `idx_error_events_occurred_at` | btree | - | - | `20261121a_error_events.sql` |
| `index_maintenance_log` | `idx_index_maintenance_log_index_name` | btree | - | - | `20261228a_index_maintenance_log.sql` |
| `ingest_runs` | `ingest_runs_finished_completed_idx` | btree | - | status in (' ', ' ') | `20261227e_ingest_runs_finished_at_index.sql` |
| `job_descriptions` | `idx_job_descriptions_posting_id` | btree | - | posting_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `job_enrichment` | `job_enrichment_open_idx` | btree | - | status in (' ',' ') | `20261230c_undeclared_tables.sql` |
| `job_enrichment` | `job_enrichment_updated_idx` | btree | - | - | `20261230c_undeclared_tables.sql` |
| `job_fetch_evidence` | `job_fetch_evidence_board_recent_idx` | btree | - | - | `20261222a_job_fetch_evidence.sql` |
| `job_field_provenance` | `job_field_provenance_group_idx` | btree | - | - | `20261230c_undeclared_tables.sql` |
| `job_field_provenance` | `job_field_provenance_job_idx` | btree | - | - | `20261230c_undeclared_tables.sql` |
| `job_function_pill_map` | `job_function_pill_map_cat_idx` | btree | - | - | `20261220b_job_function_pill_map.sql` |
| `job_function_tags` | `job_function_tags_cat_idx` | btree | - | - | `20261224f_job_function_tags.sql` |
| `job_function_tags` | `job_function_tags_cat_sec_idx` | btree | - | - | `20261224f_job_function_tags.sql` |
| `job_function_tags` | `job_function_tags_category_feed_idx` | btree | - | - | `20261229g_job_function_tags_many_per_job.sql` |
| `job_function_tags` | `job_function_tags_feed_idx` | btree | - | - | `20261229g_job_function_tags_many_per_job.sql` |
| `job_function_tags` | `job_function_tags_one_per_function` | btree | - | - | `20261229g_job_function_tags_many_per_job.sql` |
| `job_function_tags` | `job_function_tags_pill_feed_idx` | btree | - | pill IS NOT NULL | `20261229g_job_function_tags_many_per_job.sql` |
| `job_function_tags` | `job_function_tags_pill_idx` | btree | - | pill IS NOT NULL | `20261224f_job_function_tags.sql` |
| `job_function_tags` | `job_function_tags_section_feed_idx` | btree | - | - | `20261229g_job_function_tags_many_per_job.sql` |
| `job_function_tags` | `job_function_tags_verified_feed_idx` | btree | - | - | `20261229g_job_function_tags_many_per_job.sql` |
| `job_function_title_map` | `job_function_title_map_cat_idx` | btree | - | - | `20261220a_job_function_tables_capture.sql` |
| `job_locations` | `job_locations_country_code_idx` | btree | - | country_code is not null | `20261230c_undeclared_tables.sql` |
| `job_pool` | `idx_job_pool_location_trgm` | gin | - | - | `20261230h_job_pool_location_trgm.sql` |
| `job_pool` | `job_pool_no_city_posted_idx` | btree | - | place_key IS NULL | `20261225d_jobs_pool_projection.sql` |
| `job_pool` | `job_pool_place_posted_idx` | btree | - | - | `20261225d_jobs_pool_projection.sql` |
| `job_postings` | `idx_job_postings_active_company` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `job_postings` | `idx_job_postings_active_country` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `job_postings` | `idx_job_postings_active_dedupe_hash` | btree | - | is_active = TRUE AND dedupe_hash IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `job_postings` | `idx_job_postings_active_feed` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `job_postings` | `idx_job_postings_source_id_external_id_uniq` | btree | - | source_id IS NOT NULL AND external_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `job_postings` | `idx_job_postings_top_keywords_gin` | gin | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `job_reader_priority` | `job_reader_priority_score_idx` | btree | - | - | `20261228e_job_reader_priority.sql` |
| `jobs` | `idx_jobs_active_cat_srctype_id` | btree | - | (is_active AND (status = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_active_category` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_category_country_posted_at` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_category_posted_at` | btree | - | ((status = ' '::text) AND (is_active = true)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_active_country` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_country_category` | btree | - | (is_active and status = ' ') | `20261212d_jobs_category_index.sql` |
| `jobs` | `idx_jobs_active_country_id` | btree | - | (is_active AND (status = ' '::text) AND ((source_type IS NULL) OR (source_type <> ' '::text))) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_active_is_remote` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_posted_at_desc` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_posted_id_live_view` | btree | - | is_active | `20261216e_jobs_active_posted_id_live_view_index.sql` |
| `jobs` | `idx_jobs_active_remote_posted` | btree | - | ((is_active = true) AND (status = ' '::text) AND (remote = true)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_active_role_category` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_role_category_posted_at` | btree | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_active_similarity_hash_v2` | btree | - | is_active = TRUE | `20261116e_repair_642_concurrent_indexes.sql` |
| `jobs` | `idx_jobs_cat_country_feed` | btree | - | (is_active AND (status = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_country_posted_id` | btree | - | (is_active AND (status = ' '::text) AND ((source_type IS NULL) OR (source_type <> ' '::text))) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_created_at_all` | btree | - | - | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_part_time_active_posted` | btree | - | ((is_active = true) AND (status = ' '::text) AND (job_type = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_source_id_source_job_id_uniq` | btree | - | source_id IS NOT NULL AND source_job_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_source_id_source_job_id_uniq_all` | btree | - | - | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_source_job_id` | btree | - | - | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_source_registry_id` | btree | - | source_registry_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_source_vendor_source_job_id_uniq` | btree | - | source IS NOT NULL AND source_job_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `idx_jobs_title_trgm_active` | gin | - | (is_active AND (status = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `idx_jobs_top_keywords_gin` | gin | - | is_active = TRUE | `20261116b_ten_million_system_design_schema.sql` |
| `jobs` | `jobs_active_category_feed_idx` | btree | - | (is_active AND (job_function_category IS NOT NULL)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_country_jobtype_lower_idx` | btree | - | (is_active AND (status = ' '::text) AND ((source_type IS NULL) OR (source_type <> ' '::text))) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_country_jobtype_posted_idx` | btree | - | ((is_active = true) AND (status = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_country_type_posted_idx` | btree | - | ((status = ' '::text) AND (is_active = true) AND ((source_type IS NULL) OR (source_type <> ' '::text))) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_facet_covering_idx` | btree | - | is_active | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_match_covering_idx` | btree | - | ((is_active = true) AND (status = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_posted_at_id_idx` | btree | - | ((is_active = true) AND (status = ' '::text)) | `20261224c_jobs_active_posted_at_id_idx_baseline.sql` |
| `jobs` | `jobs_active_section_feed_idx` | btree | - | (is_active AND (job_function_section IS NOT NULL)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_active_title_key_category_idx` | btree | - | (is_active AND (job_function_category IS NOT NULL)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_city_active_idx` | btree | - | ((city IS NOT NULL) AND is_active) | `20261216d_jobs_city_active_index.sql` |
| `jobs` | `jobs_company_active_posted_idx` | btree | - | is_active = true AND status = ' ' | `20261122a_company_profile_data.sql` |
| `jobs` | `jobs_expired_at_idx` | btree | - | expired_at is not null | `20261225c_jobs_expiry_stamp.sql` |
| `jobs` | `jobs_expiry_predicate_idx` | btree | - | is_active | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_feed_covering_idx` | btree | - | ((is_active = true) AND (status = ' '::text)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_feed_order_idx` | btree | - | (status = ' '::text) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_job_function_facets_idx` | btree | - | (is_active AND (job_function_category IS NOT NULL)) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `jobs` | `jobs_radar_location_groups_idx` | btree | - | is_active = true and status = ' ' and (source_type is null or source_type <> ' ') | `20261227r_jobs_radar_location_groups_idx.sql` |
| `jobs` | `jobs_type_country_active_idx` | btree | - | (status = ' '::text) | `20261229e_jobs_indexes_missing_from_repo.sql` |
| `payment_orders` | `payment_orders_one_pending_mandate_per_user` | btree | - | status = ' ' AND left(provider_order_id, 4) = ' ' | `20261120c_payment_orders_one_pending_mandate.sql` |
| `payment_orders` | `payment_orders_one_promo_order_per_user` | btree | - | promo_code_id IS NOT NULL AND status IN (' ', ' ') | `20261207c_promo_codes.sql` |
| `payment_orders` | `payment_orders_provider_payment_id_key` | btree | - | provider_payment_id IS NOT NULL | `20261210a_payment_orders_provider_payment_id.sql` |
| `raw_source_snapshots` | `raw_source_snapshots_identity` | btree | - | - | `20261130a_raw_source_snapshots.sql` |
| `raw_source_snapshots` | `raw_source_snapshots_retention` | btree | - | - | `20261130a_raw_source_snapshots.sql` |
| `raw_source_snapshots` | `raw_source_snapshots_source_fetched` | btree | - | - | `20261130a_raw_source_snapshots.sql` |
| `saved_jobs` | `idx_saved_jobs_job_posting_id` | btree | - | job_posting_id IS NOT NULL | `20261116b_ten_million_system_design_schema.sql` |
| `skill_suggestions` | `skill_suggestions_count_idx` | btree | - | - | `20261207d_skill_suggestions.sql` |
| `user_age_attestations` | `idx_user_age_attestations_user_id` | btree | - | - | `20261116b_ten_million_system_design_schema.sql` |
| `user_events` | `idx_user_events_type_created` | btree | - | - | `20261202a_user_events.sql` |
| `user_events` | `idx_user_events_user_created` | btree | - | - | `20261202a_user_events.sql` |

## 3. Named Constraints Inventory (16 Constraints)

| Table | Constraint Name | Type | Definition / Enforced Expression | Owning Migration |
|---|---|---|---|---|
| `jobs` | `jobs_period_check` | CHECK | `period IS NULL OR period IN ('year', 'month', 'hour')` | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_seniority_check` | CHECK | `seniority IN ('entry', 'mid', 'senior', 'staff', 'lead', 'director', 'unknown')` | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_remote_eligibility_check` | CHECK | `remote_eligibility IN ('worldwide', 'country_restricted', 'unknown')` | `20261001_filter_upgrades.sql` |
| `jobs` | `jobs_job_type_check` | CHECK | `job_type IN ('job', 'internship', 'full-time', 'part-time', 'contract', 'other')` | `20261001_ingestion_pipeline.sql` |
| `jobs` | `jobs_source_source_job_id_key` | UNIQUE | `source, source_job_id` | `20261001_ingestion_pipeline.sql` |
| `company_boards` | `company_boards_ats_slug_unique` | UNIQUE | `ats_type, slug` | `20261001_phase1_storage_optimization.sql` |
| `daily_digests` | `daily_digests_user_date_unique` | UNIQUE | `user_id, digest_date` | `20261008_phase2_daily_digest_cron.sql` |
| `subscriptions` | `subscriptions_user_unique` | UNIQUE | `user_id` | `20261008_phase3_subscriptions_and_billing.sql` |
| `tailored_resumes` | `tailored_resumes_user_job_unique` | UNIQUE | `user_id, job_id` | `20261010_tailored_resumes.sql` |
| `ai_usage_quotas` | `ai_usage_quotas_user_date_op_key` | UNIQUE | `user_id, period_date, operation` | `20261011_ai_usage_quotas.sql` |
| `company_token_registry` | `company_token_registry_ats_token_key` | UNIQUE | `ats, token` | `20261028_ats_board_ingestion.sql` |
| `subscriptions` | `subscriptions_user_id_fkey` | FOREIGN KEY | `user_id REFERENCES auth.users(id) ON DELETE SET NULL` | `20261031_account_delete_and_private_resumes.sql` |
| `plan_usage_events` | `plan_usage_events_user_kind_idempotency_unique` | UNIQUE | `user_id, kind, idempotency_key` | `20261103h_ai_idempotency_scoped.sql` |
| `email_suppressions` | `email_suppressions_email_key` | UNIQUE | `email` | `20261105d_email_suppressions_unique_constraint.sql` |
| `jobs_archive` | `jobs_archive_pkey` | PRIMARY KEY | `id` | `20261106l_job_archival.sql` |
| `jobs` | `jobs_salary_bounds_check` | CHECK | `salary_min IS NULL OR salary_max IS NULL OR salary_min <= salary_max` | `20261106o_not_valid_validate_pattern.sql` |

---

## 4. Inline Unnamed Check Constraints

The following tables define inline CHECK constraints directly on columns without explicit constraint names:

| Table | Column | Type | Expression | Owning Migration |
|---|---|---|---|---|
| `inbound_replies` | `kind` | CHECK (inline) | `kind IN ('reply', 'bounce_suspect', 'unsubscribe_suspect')` | `20261106j_inbound_replies.sql` |
| `outbox` | `status` | CHECK (inline) | `status IN ('pending', 'processing', 'done', 'dead')` | `20261107c_outbox_queue.sql` |
| `outbox` | `max_attempts` | CHECK (inline) | `max_attempts > 0` | `20261107c_outbox_queue.sql` |
| `payment_orders` | `mode` | CHECK (inline) | `mode IN ('test', 'live')` | `20261104b_payment_order_mode_isolation.sql` |

---

## 5. Verification Guard

The integrity of this inventory against repository migration DDL is verified by `scripts/test-index-constraint-inventory.ts` as part of the offline test suite.
