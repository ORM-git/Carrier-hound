# Job moderation: hide and unhide a job

The code for this ships inert. `src/lib/admin/jobModeration.ts` probes for `jobs.hidden` before it writes anything, and
`/api/admin/jobs/moderation` answers `available: false` with the reason "the job moderation migration has not been
applied" until the statements below are run. Nothing here has been run against production.

Hiding has to drop a job out of **every** surface that shows it. Measuring the reads showed that in the production
configuration they do not go through `jobs_public` at all: the service key is present, so the feed, search, the radar
drawer, the Pro detail read, the ticker and top 10 query `jobs` directly. `jobs_public` is the fallback for a keyless
deployment.

So there are two read-side pieces, and both are needed:

1. `src/lib/jobs/visibility.ts` - a cached probe for `jobs.hidden` and one `applyHiddenFilter`, wired into every `jobs`
   read (search including both RPC shapes, recommended, the radar drawer, the Pro detail read and its bulk unlock, the
   ticker). With no column it adds nothing and the query is byte-identical, so this ships before the DDL safely.
2. The `jobs_public` predicate in statement 6 below, which covers the keyless path.

## Statements for the owner, in order, one at a time

### 1. The flag itself

```sql
alter table public.jobs add column if not exists hidden boolean not null default false;
```

Additive, with a default, so every existing row is `false` and every existing query keeps working. This is the only
statement the code needs to stop being inert.

### 2. When it was hidden

```sql
alter table public.jobs add column if not exists hidden_at timestamptz;
```

### 3. Why, in the admin's words

```sql
alter table public.jobs add column if not exists hidden_reason text;
```

### 4. Who hid it

```sql
alter table public.jobs add column if not exists hidden_by uuid;
```

Deliberately not a foreign key: an admin row that is deleted later must not take the moderation history with it, and the
audit log is the authority on who did what in any case.

### 5. Finding the hidden ones

```sql
create index concurrently if not exists jobs_hidden_at_idx on public.jobs (hidden_at desc) where hidden = true;
```

Partial, so it indexes only the hidden rows - a handful against 680k. `concurrently` means it does not lock the table;
it also cannot run inside a transaction block, so run it on its own.

### 6. Take hidden jobs out of the public view

This is the statement that covers the keyless deployment. The production reads are covered by the code in
`src/lib/jobs/visibility.ts`; this one keeps the fallback path honest too. It is the view's current definition (read from `pg_get_viewdef` at
11:45 IST on 13 Dec) with one predicate added. Grants survive `create or replace view` because the column list and types
are unchanged.

```sql
create or replace view public.jobs_public as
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
        END AS salary_period,
    jobs.city,
    jobs.city_source,
    jobs.city_metro,
    jobs.city_status
   FROM jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true
   AND jobs.hidden IS NOT TRUE;
```

If the view has changed since 11:45 today, do not run this text: re-read `pg_get_viewdef('public.jobs_public'::regclass, true)`
and add `AND jobs.hidden IS NOT TRUE` to its `WHERE jobs.is_active = true` line instead.

### Undo

```sql
create or replace view public.jobs_public as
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
        END AS salary_period,
    jobs.city,
    jobs.city_source,
    jobs.city_metro,
    jobs.city_status
   FROM jobs
     CROSS JOIN LATERAL ( SELECT COALESCE(( SELECT auth.role() AS role), ''::text) = 'service_role'::text OR COALESCE(( SELECT s.status = 'in_grace_period'::text AND s.grace_period_end > now() OR (s.status = ANY (ARRAY['active'::text, 'trialing'::text])) AND (s.current_period_end IS NULL OR s.current_period_end > now())
                   FROM subscriptions s
                  WHERE s.user_id = (( SELECT auth.uid() AS uid))
                  ORDER BY s.created_at DESC
                 LIMIT 1), false) AS is_paid) viewer
  WHERE jobs.is_active = true;;
```

then drop the index and the four columns. Undoing the view statement alone makes hidden jobs public again while the
column and the panel stay - which is the safe direction to be wrong in.

## What the code does today

- `moderationAvailable()` probes `select hidden from jobs limit 1`, caches the answer for five minutes, and answers
  unavailable on a missing column **and** on any other error. A probe that cannot confirm the column must never light up
  a button that writes to it.
- `setJobHidden()` refuses with 409 and a message naming this migration while the probe says unavailable. It requires a
  reason to hide (max 280 characters), records the admin's user id on the row, and clears all three audit fields on
  unhide so a published job never carries a stale reason.
- `POST /api/admin/jobs/moderation` audits first and **fails closed**: a moderation write with no audit row is a hidden
  job nobody can account for, so if the entry cannot be written the job is not touched and the route answers 503. A
  malformed request is refused before the audit, so no audit row claims an attempt that never happened.
- The panel section (`src/app/admin/jobs/JobModerationSection.tsx`) reads the same `available` flag and renders the
  reason instead of a form until statement 1 lands, so there is no button that fails on submit.
