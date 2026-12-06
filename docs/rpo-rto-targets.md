# Recovery Point & Recovery Time Objectives (RPO / RTO Targets)

Grounded in [disaster-recovery.md](disaster-recovery.md), this document defines concrete proposed
Recovery Point Objectives (RPO — maximum tolerable data loss window) and Recovery Time Objectives
(RTO — maximum tolerable downtime) for CareerMonke based on the current infrastructure topology.

Any commercial target, budget threshold, or external operational parameter that cannot be verified
directly from the repository code is explicitly flagged as **`[OWNER TO CONFIRM]`**.

---

## 1. Architectural Baseline & Tier Grounding

| Layer | Service / Host | Current Repository Configuration & Constraints |
| --- | --- | --- |
| **Frontend & Functions** | Netlify (`careermonke.com`) | Next.js 14 App Router statically exported (`output: "export"`, published to `out/`). Serverless backend functions in `netlify/functions/`. Instant edge rollbacks available. |
| **Database (PostgreSQL)** | Supabase (plan tier **not established by the repo**) | Managed PostgreSQL. **The Free plan has NO automatic backups** (manual export with the Supabase CLI `db dump` only). Automatic daily backups need a paid plan (Pro keeps 7 days). Point-in-Time Recovery (PITR) is a separate paid add-on on Pro and above (about \$100/month per 7 days of retention). Source: https://supabase.com/docs/guides/platform/backups and https://supabase.com/pricing. `[OWNER TO CONFIRM: current project plan tier and whether daily backups or PITR are enabled]` |
| **Database Schema** | Git repository + Supabase | Schema migrations version-controlled under `supabase/migrations/*.sql` and recorded in `_migration_ledger` via `scripts/record-migration.cjs`. |
| **Cache & Rate Limits** | Upstash Redis | Stateless ephemeral rate limiting and distributed locks. Designed to rebuild on traffic. |
| **Secrets & Credentials** | Netlify + GitHub Actions | Environment variables managed in provider settings; master secrets held in owner's encrypted password manager. |

---

## 2. Proposed RPO (Recovery Point Objective) Targets

RPO measures the maximum acceptable age of files or database records that must be recovered from backup storage for normal operations to resume if an outage or corruption occurs.

