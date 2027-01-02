# Data Classification

Internal reference for what the database stores and how sensitive it is
(Backend row: "Data Classification"). Three classes:

- **PII** - personal data under DPDP: identifies or can identify a user.
  Export, deletion, retention, and read-audit rules apply.
- **Internal** - operational data with no direct personal content
  (system logs, quotas, scraper state). Not exported, not user-visible.
- **Public** - product data served to any visitor.

Cross-references: `docs/retention-policy.md` (per-table retention classes),
`scripts/db-health.sql` (review queries), `public.admin_audit_log`
(admin mutations and `pii_read` access records).

## PII tables

| Table | Personal data held | Notes |
| --- | --- | --- |
| `candidate_profiles` | name, email, phone, headline, summary, skills, experience/education JSON, raw resume text | The core profile; exported and deleted with the account. |
| `profiles` | `full_name`, `target_roles` (PII); internal fields: `user_id`, `created_at`, `onboarding_completed_at` (lifecycle state) | Account onboarding and profile metadata; retained until account deletion (`docs/retention-policy.md`); not yet in the account export (known gap); deletion works through the `auth.users` cascade FK. |
| `resumes` | resume file metadata (`file_name`, `storage_path`, `mime_type`, `size_bytes`) per user | Bytes live in the `resumes` storage bucket (private). |
| `onboarding_resume_uploads` | pointer to the user's onboarding resume (`storage_path`, `file_name`, `mime_type`, `size_bytes`, `uploaded_at`) | Bytes live under `<uid>/onboarding/` in the private `resumes` bucket; writes are service-role only, owner can read their own row; deleted with the account via the `auth.users` cascade FK (20261118, NOT APPLIED). |
| `onboarding_resume_profiles` | structured profile parsed from the onboarding resume or LinkedIn "Save to PDF" export: job titles, skills, years of experience, education, location, preferred roles; parse status and reason | No raw text, name, email, phone or URLs. Writes are service-role only (`/api/onboarding/resume`), owner can read their own row; used server-side by `/api/jobs/recommended` for ranking; deleted with the upload pointer and with the account via cascade FKs (20261119, NOT APPLIED). |
| `tailored_resumes` | tailored resume and cover-letter content per user/job | AI-generated from the profile. |
| `user_preferences` | roles, locations, salary expectations, work authorization, digest opt-in | `work_auth` is sensitive; treat with care in logs. |
| `applications` | jobs applied to, stage, free-text `notes` | Notes can contain anything the user types. |
| `saved_jobs` | jobs a user saved | Behavioral. |
| `daily_digests` | per-user matched job lists | Behavioral. |
| `subscriptions` | provider customer/subscription ids, plan, amounts, period | Links identity to billing. |
| `payment_orders` | provider order id, amount, currency, status per user | Links identity to billing. |
| `user_addon_credits` | add-on credit balance per user | Billing-adjacent. |
| `dunning_logs` | failed-payment retry state per subscription | Billing-adjacent. |
| `early_access_emails` / `early_access_approved` | email addresses of pre-signup leads | PII before an account exists; covered by account-deletion email matching. |
| `email_suppressions` | email + suppression reason | Kept to honor opt-outs; do not purge blindly. |
| `error_events` | `user_id` (PII, nullable); internal fields: `id`, `occurred_at`, `route` (URL pathname only, no query string), `error_message` (truncated to 500 chars), `stack_hash`, `count` | Server request errors for `/admin/errors`, written best-effort by `reportRequestErrorToSentry`; service-role only; read by admins via `/api/admin/errors`, which never selects `user_id`; deleted user ids are nulled by the `auth.users` FK (`on delete set null`) (20261121a, NOT APPLIED). |
| `gmail_send_log` | recipient email per send | Doubles as suppression evidence (180-day retention). |
| `page_views` | user id (nullable), salted IP hash, user agent, paths | Behavioral; 90-day retention. |
| `blocked_users` | email, user id, block reason | Moderation record. |
| `funnel_events` | nullable user id, pseudonymous `anonymous_id`, salted IP hash, funnel metadata | Signup->onboard->apply funnel, and one `payment_completed` row per payment with its order id, plan and amount; 90-day retention (20261106f). |
| `deleted_subscriptions` | whole rows of subscriptions with no user: plan, amounts, dates, Razorpay customer and mandate ids | Saved when one is deleted on purpose, so that it can be put back; service-role read only, kept until removed by hand (20270102d). |
| `row_change_history` | before/after row images of user and billing tables | Per-row change audit; service-role only, append-only (20261106c). |
| `push_subscriptions` | Web Push endpoint URL and `p256dh`/`auth` keys per browser subscription | Endpoint and keys identify a device; deleted with the account or on unsubscribe (20261106i, NOT APPLIED). |
| `inbound_replies` | sender address, subject, truncated body excerpt of replies to product mail | Personal correspondence; service-role only, no user-facing policies (20261106j, NOT APPLIED). |
| `ai_generations` | user id, feature type, prompt/completion tokens, model, latency, metadata | AI feature usage accounting and audit log; owner-only RLS and service-role access (20261116b, NOT APPLIED). |
| `user_events` | user id, event type (feed impression, login, job click, filter change, search), path, session id, job ids shown, filter and search choices | Behavioral; written only for signed-in users after cookie consent; service-role only (20261202a, NOT APPLIED). Optional 180-day retention in the migration. |
| `promo_codes` | promo code text, percent, active flag, optional use cap, admin note | Typed promo codes (20261207c, NOT APPLIED). Codes are discount keys, not personal data; service-role only. Which user used a code is only visible through payment_orders.promo_code_id. |
| `pricing_offers` | user id, offer percent, plan code, issued and expiry time | Per-user first-payment discount state; service-role only, no user-facing policies (20261204a, NOT APPLIED). |
| `consent_logs` | user id (nullable), session id, consent type, granted boolean, IP address, user agent | Statutory DPDP and GDPR consent audit trail; owner-only read, service-role all (20261116b, NOT APPLIED). |
| `user_age_attestations` | user id, age confirmation boolean, IP address, user agent, timestamp | Statutory minor data protection compliance under DPDP; owner-only read, service-role all (20261116b, NOT APPLIED). |

