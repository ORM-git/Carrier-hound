-- 20270102e_funnel_events_payment_completed.sql
-- Status: NOT APPLIED - staged for the keeper. One CHECK gains a value and one partial unique index is added; no row,
-- column, policy or grant changes.
-- Record after applying: node scripts/record-migration.cjs 20270102e_funnel_events_payment_completed.sql
--
-- Why (1 Jan 2027): funnel_events held 1,305 rows and no payment. The server reports every granted payment to PostHog,
-- and this table refused the name, so our own funnel could not show a single paid conversion.
--
-- Order: apply this first, then deploy the code. The other way round, each payment in between is refused here, kept in
-- failed_events, and written by the replay once this is in.
--
-- Once per payment: a webhook, its retry and a replay can all meet the same payment. payment_id is there only when it is
-- not the order id: every cycle of an auto-renew plan shares one order id.
--
-- On a surface that takes one statement per request, leave out BEGIN, COMMIT and the two SET LOCAL lines and send the rest
-- in order. Each statement is safe alone.
--
-- The browser cannot send this event. It is not in the lists of src/lib/analytics/funnel.ts or src/app/api/track/route.ts.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

ALTER TABLE public.funnel_events
  DROP CONSTRAINT IF EXISTS funnel_events_event_check,
  ADD CONSTRAINT funnel_events_event_check CHECK (
    event IN (
      'signup_started',
      'signup_completed',
      'onboarding_started',
      'onboarding_completed',
      'onboarding_resume_upload',
      'apply_started',
      'apply_completed',
      'payment_completed'
    )
  );

CREATE UNIQUE INDEX IF NOT EXISTS funnel_events_one_per_payment
  ON public.funnel_events ((COALESCE(metadata ->> 'payment_id', metadata ->> 'order_id')))
  WHERE event = 'payment_completed';

COMMIT;

-- Read-only check after applying (the definition must name payment_completed, and the index must be there):
--   SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'funnel_events_event_check';
--   SELECT indexdef FROM pg_indexes WHERE indexname = 'funnel_events_one_per_payment';
--
-- ROLLBACK (run manually if this must be undone). The constraint cannot come back while a payment row is stored, so the
-- rows are copied out and deleted first:
--   DROP INDEX IF EXISTS public.funnel_events_one_per_payment;
--   DELETE FROM public.funnel_events WHERE event = 'payment_completed';
--   ALTER TABLE public.funnel_events DROP CONSTRAINT IF EXISTS funnel_events_event_check;
--   ALTER TABLE public.funnel_events ADD CONSTRAINT funnel_events_event_check CHECK (event IN ('signup_started',
--     'signup_completed', 'onboarding_started', 'onboarding_completed', 'onboarding_resume_upload', 'apply_started',
--     'apply_completed'));
