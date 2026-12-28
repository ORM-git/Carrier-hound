# Database Migration Rollback & Recovery Guide
**Project:** CareerMonke (`Carrier-hound`)  
**Status:** DRAFT / REVIEW PENDING — OPERATIONAL RUNBOOK  
**Applicable Scripts:** `phase-a-schema.sql`, `phase-b-backfill.sql`, `phase-c-indexes.sql`

---

## 1. Safety Prerequisites Before Any Migration Phase
1. **Database Snapshot / Export:**
   - Confirm a full database snapshot exists in the Supabase Dashboard (`Backups` tab).
   - Alternatively, capture a pg_dump schema+data export before Phase A.
2. **Review Preflight Report:**
   - Ensure `supabase/scripts/preflight-readonly.sql` was executed and all checks passed without any STOP conditions.

---

## 2. Phase A Rollback: Schema DDL & Tables

### What Can Be Cleanly Reversed:
All Phase A operations are DDL modifications that can be dropped or reversed with exact SQL commands.

```sql
-- 1. Drop new feature tables (if created and no production data needs preservation)
DROP TABLE IF EXISTS public.ai_usage_quotas CASCADE;
DROP TABLE IF EXISTS public.tailored_resumes CASCADE;

-- 2. Drop CHECK constraints on public.jobs
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_period_check;
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_seniority_check;
ALTER TABLE public.jobs DROP CONSTRAINT IF EXISTS jobs_remote_eligibility_check;

-- 3. (Optional) Drop newly added columns on public.jobs
-- Note: Leaving nullable columns in place is usually harmless. If full reversal is required:
ALTER TABLE public.jobs
  DROP COLUMN IF EXISTS discovered_at,
  DROP COLUMN IF EXISTS expires_at,
  DROP COLUMN IF EXISTS salary_min,
  DROP COLUMN IF EXISTS salary_max,
  DROP COLUMN IF EXISTS currency,
  DROP COLUMN IF EXISTS period,
  DROP COLUMN IF EXISTS seniority,
  DROP COLUMN IF EXISTS remote_eligibility,
  DROP COLUMN IF EXISTS eligible_countries,
  DROP COLUMN IF EXISTS country_code,
  DROP COLUMN IF EXISTS categories,
  DROP COLUMN IF EXISTS source,
  DROP COLUMN IF EXISTS source_job_id;

-- 4. Permissions & Extensions:
-- Extensions (pg_trgm, unaccent) should NOT be dropped if other functions depend on them.
-- RLS lock on raw public.jobs SHOULD REMAIN (re-opening raw jobs to anon violates paid-data lock).
```

### What Cannot Be Undone:
* If live users create records in `tailored_resumes` or `ai_usage_quotas` before rollback, dropping those tables will permanently destroy those user records unless exported first via `COPY public.tailored_resumes TO ...`.

---

## 3. Phase B Rollback: Data Backfills

### Critical Warning:
Data updates modify existing table cells in place (`NULL` -> populated values). Once an `UPDATE` commits, PostgreSQL does not maintain an in-place undo log.

### What CANNOT Be Automatically Undone:
* **Cell-level prior state:** The exact prior NULL vs populated distribution cannot be magically separated without a pre-migration snapshot or audit log.
* Specifically:
  - If a row previously had `country_code IS NULL` and received `'US'`, there is no flag marking that it was updated by the backfill vs an external ingest.
  - If `remote_eligibility` was backfilled to `'country_restricted'` or `'worldwide'`, rolling back by setting all rows to `'unknown'` would overwrite any legitimate ingest values.

### Rollback Strategies for Phase B:
1. **Best Practice (Full Restore):** Restore from the pre-migration snapshot taken prior to Phase B.
2. **Targeted Reset (If Snapshot Restore is Undesirable):**
   ```sql
   -- Reset column default for discovered_at
   ALTER TABLE public.jobs ALTER COLUMN discovered_at DROP DEFAULT;

   -- (Optional) If columns were newly added in Phase A, simply dropping the columns
   -- (as shown in Phase A rollback) instantly discards all backfilled data.
   ```

---

## 4. Phase C Rollback: Indexes & Search Vector

### What Can Be Cleanly Reversed:
All index additions can be rolled back online with zero downtime using `DROP INDEX CONCURRENTLY`.

