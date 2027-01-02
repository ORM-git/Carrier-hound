# Schema drift baseline (Database sheet: Repo-vs-live drift)

`supabase/schema.sql` is the hand-run baseline applied in the Supabase
SQL Editor; today it carries only the original `jobs` / `profiles`
tables and their policies. Every other live table is created by the
migration files under `supabase/migrations/` (owner-applied). This file
is the machine-checked inventory of that gap so drift is explicit and
can only shrink, never silently grow.

Guard: `src/lib/__tests__/schemaDriftBaseline.test.ts` fails CI when a
migration creates a table that is neither added to `schema.sql` nor
listed here, when an entry here no longer matches a migration, or when
the uncovered-table count rises above the baseline. New migrations
that create tables must extend `schema.sql` (preferred) or this file
in the same PR.

Measured 7 Nov 2026: 42 tables created by migrations, 0 duplicated in schema.sql, 42 covered only by migrations. Updated 7 Nov 2026 for `20261107b_search_alert_dispatches.sql` (not applied): 43 tables, 43 covered only by migrations. Updated again for `20261107c_outbox_queue.sql` (not applied): 44 tables, 44 covered only by migrations. Updated for `20261107f_search_alert_send_windows.sql` (not applied): 45 tables, 45 covered only by migrations. Updated 18 Nov 2026 for `20261118_onboarding_resume_uploads.sql` (migration-only: pointer table with preflight, marker comments, and transactional rollback guards): 46 tables, 46 covered only by migrations. Updated 19 Nov 2026 for `20261119_onboarding_resume_profiles.sql` (migration-only: parsed resume profile for ranking, owner-read only, preflight + marker + guarded rollback): 47 tables, 47 covered only by migrations. Updated 19 Nov 2026 (rehearsal merge of #643) for `20261116b_ten_million_system_design_schema.sql` (not applied): 57 tables, 57 covered only by migrations. Updated 20 Nov 2026 for the #643 rollback-provenance table `internal_ingestion.schema_migration_provenance` (`20261116b`, not applied): 58 tables, 58 covered only by migrations. Updated 21 Nov 2026 for `20261121a_error_events.sql` (not applied): 59 tables, 59 covered only by migrations. Updated 22 Nov 2026 for `20261122a_company_profile_data.sql` (not applied): 62 tables, 62 covered only by migrations. Updated 26 Nov 2026 for the company-logo contract migrations `20261122_company_logo_contract.sql` and `20261123_company_logo_review_state.sql` (not applied; service-role only): adds 3 migration-only tables, so the guard baseline goes from 63 to 66. Updated 30 Nov 2026 for `20261130a_raw_source_snapshots.sql` (not applied; service-role only, row 25): adds 1 migration-only table, so the guard baseline goes from 66 to 67. Updated 2 Dec 2026 for `20261202a_user_events.sql` (not applied; consent-gated user event capture, service-role writes only): adds 1 migration-only table, so the guard baseline goes from 67 to 68. Updated 6 Dec 2026 for `20261206j_admin_runtime_controls.sql` (not applied; admin AI controls, service-role only): adds 1 migration-only table, so the guard baseline goes from 69 to 70. Updated 7 Dec 2026 for `20261207c_promo_codes.sql` (not applied; typed promo codes, service-role only): adds 1 migration-only table, so the guard baseline goes from 70 to 71. Updated 7 Dec 2026 for `20261207d_skill_suggestions.sql` (not applied; precomputed skill suggestions, public read, service-role writes): adds 1 migration-only table, so the guard baseline goes from 71 to 72. Updated 10 Dec 2026 for `20261210b_admin_flag_overrides.sql` (not applied; admin runtime switch overrides, service-role only): adds 1 migration-only table, so the guard baseline goes from 73 to 74. Updated 13 Dec 2026 for `20261213a_category_rewrite_runs.sql` (not applied; one row per bulk category rewrite - actor, commit, mode, window, rows considered and changed, category counts before and after, service-role only): adds 1 migration-only table, so the guard baseline goes from 74 to 75. Updated 20 Dec 2026 for `20261220a_job_function_tables_capture.sql` and `20261220b_job_function_pill_map.sql` (not applied; the job-function taxonomy capture, staging and pill tables, service-role only): adds 3 migration-only tables, so the guard baseline goes from 75 to 78. The 75th element is `category_rewrite_runs`: it exists because a 28,600-row drop in the `other` bucket on 13 Dec could not be attributed to anything, since a bulk rewrite left no database record. Updated 23 Dec 2026 for `20261223a_job_board_seen_and_expiry_candidates.sql` (live in production since the board-seen rollout, never had a migration of its own): 79 tables, 79 covered only by migrations. Updated 23 Dec 2026 for `20261223c_job_function_facet_snapshot.sql` (not applied; a service-role-only snapshot of the job-function counts, one row per taxonomy version): adds 1 migration-only table, so the guard baseline goes from 79 to 80. Updated 25 Dec 2026 for `20261225d_jobs_pool_projection.sql` (not applied; the narrow job_pool projection the feed will read, one row per active posting): adds 1 migration-only table, so the guard baseline goes from 81 to 82. Updated 26 Dec 2026 for `20261226b_board_read_cursor.sql` (not applied; one mutable row per board - where the next visit starts, whether the pass's boundary re-reads matched, and the last page read - read and written only when `INGEST_BOARD_CURSOR_PAGES` is set, service-role only): adds 1 migration-only table, so the guard baseline goes from 82 to 83. Updated 27 Dec 2026 for `20261224f_job_function_tags.sql` (live in production since 24 Dec; one row per job function a job carries, rank 1 agreeing with the category column, service-role only): adds 1 migration-only table, so the guard baseline goes from 84 to 85. The running note above ends at 83 while the count line was already 84 before this update, so it has been one behind since `20261223a`; the count line is the authority. Updated 28 Dec 2026 for `20261228a_index_maintenance_log.sql` (not applied; one row per index rebuild - index, started/finished, before/after bytes, status and error, service-role only): adds 1 migration-only table, so the guard baseline goes from 85 to 86. Updated 28 Dec 2026 for `20261228e_job_reader_priority.sql` (applied; per-job reader-priority counters rebuilt from `user_events`, service-role only, RLS on with no policies): adds 1 migration-only table, so the guard baseline goes from 86 to 87.

| Table | Owning migration |
| --- | --- |
| `addon_packs` | `20261103_plans_addons_usage.sql` |
| `admin_audit_log` | `20261020_admin_audit_log.sql` |
| `admin_flag_overrides` | `20261210b_admin_flag_overrides.sql` |
| `admin_runtime_controls` | `20261206j_admin_runtime_controls.sql` |
| `ai_concurrency_leases` | `20261104a_global_ai_budget.sql` |
| `ai_generations` | `20261116b_ten_million_system_design_schema.sql` |
| `ai_global_budget_daily` | `20261104a_global_ai_budget.sql` |
| `ai_usage_quotas` | `20261011_ai_usage_quotas.sql` |
| `applications` | `20261008_phase1_candidate_and_tracker.sql` |
| `blocked_users` | `20261011_admin_page_views_and_blocked_users.sql` |
| `candidate_profiles` | `20261008_phase1_candidate_and_tracker.sql` |
| `canonical_dedupe_hash_backfill_progress` | `20261121a_canonical_job_dedupe_hash.sql` |
| `category_overrides` | `20261116b_ten_million_system_design_schema.sql` |
| `companies` | `20261001_phase1_storage_optimization.sql` |
| `company_aliases` | `20261116b_ten_million_system_design_schema.sql` |
| `company_boards` | `20261001_phase1_storage_optimization.sql` |
| `company_logo_rejected_hashes` | `20261123_company_logo_review_state.sql` |
| `company_logo_reviews` | `20261123_company_logo_review_state.sql` |
| `company_logo_runs` | `20261122_company_logo_contract.sql` |
| `company_profile_facts` | `20261122a_company_profile_data.sql` |
| `company_profile_leadership` | `20261122a_company_profile_data.sql` |
| `company_profile_news` | `20261122a_company_profile_data.sql` |
| `company_token_registry` | `20261028_ats_board_ingestion.sql` |
| `consent_logs` | `20261116b_ten_million_system_design_schema.sql` |
| `cron_run_logs` | `20261008_phase2_daily_digest_cron.sql` |
| `daily_digests` | `20261008_phase2_daily_digest_cron.sql` |
| `deleted_account_tombstones` | `20261106h_soft_delete_tombstones.sql` |
| `deleted_subscriptions` | `20270102d_keep_orphan_subscriptions.sql` |
| `dunning_logs` | `20261008_phase3_subscriptions_and_billing.sql` |
| `early_access_approved` | `20261030_early_access_approved.sql` |
| `early_access_emails` | `20261029_early_access_emails.sql` |
| `email_suppressions` | `20261105b_email_suppressions.sql` |
| `error_events` | `20261121a_error_events.sql` |
| `failed_events` | `20261105a_failed_events.sql` |
| `funnel_events` | `20261106e_funnel_events.sql` |
| `gmail_send_log` | `20261029_early_access_emails.sql` |
| `inbound_replies` | `20261106j_inbound_replies.sql` |
| `index_maintenance_log` | `20261228a_index_maintenance_log.sql` |
| `job_reader_priority` | `20261228e_job_reader_priority.sql` |
| `job_category_count_snapshot` | `20261229h_job_category_count_snapshot.sql` |
| `ingest_runs` | `20261001_phase1_storage_optimization.sql` |
| `ingestion_sources` | `20261116b_ten_million_system_design_schema.sql` |
| `job_descriptions` | `20261001_phase1_storage_optimization.sql` |
| `job_enrichment` | `20261227j_job_enrichment_capture.sql` |
| `job_pool` | `20261225d_jobs_pool_projection.sql` |
| `job_postings` | `20261116b_ten_million_system_design_schema.sql` |
| `job_source_records` | `20261116b_ten_million_system_design_schema.sql` |
| `jobs_archive` | `20261106l_job_archival.sql` |
| `matview_refresh_log` | `20261106d_matview_refresh_log.sql` |
| `onboarding_resume_profiles` | `20261119_onboarding_resume_profiles.sql` |
| `onboarding_resume_uploads` | `20261118_onboarding_resume_uploads.sql` |
| `outbox` | `20261107c_outbox_queue.sql` |
| `page_views` | `20261011_admin_page_views_and_blocked_users.sql` |
| `payment_orders` | `20261103_plans_addons_usage.sql` |
| `plan_usage_events` | `20261103_plans_addons_usage.sql` |
| `plans` | `20261103_plans_addons_usage.sql` |
| `promo_codes` | `20261207c_promo_codes.sql` |
| `pricing_offers` | `20261204a_pricing_offers.sql` |
| `push_subscriptions` | `20261106i_push_subscriptions.sql` |
| `rate_limits` | `20261020_rate_limits.sql` |
| `raw_source_snapshots` | `20261130a_raw_source_snapshots.sql` |
| `repair_645_backfill_progress` | `20261116f_repair_642_batch_backfill.sql` |
| `resumes` | `20261031_account_delete_and_private_resumes.sql` |
| `row_change_history` | `20261106c_change_history_triggers.sql` |
| `saved_jobs` | `20261031_account_delete_and_private_resumes.sql` |
| `schema_migrations` | `20261105c_database_safety.sql` |
| `search_alert_dispatches` | `20261107b_search_alert_dispatches.sql` |
| `skill_suggestions` | `20261207d_skill_suggestions.sql` |
| `search_alert_windows` | `20261107f_search_alert_send_windows.sql` |
| `schema_migration_provenance` | `20261116b_ten_million_system_design_schema.sql` |
| `search_outbox` | `20261116b_ten_million_system_design_schema.sql` |
| `source_controls` | `20261209a_source_controls.sql` |
| `subscriptions` | `20261008_phase3_subscriptions_and_billing.sql` |
| `tailored_resumes` | `20261010_tailored_resumes.sql` |
| `user_addon_credits` | `20261103_plans_addons_usage.sql` |
| `user_age_attestations` | `20261116b_ten_million_system_design_schema.sql` |
| `user_events` | `20261202a_user_events.sql` |
| `user_preferences` | `20261008_phase4_user_preferences_and_onboarding.sql` |
| `web_vitals` | `20261105b_web_vitals.sql` |
| `webhook_events` | `20261019_webhook_events.sql` |

<!-- guard-entries: one per line, parsed by schemaDriftBaseline.test.ts -->
```guard
baseline-count: 89
table: addon_packs | 20261103_plans_addons_usage.sql
table: admin_audit_log | 20261020_admin_audit_log.sql
table: admin_flag_overrides | 20261210b_admin_flag_overrides.sql
table: admin_runtime_controls | 20261206j_admin_runtime_controls.sql
table: ai_concurrency_leases | 20261104a_global_ai_budget.sql
table: ai_generations | 20261116b_ten_million_system_design_schema.sql
table: ai_global_budget_daily | 20261104a_global_ai_budget.sql
table: ai_usage_quotas | 20261011_ai_usage_quotas.sql
table: applications | 20261008_phase1_candidate_and_tracker.sql
table: blocked_users | 20261011_admin_page_views_and_blocked_users.sql
table: board_read_cursor | 20261226b_board_read_cursor.sql
table: candidate_profiles | 20261008_phase1_candidate_and_tracker.sql
table: canonical_dedupe_hash_backfill_progress | 20261121a_canonical_job_dedupe_hash.sql
table: category_rewrite_runs | 20261213a_category_rewrite_runs.sql
table: category_overrides | 20261116b_ten_million_system_design_schema.sql
table: company_aliases | 20261116b_ten_million_system_design_schema.sql
table: company_boards | 20261001_phase1_storage_optimization.sql
table: company_logo_rejected_hashes | 20261123_company_logo_review_state.sql
table: company_logo_reviews | 20261123_company_logo_review_state.sql
table: company_logo_runs | 20261122_company_logo_contract.sql
table: company_profile_facts | 20261122a_company_profile_data.sql
table: company_profile_leadership | 20261122a_company_profile_data.sql
table: company_profile_news | 20261122a_company_profile_data.sql
table: company_profile_refresh_state | 20261122a_company_profile_data.sql
table: company_token_registry | 20261028_ats_board_ingestion.sql
table: consent_logs | 20261116b_ten_million_system_design_schema.sql
table: cron_run_logs | 20261008_phase2_daily_digest_cron.sql
table: index_maintenance_log | 20261228a_index_maintenance_log.sql
table: job_reader_priority | 20261228e_job_reader_priority.sql
table: job_category_count_snapshot | 20261229h_job_category_count_snapshot.sql
table: daily_digests | 20261008_phase2_daily_digest_cron.sql
table: deleted_account_tombstones | 20261106h_soft_delete_tombstones.sql
table: deleted_subscriptions | 20270102d_keep_orphan_subscriptions.sql
table: dunning_logs | 20261008_phase3_subscriptions_and_billing.sql
table: early_access_approved | 20261030_early_access_approved.sql
table: early_access_emails | 20261029_early_access_emails.sql
table: email_suppressions | 20261105b_email_suppressions.sql
table: error_events | 20261121a_error_events.sql
table: failed_events | 20261105a_failed_events.sql
table: funnel_events | 20261106e_funnel_events.sql
table: gmail_send_log | 20261029_early_access_emails.sql
table: inbound_replies | 20261106j_inbound_replies.sql
table: ingest_runs | 20261001_phase1_storage_optimization.sql
table: ingest_source_claims | 20261224d_ingest_source_claims.sql
table: ingestion_sources | 20261116b_ten_million_system_design_schema.sql
table: job_board_seen | 20261223a_job_board_seen_and_expiry_candidates.sql
table: job_descriptions | 20261001_phase1_storage_optimization.sql
table: job_enrichment | 20261227j_job_enrichment_capture.sql
table: job_function_facet_snapshot | 20261223c_job_function_facet_snapshot.sql
table: job_function_pill_map | 20261220b_job_function_pill_map.sql
table: job_function_staging | 20261220a_job_function_tables_capture.sql
table: job_function_tags | 20261224f_job_function_tags.sql
table: job_function_title_map | 20261220a_job_function_tables_capture.sql
table: job_pool | 20261225d_jobs_pool_projection.sql
table: job_postings | 20261116b_ten_million_system_design_schema.sql
table: job_source_records | 20261116b_ten_million_system_design_schema.sql
table: jobs_archive | 20261106l_job_archival.sql
table: matview_refresh_log | 20261106d_matview_refresh_log.sql
table: onboarding_resume_profiles | 20261119_onboarding_resume_profiles.sql
table: onboarding_resume_uploads | 20261118_onboarding_resume_uploads.sql
table: outbox | 20261107c_outbox_queue.sql
table: page_views | 20261011_admin_page_views_and_blocked_users.sql
table: payment_orders | 20261103_plans_addons_usage.sql
table: plan_usage_events | 20261103_plans_addons_usage.sql
table: plans | 20261103_plans_addons_usage.sql
table: promo_codes | 20261207c_promo_codes.sql
table: pricing_offers | 20261204a_pricing_offers.sql
table: push_subscriptions | 20261106i_push_subscriptions.sql
table: rate_limits | 20261020_rate_limits.sql
table: raw_source_snapshots | 20261130a_raw_source_snapshots.sql
table: repair_645_backfill_progress | 20261116f_repair_642_batch_backfill.sql
table: resumes | 20261031_account_delete_and_private_resumes.sql
table: row_change_history | 20261106c_change_history_triggers.sql
table: saved_jobs | 20261031_account_delete_and_private_resumes.sql
table: schema_migrations | 20261105c_database_safety.sql
table: search_alert_dispatches | 20261107b_search_alert_dispatches.sql
table: skill_suggestions | 20261207d_skill_suggestions.sql
table: search_alert_windows | 20261107f_search_alert_send_windows.sql
table: schema_migration_provenance | 20261116b_ten_million_system_design_schema.sql
table: search_outbox | 20261116b_ten_million_system_design_schema.sql
table: source_controls | 20261209a_source_controls.sql
table: subscriptions | 20261008_phase3_subscriptions_and_billing.sql
table: tailored_resumes | 20261010_tailored_resumes.sql
table: user_addon_credits | 20261103_plans_addons_usage.sql
table: user_age_attestations | 20261116b_ten_million_system_design_schema.sql
table: user_events | 20261202a_user_events.sql
table: user_preferences | 20261008_phase4_user_preferences_and_onboarding.sql
table: web_vitals | 20261105b_web_vitals.sql
table: webhook_events | 20261019_webhook_events.sql
table: job_function_pill_phrases | 20261229g_job_function_tags_many_per_job.sql
```

## Views: the tree against production

The table guard above reads `CREATE TABLE` only, and it compares files with files. So it could not see that production and
the tree disagreed about views in both directions (row 401, 27 Dec 2026). This list is the tree's side, and
`schemaDriftBaseline.test.ts` keeps it equal to the migrations. No test can read production:
`supabase/scripts/view-reconciliation.sql` does that. Run it after a migration that touches a view, and after any view
is made by hand. `live` means that the file was applied to production. A view that exists only in production cannot be
listed in this block - the test keeps it equal to the migrations - so the table below carries those.

```views
job_enrichment_queue | v | live | 20261227j_job_enrichment_capture.sql
job_pool_canary | v | not applied | 20261225f_jobs_pool_canary_view.sql
job_pool_top_places | v | not applied | 20261225f_jobs_pool_canary_view.sql
job_postings_public | v | not applied | 20261116b_ten_million_system_design_schema.sql
job_promotion_gap | v | live | 20261230c_undeclared_tables.sql
jobs_duplicate_roles | v | live | 20261107a_jobs_role_dedupe.sql
jobs_feed_public | v | live | 20261230c_undeclared_tables.sql
jobs_public | v | live | 20261228y_jobs_public_paid_city.sql
worldwide_company_counts | m | live | 20261101_lock_scraper_metadata.sql
```

How each difference of 27 Dec is resolved:

| View | Was in | Resolved in | Why |
| --- | --- | --- | --- |
| `job_enrichment_queue` | production only | the tree | `scripts/enrich-worker.ts` reads it. Its file was on a branch that never merged (PR 1906). It reads three columns of `jobs` that no migration creates, so a database that is built from the tree gets it only after those are captured too (PR 3609 holds two) |
| `jobs_feed_public` | production only | the tree | `20261230c_undeclared_tables.sql` defines the view and grants SELECT to `service_role` only. The reconciliation query expects a live view. Check its `clients` and `definition` columns separately because an `ok` verdict checks presence and kind only. |
| `job_pool_canary`, `job_pool_top_places` | the tree only | production, later | Their file goes with `20261225d` and `20261225e`, and none of the three is applied. The two scripts that read them say so and stop |
| `job_postings_public` | the tree only | nowhere yet | It selects from `job_postings`, which its own file makes, and that file is marked NOT APPLIED. Only tests read it |

## The 20261223 series: ledger name to main name

`schema_migrations` is the ledger of what was applied; `supabase/migrations/` is the tree. For the 20261223 files they do
not line up, and one of them lines up in a way that would mislead a name-based reconciliation. Read this table before
recording or trusting a 20261223 row.

| ledger (`schema_migrations`) | tree (`supabase/migrations/`) | state |
| --- | --- | --- |
| `20261223b_jobs_apply_updates_hoist_writable_columns.sql` (05:10:08.073Z, sha256 `161481533a10…`) | same name | recorded, and the recorded checksum is the hash of the file as it stands |
| `20261223c_lock_down_anon_exposure.sql` (05:26:25.522Z, 4,100 B, sha256 `123dda918016…`) | `20261223f_lock_down_anon_exposure.sql` (5,313 B, sha256 `01d7c3a6aafc…`) | applied. Renamed on merge, and the content changed: the tree's copy wraps the backup-table and bookkeeping-table statements in `to_regclass` guards because none of those five tables has a migration. Same effect on this database; on a fresh rebuild the tree's copy is a no-op where the applied text would error |
| `job_locations` | `20261230c_undeclared_tables.sql` |
| `job_field_provenance` | `20261230c_undeclared_tables.sql` |
| none | `20261223c_job_function_facet_snapshot.sql` (3,155 B, sha256 `79e130a289ed…`) | applied 23 Dec 14:07Z from a 2,708-byte copy (sha256 `c304b0fa6635…`) that differs from the tree only by an added rollback comment block. No ledger row yet |
| none | `20261223a_job_board_seen_and_expiry_candidates.sql` (6,036 B) | applied in behaviour (`job_board_seen`, `job_expiry_candidates` both present), no ledger row |
| none | `20261223d_job_expiry_candidates_order_by_last_seen.sql` (5,142 B) | **not applied**: `pg_proc.prosrc` still orders by `posted_at asc nulls last` |
| none | `20261223e_payment_orders_user_id_set_null.sql` (3,889 B) | applied in behaviour (column nullable, FK `confdeltype = 'n'`), no ledger row |

**The trap:** the ledger's `20261223c` names the lock-down, and the tree's `20261223c` is the facet snapshot. A
name-based reconciliation reads "c is applied" and is right about the facet snapshot for the wrong reason, while showing
the lock-down as unapplied when it is live. The two rows cannot both be represented by name; the ledger keeps the name it
was written under and the checksum it actually ran, and this table carries the mapping.

Rule for any backfill of these rows: record what is verified present, and use a null checksum unless the hash comes from
the text that actually ran. A hash that describes a file nobody executed is the same lie as a missing row.

## Migrations whose status line is wrong

The table inventory above is machine-checked. These are the other half of drift: a migration file whose `STATUS:` line
claims one thing while the database says another. A status line is a claim like any other, and this is the list of ones
that turned out to be stale.

- `20261106q_analyze_after_ingest.sql` - said "NOT APPLIED - apply manually" and had been running after every ingest for
  weeks. `public.analyze_after_ingest()` shows 23 calls at a 6,003ms mean in `pg_stat_statements` over the window from
  24 Dec 00:40:38Z, and `scripts/ingest.ts` skips the call with a warning when the function is absent, so 23 calls is
  proof of presence rather than of a caller that tolerated absence. Corrected 26 Dec 2026.

## 28 Dec 2026: a column, not a table

`20261228c_ingest_runs_completed_boards.sql` adds **`ingest_runs.completed_boards`** - one nullable JSONB column on a
table that already exists. It creates no table and no view, so the uncovered-table guard count stays at **87** and no
`table:` line is added here.

This is recorded so the next reader does not have to open the migration to learn why the inventory did not move. A
column does not enter this file; a table does. If a later migration gives this column a companion table, that table
belongs in the inventory above with its owning file.

Updated 30 Dec 2026 for `20261230c_undeclared_tables.sql` (not applied; the two tables production has and the repository could not build - `job_locations`, the city filter's read path and the ingest's write target at 976,377 rows, and `job_field_provenance`, the enrichment promotion ledger; both service-role only, RLS on with the grants `20261227j` uses for its own table): adds 2 migration-only tables, so the guard baseline goes from 88 to 90. The count line had been one behind the real number since the view work started; it is the measured count now, not a number chosen to make the assertion pass. Updated 30 Dec 2026 for `20261229h_job_category_count_snapshot.sql` (not applied; one row per country/job-type pair holding the unfiltered category counts the categories route already reads, service-role writes only): adds 1 migration-only table, so the count goes from 90 to 91.

Tied to the list, 30 Dec 2026: the count is no longer a number the guard compares against (`<= baseline` is satisfied by any number at or above the truth, which makes "never rises" unfalsifiable); it is now asserted equal to the number of `table:` rows in this file. That tie immediately found one: `companies` was listed here and is created by `schema.sql`, so it is not migration-only and never belonged in this inventory. Removed, and the count reads 89, which is what the tree measures.

## Billing: production against the tree (2 Jan 2027)

`20270102h_billing_as_live.sql` records what production's ten billing tables had and the tree did not. To check again, run
`npx tsx scripts/compare-billing-schema.ts` and run the query it prints on production. Three differences are known:

| Item | Production | Tree | What settles it |
| --- | --- | --- | --- |
| `idx_subscriptions_user_id` | there | dropped by `20261106g` | `20261106g` was not applied. The index repeats the unique one |
| `purge_operational_logs` | no time limit of its own | 30 s, from `20261112b` | that line of `20261112b` was not applied |
| `trg_keep_orphan_subscriptions` | not yet | `20270102d` | applying `20270102d` |

The ledger has one name that the tree has no file for: `unstamped-walk-index-197411f2.sql`, applied 2026-12-30T18:14:00Z.
Its own text says that the SQL lane ran a `CREATE INDEX CONCURRENTLY` on main's approval, with the statement's sha256
verified before running. It is a recorded application under a name the tree lacks, not an unexplained one.
