# Database trigger map (Database sheet: DB Triggers)

Every PostgreSQL trigger declared in `supabase/migrations/`, what it fires
on, and why it exists. Guard: `src/lib/__tests__/dbTriggersDoc.test.ts`
fails CI if a migration adds/removes a trigger without this file changing
in the same PR. Atomic quota mutations intentionally use RPC functions
(e.g. `consume_set` / `refund_set`) instead of triggers so quota math runs
as one atomic statement per call; triggers below are for audit, derived
data, and normalization only.

Measured 7 Nov 2026: 7 triggers across 4 migration files. Updated 7 Nov 2026 for `20261107d_row_version_optimistic_lock.sql` (not applied): 11 triggers across 5 migration files. Updated for `20261107g_touch_updated_at_triggers.sql` (not applied): 16 triggers across 6 migration files. Updated 30 Nov 2026 for `20261130a_raw_source_snapshots.sql` (not applied): 19 triggers. Updated 25 Dec 2026 for `20261225e_jobs_pool_sync_trigger.sql` (not applied; the job_pool projection's sync trigger): 21 triggers. Updated 27 Dec 2026 for `20261224f_job_function_tags.sql` (live in production since 24 Dec; the tag row that keeps the filter and the facet counts in step with the category column) and `20261227u_job_function_tag_on_write.sql` (not applied; attaches a writer to UPDATE of the category and section so a batch stamp cannot write the column without the tag): Updated 28 Dec 2026 for `20261228d_jobs_search_vector_location.sql` (applied; the search vector now carries raw location at weight D, and the trigger fires on location changes as well). Updated 29 Dec 2026 for `20261229g_job_function_tags_many_per_job.sql` (not applied; one job can now hold several job functions, and `trg_job_function_tags_follow_job` re-derives the tags from the row's category, section and the pill phrases its title names): 25 triggers. Updated 1 Jan 2027 for `20270101n_job_function_tags_follow_column.sql` (not applied; the rank-1 tag follows the category, section and title. It takes the place of `20261227u` and of the writer in `20261229g`; neither was applied, and neither must be applied after it): 26 triggers. Updated 2 Jan 2027 for `20270102d_keep_orphan_subscriptions.sql` (not applied; refuses to delete a subscription that has no user): 27 triggers.