```sql
-- 1. Drop Query Performance Indexes (Online / Zero-Downtime)
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_first_seen_id;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_remote_scope_first_seen;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_country_first_seen;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_category_first_seen;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_salary_min_first_seen;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_active_posted_first_seen;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_title_trgm;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_company_trgm;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_jobs_location_trgm;

-- 2. Drop Filter & Taxonomy Indexes
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_active_discovered_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_categories_gin_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_salary_min_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_seniority_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_country_code_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_remote_scope_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_source_source_job_id_unique;
DROP INDEX CONCURRENTLY IF EXISTS public.jobs_search_vector_idx;

-- 3. Drop New Table Indexes
DROP INDEX CONCURRENTLY IF EXISTS public.tailored_resumes_user_job_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.tailored_resumes_user_updated_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.ai_usage_quotas_user_date_idx;
DROP INDEX CONCURRENTLY IF EXISTS public.ai_usage_quotas_user_idx;

-- 4. Rollback Search Vector Trigger / Column (If installed)
DROP TRIGGER IF EXISTS trg_jobs_search_vector_update ON public.jobs;
DROP FUNCTION IF EXISTS public.jobs_search_vector_update();
ALTER TABLE public.jobs DROP COLUMN IF EXISTS search_vector;
```

### What Cannot Be Undone:
* Disk I/O and CPU spent building the indexes cannot be recovered.
* Any temporary queries that relied on the indexes will revert to sequential scans.

---

## 5. Applied migrations whose rollback lives here, not in the file

**Why this section exists.** `scripts/test-migration-rollback-policy.ts` requires every file in `supabase/migrations` to carry a commented `ROLLBACK` section of its own. That rule applies to a migration *before* it is applied. Three migrations are already applied to production, and `public.schema_migrations` stores a checksum of each migration file body (`scripts/list-pending-migrations.cjs` reads that column), so editing one of those files to add a header would change the ledger for a migration that has already run. Their rollback statements live here instead.

**How an entry is keyed.** An entry is a `###` heading whose text is the migration's **exact filename**, and the undo statement underneath it. The guard reads those headings; a filename that only appears in prose is not an entry. This is not a way around the rule for new work: every migration that has not been applied yet still has to carry its own in-file section, and the guard enforces that.

**What these four did, in one line each.** `20261228c` adds `job_field_provenance` and the `promote_extraction` function; `20261228d` corrects that function and adds `skill_term_alias`; `20261228e_job_reader_priority` adds `job_reader_priority` and `refresh_job_reader_priority`; `20261228e_jobs_lifecycle_audit` puts the `jobs` audit trail behind two triggers on the table itself.

### `20261228c_promote_extraction.sql`

Undo, one autocommit statement each, in this order:

```sql
-- 1. Stop the promotion running: drop the function first, or a call between steps can re-promote.
DROP FUNCTION IF EXISTS public.promote_extraction(uuid, text);

-- 2. Before dropping the provenance table, read it: it is the only record of WHICH job columns this
--    migration filled. Rows with outcome = 'promoted' name the job_id and column_name that were written
--    while the target was empty, so nulling those back is a query, not a guess.
SELECT job_id, column_name, value_text, promoted_at
FROM public.job_field_provenance
WHERE outcome = 'promoted';

-- 3. Clear the values it promoted (review the SELECT above first - this overwrites live job columns).
UPDATE public.jobs j
   SET description = NULL
  FROM public.job_field_provenance p
 WHERE p.job_id = j.id AND p.outcome = 'promoted' AND p.column_name = 'description';
-- repeat for skills, job_type, seniority_level, salary (salary_min/salary_max/currency/salary_period),
-- experience_years (experience_years_min/experience_years_max/experience_years_source).

-- 4. Drop the table (this drops its two indexes and the owned sequence with it).
DROP TABLE IF EXISTS public.job_field_provenance;

-- 5. Drop the column this migration added to public.jobs.
ALTER TABLE public.jobs DROP COLUMN IF EXISTS experience_years_source;
```

NOTE: `jobs.experience_years_source` did not exist in any migration before this one; it exists in production, and step 5 removes it. If anything else has started writing it, keep the column and drop only steps 1-4.

### `20261228d_promote_skills_grounded.sql`

Undo:

```sql
-- 1. Put the previous function back: re-apply the promote_extraction definition from
--    20261228c_promote_extraction.sql (it is a `create or replace`, so this is the whole revert).
--    Do not re-run the rest of that file - it would re-create objects step 3 below is removing.

-- 2. Nothing else in the database depends on the alias table; it holds seed data only.
DROP TABLE IF EXISTS public.skill_term_alias;

-- 3. The function is the only caller of the table, so 1 must precede 2. Revoke after replacing:
REVOKE EXECUTE ON FUNCTION public.promote_extraction(uuid, text) FROM public;
REVOKE EXECUTE ON FUNCTION public.promote_extraction(uuid, text) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.promote_extraction(uuid, text) TO service_role;
```