| Asset / Data Store | Current Baseline | Proposed Target RPO | Justification & Recovery Mechanism | Owner Confirmation Status |
| --- | --- | --- | --- | --- |
| **Application Code & Assets** | Git (`main` branch) | **0 seconds** | All production code is committed to GitHub `main`. Netlify builds deterministically from commit SHAs. | Verified from repo |
| **Database Schema & Policies** | `supabase/migrations/*.sql` | **0 seconds** | All 70+ SQL migrations and RLS policies are versioned in Git and tracked in `_migration_ledger`. | Verified from repo |
| **Database User & Transaction Data** (Resumes, Profiles, Applications, Subscriptions, Addon Credits) | **Free plan: no automatic backup (RPO unbounded, only manual `db dump` exports).** Paid plan: Supabase daily backups (once every 24 hours, Pro retains 7 days) | **≤ 24 hours** *(Pro daily backups)*<br><br>**≤ 2 minutes** *(Pro + PITR add-on)* | On the Free plan nothing is backed up automatically, so a disaster loses everything since the last manual export. With a paid plan, daily backups mean up to 24 hours of new user data could be lost.<br><br>*PITR add-on*: WAL archiving every 2 minutes in the worst case. Enabling PITR replaces daily backups. | **`[OWNER TO CONFIRM]`**: Confirm the plan tier, and whether a 24h data loss window is acceptable for launch or Pro (plus PITR) is approved. |
| **Ephemeral Cache & Rate Limits** | Upstash Redis REST | **N/A (0 seconds impact)** | Intentionally ephemeral. Rate-limiting token buckets and locks re-accumulate naturally on user traffic. | Verified from repo ([disaster-recovery.md](disaster-recovery.md#what-we-are-recovering)) |
| **Config & Secrets** | GitHub Secrets + Netlify Env | **0 seconds** | Master credentials stored in owner password manager; re-applied on project recreate. | **`[OWNER TO CONFIRM]`**: Confirm master secrets backup vault exists. |

---

## 3. Proposed RTO (Recovery Time Objective) Targets

RTO measures the duration of time and service level within which a business process must be restored after a disruption.

| Incident Scenario | Target RTO | Step-by-Step Recovery Path | Verification Mechanism | Owner Confirmation Status |
| --- | --- | --- | --- | --- |
| **Scenario 1: Site Down, Database Healthy**<br>*(Broken deploy, CDN outage, bad edge bundle)* | **≤ 15 minutes** | Netlify 1-click rollback in dashboard to previous green deploy, or CLI deploy: `npx netlify deploy --prod`. | HTTP 200 on `/api/health` and `/`; run `npx tsx scripts/smoke-post-deploy.ts`. | Verified from repo |
| **Scenario 2: Upstash Redis Lost / Degraded**<br>*(Rate-limiting service unavailable)* | **≤ 15 minutes** | Provision fresh database in Upstash Console, copy `UPSTASH_REDIS_REST_URL` and `TOKEN` to Netlify env vars, trigger deploy. Rate limiter also supports in-memory fallback. | `/api/jobs/search` responds with HTTP 200; ratelimit headers present. | Verified from repo |
| **Scenario 3: Database Corrupted (In-Place Restore)**<br>*(Bad migration, accidental data drop, DB remains accessible)* | **≤ 1 hour** | On a paid plan the owner restores the latest clean daily backup (or a PITR point if the add-on is on) in the Supabase Dashboard (Database > Backups). The Free plan has no platform backup to restore. | Run `supabase/scripts/reconciliation.sql` and `npx tsx scripts/suite-runner.ts`. | **`[OWNER TO CONFIRM]`**: Dependent on Supabase automated backup provisioning speed on current plan. |
| **Scenario 4: Catastrophic DB Loss (Fresh Project Replay)**<br>*(Supabase project destroyed, region loss, or unrecoverable corruption)* | **≤ 2 hours** | 1. Owner provisions fresh Supabase project (10m).<br>2. Update `NEXT_PUBLIC_SUPABASE_URL`, anon key, and service role key in Netlify & GitHub secrets (15m).<br>3. Replay `supabase/migrations/*.sql` in lexical order and record via `scripts/record-migration.cjs` (35m).<br>4. Run reconciliation & suite tests (20m).<br>5. Trigger Netlify production redeploy (15m). | Full pass on `npx tsx scripts/suite-runner.ts`, `/api/health/ready` returns 200, and `reconciliation.sql` shows 0 discrepancies. | **`[OWNER TO CONFIRM]`**: Confirm owner availability and access to manage Supabase project creation. |

---

## 4. RPO / RTO Comparison: Free Plan vs. Pro Plan (with PITR add-on)

| Capability | Supabase Free Plan | Supabase Pro Plan (from \$25/mo; PITR is a paid add-on) |
| --- | --- | --- |
| **Backup Frequency** | **None automatic** (manual `db dump` only) | Daily backup; with the PITR add-on, continuous WAL archiving (daily backups stop) |
| **Database Data RPO** | **Unbounded** (since the last manual export) `[OWNER TO CONFIRM]` | **≤ 24 hours** (daily backups), **~2 minutes** worst case with the PITR add-on |
| **Backup Retention** | None | 7 days of daily backups; PITR retention is 7, 14 or 28 days (priced per period) |
| **Database Restore RTO** | Not measured; no platform backup to restore | Not measured; a restore drill has not been run (see the DB sheet, row 1) |
| **Compute / Inactivity Pause** | Pauses after 7 days of inactivity | Never pauses; dedicated compute |
| **Commercial Suitability** | Pre-launch / Development | Production live with paying subscribers |

---

## 5. Owner Decision Points (`OWNER TO CONFIRM`)

The following operational decisions require sign-off by the application owner:

1. **`[OWNER TO CONFIRM]` Production Tier Upgrade**:
   - The Free plan has no automatic backups, so everything since the last manual export is lost in a total database disaster. Confirm the plan tier and whether upgrading to Supabase Pro (from \$25/mo, daily backups kept 7 days) is approved, and whether the PITR add-on (about \$100/month per 7 days of retention, RPO about 2 minutes) is wanted before live billing launch.
2. **`[OWNER TO CONFIRM]` Automated Off-site Backup Dump**:
   - Evaluate setting up a scheduled GitHub Action or cron that runs `pg_dump` daily and encrypts/uploads artifacts to independent cloud storage (e.g., Cloudflare R2 / AWS S3) to remove single-vendor dependency on Supabase platform backups.
3. **`[OWNER TO CONFIRM]` Incident Escalation & Response SLA**:
   - Designate primary and secondary on-call contacts for P1 outages (currently owner Binit Kumar).
4. **`[OWNER TO CONFIRM]` Quarterly DR Drill Schedule**:
   - Rehearse Scenario 1 (site rollback) and Scenario 4 (fresh project replay) quarterly as detailed in [dr-runbook.md](dr-runbook.md).