| Trigger | Table | Timing / event | Function | Purpose |
| --- | --- | --- | --- | --- |
| `tr_prevent_admin_audit_log_mutation` | `admin_audit_log` | BEFORE UPDATE OR DELETE | `prevent_admin_audit_log_mutation()` | Audit log is append-only: blocks edits and deletes of audit rows. |
| `trigger_refresh_worldwide_company_counts` | `ingest_runs` | AFTER INSERT OR UPDATE OF finished_at, status, WHEN finished_at set | `on_ingest_run_completed_refresh_worldwide()` | Refreshes worldwide company-count derived data once an ingest run finishes. |
| `trg_email_suppressions_lowercase` | `email_suppressions` | BEFORE INSERT OR UPDATE | `trg_email_suppressions_lowercase()` | Normalizes suppression addresses to lowercase so lookups cannot miss by case. |
| `trg_change_history_subscriptions` | `subscriptions` | AFTER INSERT OR UPDATE OR DELETE | `log_row_change()` | Appends old/new row images to `row_change_history` (change-history audit). |
| `trg_keep_orphan_subscriptions` | `subscriptions` | BEFORE DELETE | `keep_orphan_subscriptions()` | Refuses to delete a subscription with no user, the record of a deleted account, unless the transaction allows it by name, and then saves the whole row in `deleted_subscriptions` first (migration `20270102d`, not applied). Rows that have a user delete as before. |
| `trg_change_history_payment_orders` | `payment_orders` | AFTER INSERT OR UPDATE OR DELETE | `log_row_change()` | Same change-history capture for payment orders. |
| `trg_change_history_user_addon_credits` | `user_addon_credits` | AFTER INSERT OR UPDATE OR DELETE | `log_row_change()` | Same change-history capture for add-on credit balances. |
| `trg_change_history_user_preferences` | `user_preferences` | AFTER INSERT OR UPDATE OR DELETE | `log_row_change()` | Same change-history capture for user preferences. |
| `trg_row_version_user_preferences` | `user_preferences` | BEFORE UPDATE | `bump_row_version()` | Optimistic-lock counter: row_version + 1 on every update (20261107d, not applied). Never rejects a write. |
| `trg_row_version_resumes` | `resumes` | BEFORE UPDATE | `bump_row_version()` | Optimistic-lock counter: row_version + 1 on every update (20261107d, not applied). Never rejects a write. |
| `trg_row_version_applications` | `applications` | BEFORE UPDATE | `bump_row_version()` | Optimistic-lock counter: row_version + 1 on every update (20261107d, not applied). Never rejects a write. |
| `trg_row_version_candidate_profiles` | `candidate_profiles` | BEFORE UPDATE | `bump_row_version()` | Optimistic-lock counter: row_version + 1 on every update (20261107d, not applied). Never rejects a write. |
| `trg_touch_updated_at_candidate_profiles` | `candidate_profiles` | BEFORE UPDATE | `touch_updated_at()` | Sets updated_at = now() when the UPDATE did not change it (20261107g, not applied). Never rejects a write. |
| `trg_touch_updated_at_applications` | `applications` | BEFORE UPDATE | `touch_updated_at()` | Sets updated_at = now() when the UPDATE did not change it (20261107g, not applied). Never rejects a write. |
| `trg_touch_updated_at_user_preferences` | `user_preferences` | BEFORE UPDATE | `touch_updated_at()` | Sets updated_at = now() when the UPDATE did not change it (20261107g, not applied). Never rejects a write. |
| `trg_touch_updated_at_resumes` | `resumes` | BEFORE UPDATE | `touch_updated_at()` | Sets updated_at = now() when the UPDATE did not change it (20261107g, not applied). Never rejects a write. |
| `trg_touch_updated_at_tailored_resumes` | `tailored_resumes` | BEFORE UPDATE | `touch_updated_at()` | Sets updated_at = now() when the UPDATE did not change it (20261107g, not applied). Never rejects a write. |
| `jobs_touch_last_seen` | `jobs` | BEFORE UPDATE | `touch_job_last_seen()` | Preserves last_seen_at during metadata updates; updates only on explicit caller timestamp or scraper refresh session. |
| `companies_logo_review_guard` | `companies` | BEFORE UPDATE OF logo_url, logo_hash, logo_status | `companies_logo_review_guard()` | Company-logo review guard (migration `20261123`, not applied): blocks logo changes that would override an owner hold or keep-initials decision or reuse a rejected image hash. |

| `raw_source_snapshots_no_update` | `raw_source_snapshots` | BEFORE UPDATE | `raw_source_snapshots_immutable()` | Raw source snapshots are immutable (migration `20261130a`, not applied): refuses every UPDATE; a changed payload is a new row. Never touches other tables. |
| `trg_job_pool_sync` | `jobs` | AFTER INSERT OR UPDATE OF <the columns job_pool copies>, OR DELETE | `job_pool_sync_row()` | Keeps the narrow `job_pool` row in step with `jobs` (migration `20261225e`, not applied): copies the columns the feed reads, deletes the narrow row when a posting stops being a candidate on `status` or `is_active`, and on a delete of the job itself. |
| `trg_job_function_tag_on_insert` | `jobs` | AFTER INSERT | `job_function_tag_on_insert()` | Writes the rank-1 `job_function_tags` row that agrees with the category column (migration `20261224f`). Before it, the card read the column while the filter read the tag table. |
| `trg_job_function_tag_on_update` | `jobs` | AFTER UPDATE OF job_function_category, job_function_section, WHEN either value actually changed | `job_function_tag_on_update()` | Closes the update path: a batch stamp or a manual fix writes the tag in the same statement, and clearing the column deletes the rank-1 tag (migration `20261227u`, not applied). |
| `trg_job_function_tag_follows_column` | `jobs` | AFTER UPDATE OF job_function_category, job_function_section, title, WHEN one of them actually changed | `job_function_tags_follow_job()` | Keeps the rank-1 tag equal to the category column and the title's pill, so the filter sheet counts what the list shows (migration `20270101n`, not applied). |
| `trg_jobs_search_vector_update` | `jobs` | BEFORE INSERT OR UPDATE OF title, company, description, location | `jobs_search_vector_update()` | Builds the full-text vector: title at A, company at B, description at C, and location at D (migration `20261228d`, applied 28 Dec 2026). The trigger is re-issued rather than the body alone, so a row whose location changes recomputes; before this, location was in no part of the vector and the multi-word Pro predicate carried a legacy arm to match place words. |