NOTE: rows this migration already wrote into `job_field_provenance` as `refused` ('term not stated in the posting') are history, not state, and can stay.

### `20261228e_job_reader_priority.sql`

Undo:

```sql
-- 1. Drop the refresh function, so nothing refills the table while it is being removed.
DROP FUNCTION IF EXISTS public.refresh_job_reader_priority(int);

-- 2. Drop the table (this drops job_reader_priority_score_idx with it).
DROP TABLE IF EXISTS public.job_reader_priority;
```

NOTE: the table is derived entirely from `public.user_events` over the last 30 days, so dropping it loses nothing that a later refresh cannot rebuild. The enrichment queue falls back to its previous ordering (missing_count desc, then first_seen_at) as soon as the table is gone, and that ordering is the behaviour that existed before this migration.

### `20261228e_jobs_lifecycle_audit.sql`

Undo, in this order - the trigger first, or the statements below are themselves audited:

```sql
-- 1. Drop the triggers before anything else. While they exist, every UPDATE or DELETE on
--    public.jobs writes an audit row, including the ones steps 5 and 6 would cause.
DROP TRIGGER IF EXISTS trg_jobs_lifecycle_audit ON public.jobs;
DROP TRIGGER IF EXISTS trg_jobs_lifecycle_audit_delete ON public.jobs;

-- 2. Then the functions: dropping a trigger does not drop the function it calls.
DROP FUNCTION IF EXISTS public.jobs_lifecycle_audit();
DROP FUNCTION IF EXISTS public.jobs_lifecycle_audit_delete();

-- 3. The index the card's question needed.
DROP INDEX IF EXISTS public.job_lifecycle_events_source_at_idx;

-- 4. Read what the trigger wrote before removing the vocabulary that names it. Rows with
--    kind = 'closed' and rows with origin = 'trigger' exist only because of this card, and they
--    are the only record of transitions that no timestamp column kept (154,204 of the 155,043
--    expired rows carried no expired_at at all).
SELECT kind, origin, count(*) FROM public.job_lifecycle_events GROUP BY 1, 2 ORDER BY 1, 2;

-- 5. Restore the narrower kind list, after removing the rows that only it allows.
DELETE FROM public.job_lifecycle_events WHERE kind = 'closed' OR origin = 'trigger';
ALTER TABLE public.job_lifecycle_events DROP CONSTRAINT IF EXISTS job_lifecycle_events_kind_check;
ALTER TABLE public.job_lifecycle_events ADD CONSTRAINT job_lifecycle_events_kind_check
  CHECK (kind = any (array['seen','expired','reposted','reactivated','deleted']));

-- 6. Put the two evidence constraints back to their pre-card form: the card dropped the unnamed
--    originals (`job_lifecycle_events_check`, `job_lifecycle_events_check1`) and re-added them
--    widened by `or origin = 'trigger'`. Read the pre-card definition before running these; they
--    are written here as the widened pair minus that clause, which is the form the card replaced.
ALTER TABLE public.job_lifecycle_events DROP CONSTRAINT IF EXISTS job_lifecycle_events_expired_evidence;
ALTER TABLE public.job_lifecycle_events ADD CONSTRAINT job_lifecycle_events_check
  CHECK (kind <> 'expired' OR cardinality(evidence_fetch_ids) > 0);
ALTER TABLE public.job_lifecycle_events DROP CONSTRAINT IF EXISTS job_lifecycle_events_deleted_actor;
ALTER TABLE public.job_lifecycle_events ADD CONSTRAINT job_lifecycle_events_check1
  CHECK (kind <> 'deleted' OR actor IS NOT NULL);

-- 7. The columns, last: dropping them while the trigger was alive would have been audited too.
ALTER TABLE public.job_lifecycle_events DROP COLUMN IF EXISTS origin;
ALTER TABLE public.job_lifecycle_events DROP COLUMN IF EXISTS source_id;
```

NOTE: step 5's DELETE is the one irreversible statement here. Everything else restores a definition; that one discards rows that exist nowhere else, so run the SELECT in step 4 and keep its output before deciding. Leaving the trigger rows in place and keeping only the widened `kind` constraint is a coherent middle state if the audit trail is wanted but the migration is being withdrawn for another reason.
