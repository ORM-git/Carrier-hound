-- ============================================================================
-- Migration: 20261203b_lockdown_company_boards.sql
-- Purpose:   3 Dec 2026 security finding: public.company_boards (ATS type, board slug, company_id, last_job_count,
--            health) was readable by the anon key through PostgREST, via the policy "company_boards_public_read"
--            (20261001) and default table grants. That bypasses company masking.
-- Check:     No src/ route, page or browser client reads company_boards. Only service-role code does:
--            scripts/ingest.ts, scripts/discovery.ts, scripts/enrich-company-profiles.ts,
--            scripts/inventory-company-profiles.ts (src/lib/company-profile/inventoryStore.ts, called only from
--            that script with the service key). Python scraper and workflows do not touch it.
-- Effect:    Drop the anon-readable policy, keep RLS enabled, REVOKE ALL from PUBLIC, anon, authenticated.
--            service_role keeps access (it bypasses RLS and keeps its grants). No data change.
-- Idempotent.
-- ============================================================================
do $$
begin
  if to_regclass('public.company_boards') is not null then
    alter table public.company_boards enable row level security;
    drop policy if exists "company_boards_public_read" on public.company_boards;
    revoke all on table public.company_boards from public, anon, authenticated;
  end if;
end $$;

-- ============================================================================
-- ROLLBACK (not recommended; it re-exposes the table to the anon key):
-- GRANT SELECT ON public.company_boards TO anon, authenticated;
-- CREATE POLICY "company_boards_public_read" ON public.company_boards FOR SELECT USING (enabled = true);
-- ============================================================================
