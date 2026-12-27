-- ============================================================================
-- PROPOSAL ONLY. STATUS: NOT APPLIED. Checklist row #30 (employer facts and provenance).
-- Owner applies after review. One nullable column: which source field supplied the fact
-- (e.g. 'jsonld:Organization.headquarters'). Additive, no default, no data change.
-- NOT written by anything yet: enrichment now sets CompanyFact.sourceField in memory only. Persisting it needs a
-- canary-spec change (the canary asserts the exact column set), which is a separate reviewed patch.
-- ============================================================================
ALTER TABLE public.company_profile_facts
  ADD COLUMN IF NOT EXISTS source_field text;

-- ROLLBACK:
--   ALTER TABLE public.company_profile_facts DROP COLUMN IF EXISTS source_field;