## Internal tables

| Table | Contents |
| --- | --- |
| `ingest_source_claims` | One row per board claimed by an ingest run: the run id, the lane (`ts` / `python`), when it was claimed and when the claim expires, plus `last_visited_at` / `last_visited_lane` written on release. No personal data - board ids and run ids only. Service-role only; the row is coordination state, and an expired claim is simply claimable again. |
| `admin_audit_log` | Admin mutations and `pii_read` access records (pseudonymous: salted IP hash, redacted metadata). Append-only, service-role only, 365-day retention. |
| `admin_flag_overrides` | Admin runtime overrides for five platform switches (flag name, on/off, reason, who/when). No personal data. Service-role only; live code ignores it on any read error and falls back to the environment value. |
| `admin_runtime_controls` | Admin AI controls (kill switch, daily token cap, max concurrency). No personal data. Service-role only; live code can only tighten limits from it and falls back to env on any error. |
| `cron_run_logs` | Scheduled job outcomes. 90-day retention. |
| `job_function_title_map` | Title-to-function mapping captured from the job-function taxonomy: a normalised title and the section-scoped pill it resolves to. No personal data. Service-role only (20261220a). Its rows come from no file in this repository: `scripts/export-job-function-title-map.ts` writes them to the private bucket `internal-exports`, and `data/job-function-title-map.manifest.json` says what that file must contain. |
| `job_function_staging` | Staging table for the taxonomy capture: rows land here before the promotion step, so a bad capture can be inspected and dropped without touching the map. No personal data. Service-role only (20261220a). |
| `job_function_pill_map` | Section-scoped pill resolver table: category and section to pill, with the source taxonomy version. No personal data. Service-role only (20261220b). |
| `job_function_pill_phrases` | Not in production on 1 Jan 2027: its migration, `20261229g`, was never applied. Pill names that may add a second job function when a job title states them word for word: the phrase, the section it belongs to, and the pill it resolves to. Derived taxonomy about public postings, no personal data. Service-role only, RLS on with no policies, no anon/authenticated grants (20261229g). |
| `job_function_facet_snapshot` | Single-row cache (id = 1) of the public job-function facet counts, rebuilt after an ingest run. Aggregates over public postings, no personal data, and nothing a client reads directly: service-role only (20261223c). |
| `job_function_stamp_control` | Single-row switch for the ingest job-function stamp: whether it runs, and which source names it may stamp. Configuration only - no personal data, no posting content. Service-role only, RLS on with no policies, no anon/authenticated grants, read by the trigger itself (20261224a; guard corrected in 20261224b). |
| `job_function_tags` | One row per job function a job carries: rank 1 is the category and section that `jobs.job_function_category` and `jobs.job_function_section` mirror, ranks 2+ are secondary functions. Derived taxonomy about public postings, no personal data. Service-role only, RLS on with no policies, no anon/authenticated grants (20261224f). |
| `category_rewrite_runs` | One row per bulk category rewrite: which script and commit ran it, the mode and window, rows considered and changed, and the category counts before and after. No personal data. Service-role only; written by the script, not by triggers. |
| `job_pool` | Narrow projection of a posting for the feed: one row per active posting, holding only the public columns the feed orders and filters on (title, location, category, remote scope, posted/first-seen times, salary band). No personal data and nothing a client cannot already read from `jobs`. Service-role only, kept in step with `jobs` by `trg_job_pool_sync` (20261225d; trigger 20261225e). |
| `job_reader_priority` | Per-job reader-priority counters: impressions, clicks, when the row was last shown, and when the table was refreshed. Derived from `user_events` over the last 30 days and keyed by job id - no personal data and no posting content, but it is behaviour derived from reader events, so it is Internal rather than Public. Service-role only, RLS on with no policies, no anon/authenticated grants (20261228e). |
| `job_category_count_snapshot` | The unfiltered `/api/jobs/categories` counts for the country/job-type pair `('', '')` - 23 category rows with counts and totals, plus `computed_at`. Derived from public postings, so no personal data and no posting content; service-role writes only, read through the route's stored-snapshot path (20261229h, NOT APPLIED). |
| `ingest_runs` | Job-ingestion run state. |
| `canonical_dedupe_hash_backfill_progress` | Dedupe-hash backfill cursor and counters (no user data). Service-role read only (20261121a, NOT APPLIED). |
| `failed_events` | Webhook/event replay queue. Replayed/dead rows purged after 90 days. |
| `webhook_events` | Provider webhook receipts (event ids, no payload PII). 90-day retention. Production has a `payload` column (20270102h) that no code writes. |
| `rate_limits` | Rate-limit buckets keyed by route/ip hash. |
| `ai_usage_quotas` / `plan_usage_events` / `ai_concurrency_leases` / `ai_global_budget_daily` | Per-user and global AI usage accounting. User-linked but not identifying beyond the id. |
| `web_vitals` | Anonymous performance telemetry (no identifiers by design). |
| `company_token_registry` | Scraper tokens for company boards. Secret-adjacent; service-role only. |
| `matview_refresh_log` | Materialized-view refresh telemetry (when, duration). Service-role only (20261106d). |
| `index_maintenance_log` | One row per index rebuilt by the weekly concurrent reindex: the index, its schema and table, when it was rebuilt, its size and how long it took. Append-only, so a failed rebuild followed by a good one leaves both rows and the plan reads the newest row per index. Operational telemetry only - no posting content and nothing about a user. Service-role only, RLS on with no policies, no anon/authenticated grants (20261228a). |
| `deleted_account_tombstones` | PII-free account-deletion audit anchor (user id, SHA-256 email hash, purge deadline). 30-day undo window, then hard-purged (20261106h). |
| `supabase_migrations.schema_migrations` | Applied-migration ledger (Supabase-internal schema). |
| `raw_source_snapshots` | Raw source payload bytes (public job-board responses) kept for parser/dedupe replay (row 25). Internal: service-role only, RLS on with no policies, no anon/authenticated grants and no public API route. Never holds request headers, cookies, URL credentials or user data. Proposed 30-day retention (20261130a, NOT APPLIED; see docs/raw-source-snapshots.md). |
| `job_board_seen` | One row per board the ingest has read: the board's `source_id`, when it was last read (`seen_at`), how many jobs it held, and the row's own `updated_at`. Operational liveness metadata only - no posting bodies and nothing about a user. Internal: service-role only, RLS on with no policies, no anon/authenticated grants (20261223a). |
| `board_read_cursor` | One mutable row per board read in slices: the next `startrow`, when the current pass began and how many visits it has taken, whether every resumed visit's boundary re-read matched, and the last page read so the next visit can re-check the stitch. Operational read position only - no posting bodies and nothing about a user. Service-role only, RLS on with no policies, no anon/authenticated grants, read and written only when `INGEST_BOARD_CURSOR_PAGES` is set (20261226b, NOT APPLIED). |
| `job_enrichment` | One row per job and field group of the AI extraction pass: status, attempts, the output that passed the quote check with its evidence, token counts and cost. Posting content only and nothing about a user. Service-role only, RLS on with no policies (20261227j, captured from production; the view `job_enrichment_queue` reads it). |
| `job_fetch_evidence` | One row per board fetch: pipeline, source, board, the page attempts, the provider's reported total, mapped jobs, and the completeness verdict with its reason. Operational fetch evidence only - counts and page metadata, never posting bodies and nothing about a user. Service-role only, RLS on with no policies, no anon/authenticated grants, append-only (no UPDATE or DELETE to any role), written only through `record_job_fetch_evidence` (20261222a). |
| `internal_ingestion.ingestion_sources` / `internal_ingestion.job_source_records` / `internal_ingestion.company_aliases` / `internal_ingestion.search_outbox` / `internal_ingestion.category_overrides` | High-volume ingestion engine configuration, raw staging records, company aliases, CDC search outbox, and category overrides. Strictly isolated internal schema, zero PostgREST exposure, service-role only (20261116b, NOT APPLIED). |