<!-- guard-entries: one per line, parsed by dbTriggersDoc.test.ts -->
```guard
trigger: trg_job_function_tag_on_insert | 20261224f_job_function_tags.sql | jobs
trigger: trg_job_function_tag_on_update | 20261227u_job_function_tag_on_write.sql | jobs
trigger: trg_jobs_search_vector_update | 20261228d_jobs_search_vector_location.sql | jobs
trigger: tr_prevent_admin_audit_log_mutation | 20261020_admin_audit_log.sql | admin_audit_log
trigger: trigger_refresh_worldwide_company_counts | 20261101_lock_scraper_metadata.sql | ingest_runs
trigger: trg_email_suppressions_lowercase | 20261105b_email_suppressions.sql | email_suppressions
trigger: trg_change_history_subscriptions | 20261106c_change_history_triggers.sql | subscriptions
trigger: trg_keep_orphan_subscriptions | 20270102d_keep_orphan_subscriptions.sql | subscriptions
trigger: trg_change_history_payment_orders | 20261106c_change_history_triggers.sql | payment_orders
trigger: trg_change_history_user_addon_credits | 20261106c_change_history_triggers.sql | user_addon_credits
trigger: trg_change_history_user_preferences | 20261106c_change_history_triggers.sql | user_preferences
trigger: trg_row_version_user_preferences | 20261107d_row_version_optimistic_lock.sql | user_preferences
trigger: trg_row_version_resumes | 20261107d_row_version_optimistic_lock.sql | resumes
trigger: trg_row_version_applications | 20261107d_row_version_optimistic_lock.sql | applications
trigger: trg_row_version_candidate_profiles | 20261107d_row_version_optimistic_lock.sql | candidate_profiles
trigger: trg_touch_updated_at_candidate_profiles | 20261107g_touch_updated_at_triggers.sql | candidate_profiles
trigger: trg_touch_updated_at_applications | 20261107g_touch_updated_at_triggers.sql | applications
trigger: trg_touch_updated_at_user_preferences | 20261107g_touch_updated_at_triggers.sql | user_preferences
trigger: trg_touch_updated_at_resumes | 20261107g_touch_updated_at_triggers.sql | resumes
trigger: trg_touch_updated_at_tailored_resumes | 20261107g_touch_updated_at_triggers.sql | tailored_resumes
trigger: jobs_touch_last_seen | 20261116d_repair_642_identity_and_similarity_safety.sql | jobs
trigger: companies_logo_review_guard | 20261123_company_logo_review_state.sql | companies
trigger: raw_source_snapshots_no_update | 20261130a_raw_source_snapshots.sql | raw_source_snapshots
trigger: trg_job_function_stamp_on_insert | 20261224a_job_function_stamp_trigger.sql | jobs
trigger: trg_job_pool_sync | 20261225e_jobs_pool_sync_trigger.sql | jobs
trigger: trg_job_function_tags_follow_job | 20261229g_job_function_tags_many_per_job.sql | jobs
trigger: trg_job_function_tag_follows_column | 20270101n_job_function_tags_follow_column.sql | jobs
```
