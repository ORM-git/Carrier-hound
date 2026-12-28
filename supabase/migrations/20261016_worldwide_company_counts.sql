-- ==============================================================================
-- Migration: Create Worldwide Remote Company Counts View
-- Date: 2026-10-16
-- Scope: public.worldwide_company_counts view
-- Status:    APPLIED - exact apply date not recorded.
--            public.schema_migrations holds a row for this file, backfilled 2026-12-28 from
--            production evidence (view worldwide_company_counts exists). Its applied_at is the
--            backfill time, not the apply time.
--            Its checksum, sha256 90ca5a23d28c2bd79e9088361ab0a3842811e82fcb47994062e0d0154787ae91,
--            is this file's hash at backfill time. Correcting this header changed the file's
--            sha256, so the two no longer match; the edit is comment-only and no executable line
--            changed.
--            The earlier header said the file was not applied. The evidence above says otherwise,
--            so it was either written before the apply or never updated; either way it is wrong
--            now.
--
-- SECURITY & PAID LOCK DISCIPLINE:
-- Why this view does NOT bypass the paid lock on jobs data:
-- 1. Aggregated Metrics Only: It exposes solely the aggregate active job count
--    (COUNT(j.id)) per company. It does NOT expose individual job records,
--    descriptions, salary figures, applicant contact details, or direct ATS apply URLs.
-- 2. Whitelisted Entities Only: Restricted via WHERE clause strictly to companies
--    already publicly visible in the static CareerMonke directory (src/data/companies.json).
--    Guests never see more organizations than they do in the public catalog today.
-- 3. Strict Column Boundary: Exposes only (name, slug, country, active_job_count).
--    All Pro-gated fields remain fully guarded by RLS on public.jobs and the
--    server-verified /api/jobs/pro entitlement endpoint.
-- ==============================================================================

CREATE OR REPLACE VIEW public.worldwide_company_counts AS
SELECT
  c.name,
  c.slug,
  COALESCE(c.country, c.country_code, 'Worldwide') AS country,
  COUNT(j.id)::int AS active_job_count
FROM public.companies c
JOIN public.jobs j ON (j.company_id = c.id OR LOWER(TRIM(j.company)) = LOWER(TRIM(c.name)))
WHERE (j.is_active = true OR j.status = 'active')
  AND (
    j.remote_scope = 'worldwide'
    OR j.remote_eligibility = 'worldwide'
    OR j.location ILIKE '%worldwide%'
    OR j.location ILIKE '%anywhere%'
    OR j.location ILIKE '%global%'
    OR j.location ILIKE '%work from anywhere%'
  )
  AND c.slug IN (
    'openai', 'harvey', 'plaid', 'cohere', 'notion', 'supabase', 'cloudflare', 'databricks',
    'vanta', 'baseten', 'perplexity', 'samsara', 'cursor', 'synthesia', 'temporal', 'sentry',
    'elevenlabs', 'stripe', 'twilio', 'drata', 'gitlab', 'clickhouse', 'snowflake', 'webflow',
    'bitwarden', 'zapier', 'roblox', 'discord', 'midjourney', 'anyscale', 'llamaindex', 'replit',
    'deepgram', 'hopper', 'amplitude', 'coinbase', 'chainguard', 'zscaler', 'toast', 'sierra',
    'langchain', 'posthog', 'planetscale', 'airbnb', 'elastic', 'linear', 'watershed', 'runway',
    'confluent', '1password', 'klaviyo', 'lyft', 'duolingo', 'docker', 'coalition-technologies',
    'datadog', 'modal', 'pinecone', 'intercom', 'clickup', 'character-ai', 'infisical', 'deliveroo',
    'unio-digital', 'credit-wellness-llc', 'instacart', 'secureframe', 'snyk', 'warp', 'flexport',
    'neon', 'anthropic', 'launchdarkly', 'faire', 'sanctuary-computer-inc', 'iapwe', 'ramp'
  )
GROUP BY c.name, c.slug, c.country, c.country_code
HAVING COUNT(j.id) > 0
ORDER BY active_job_count DESC;

-- Grant read access to public and authenticated roles
GRANT SELECT ON public.worldwide_company_counts TO anon, authenticated, service_role;

-- ============================================================================
-- ROLLBACK (run manually in the Supabase SQL editor if this must be undone):
--   DROP VIEW IF EXISTS public.worldwide_company_counts;
--   REVOKE SELECT ON public.worldwide_company_counts FROM anon, authenticated, service_role;
-- ============================================================================