## Public data

| Object | Contents |
| --- | --- |
| `jobs` / `jobs_public` view | Job listings. The view masks paid fields (company, salary, description, apply URL) for free users. |
| `skill_suggestions` | Public aggregate of skill names and job counts (no job ids, text or personal data). Owner-refreshed from active jobs; anon/authenticated read-only. |
| `job_postings` / `job_postings_public` view | Dedicated high-volume job postings table for 10M scale (Document 1, Section 3.3). Raw table restricted to service_role; public view masks paid fields (company_name, salary, apply URL) for free users (20261116b, NOT APPLIED). |
| `job_descriptions` | Full job description text. |
| `job_locations` | One row per (job, location) on a posting: the location text, country code, work model, primary flag, source and first/last seen stamps. Derived from public postings, no personal data. Service-role only; both CHECKs are NOT VALID on purpose, matching production (`20261230c`). |
| `job_field_provenance` | Enrichment provenance for one job column: the outcome (`promoted` / `conflict` / `refused`), reason, the value and the value it replaced, the field group, model and prompt version, and a body hash. Derived from public postings - no personal data, no reader data. Service-role only, RLS on with no policies, no anon/authenticated grants (`20261230c`). |
| `search_alert_dispatches` | Sent-log of (alert id, job id) pairs for search alerts (20261107b, not applied). Ids only, no email or personal text. Service-role only; no client access. |
| `search_alert_windows` | One row per alert with send-window timestamps (20261107f, not applied). Alert id and timestamps only, no email or personal text. Service-role only; no client access. |
| `outbox` | Generic work queue rows (20261107c, not applied). Payload is caller-defined and may contain personal data depending on the topic; keep payloads to ids. Service-role only; no client access. |
| `jobs_archive` | Archived expired job listings (cold storage, 20261106l). Service-role only; no client access. |
| `companies` / `company_boards` | Company directory and ATS board config. |
| `company_logo_runs` | Run log of the company-logo repair loop: trigger, timestamps, cap and counters, plus bounded details JSON. Migration `20261122` is not applied; no personal data. Service-role only; no client access. |
| `company_logo_reviews` | Owner logo review decisions per company (hold, initials, approved) with reason, reviewer label and timestamps. Migration `20261123` is not applied; internal operational data, no end-user personal data. Service-role only; no client access. |
| `company_logo_rejected_hashes` | Rejected logo image SHA-256 hashes per company with reason, reviewer label and timestamps. Migration `20261123` is not applied; no end-user personal data. Service-role only; no client access. |
| `company_profile_facts` | Non-PII facts from verified official company pages with field-level source and retrieval dates. Migration `20261122a` is not applied; raw-table access is service-role only and the `/api/jobs/pro` response is Pro-gated. |
| `company_profile_leadership` | Public professional names and roles from official company sources, with source and as-of dates. No contact details; migration `20261122a` is not applied; service-role storage and Pro-gated API reads. |
| `company_profile_news` | Dated official company-news headlines and short supplied excerpts with source links. Migration `20261122a` is not applied; service-role storage and Pro-gated API reads. |
| `company_profile_refresh_state` | Company-profile freshness, retry timestamps, and bounded error text. Migration `20261122a` is not applied; service-role storage and Pro-gated API reads. |
| `source_controls` | Admin pause flags for job source types (type, paused, reason, who/when). No personal data. Service-role only; ingest treats any read problem as nothing paused. |
| `plans` / `addon_packs` | Product catalog (names, prices, quotas). |
| `company-logos` storage bucket | Public logo assets. |

## Rules of thumb

1. New columns on a PII table are PII until reviewed; check export
   (`src/lib/account/exportHandler.ts`) and deletion
   (`src/lib/account/deleteHandler.ts`) coverage when adding one.
2. Never log raw PII: audit metadata goes through the redacting sanitizer in
   `src/lib/admin/auditLog.ts`, and IPs are stored only as salted hashes.
3. Reads of PII by admins or exports are recorded as `action = 'pii_read'` in
   `admin_audit_log`; review with `scripts/db-health.sql` section 9.
