-- 20270102d_keep_orphan_subscriptions.sql
-- Status: NOT APPLIED - staged for the keeper. One table, one function and one trigger; no existing row, column, policy
-- or index changes.
-- Record after applying: node scripts/record-migration.cjs 20270102d_keep_orphan_subscriptions.sql
--
-- Why (row 258): a cleanup run by hand on 20 Dec 2026 deleted 25 subscriptions in one burst, 10:34:06Z to 10:38:33Z, in
-- three statements, with no backup. The history holds 29 subscription deletes in all; the other 4 were at four separate
-- moments between 18 Nov and 16 Dec. A row whose user_id is null is kept on purpose:
-- 20261031_account_delete_and_private_resumes.sql makes the foreign key ON DELETE SET NULL, so that the row outlives the
-- account. It can be the last evidence that a deleted reader paid and was granted Pro. No code in this repository
-- deletes them, so a check in the app would not have stopped it. This one is in the database.
--
-- What it does:
-- 1. A DELETE that meets a subscription with no user is refused, and the whole statement with it. A row that still has
--    its user is deleted as before. Deleting an account is an UPDATE of user_id here, so it is not affected.
-- 2. When someone deletes one on purpose, the whole row is saved in deleted_subscriptions first, in the same
--    transaction. row_change_history can't bring a row back: it leaves out the provider, the mandate and the metadata.
--
-- On purpose, as one statement (no transaction wrapper is needed):
--   DO $$ BEGIN
--     PERFORM set_config('careermonke.allow_orphan_subscription_delete', 'on', true);
--     DELETE FROM public.subscriptions WHERE id = '<one row>';
--   END $$;
-- The permission ends with that statement, so it cannot be left on.
--
-- To bring one back:
--   INSERT INTO public.subscriptions
--   SELECT (jsonb_populate_record(NULL::public.subscriptions, d.row_data)).*
--     FROM public.deleted_subscriptions d WHERE d.row_id = '<one row>' ORDER BY d.id DESC LIMIT 1;
--
-- On a surface that takes one statement per request, leave out BEGIN and COMMIT and send the rest in order. Until the
-- last statement, the trigger, nothing changes for a delete.

BEGIN;

CREATE TABLE IF NOT EXISTS public.deleted_subscriptions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  deleted_at  timestamptz NOT NULL DEFAULT now(),
  deleted_by  text NOT NULL DEFAULT session_user,
  row_id      uuid NOT NULL,
  row_data    jsonb NOT NULL
);

COMMENT ON TABLE public.deleted_subscriptions IS
  'The whole row of each subscription with no user that was deleted on purpose, saved by trg_keep_orphan_subscriptions so that it can be put back. Service role only.';

ALTER TABLE public.deleted_subscriptions ENABLE ROW LEVEL SECURITY;
-- service_role too: Supabase grants it everything on a new table by default.
REVOKE ALL ON TABLE public.deleted_subscriptions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.deleted_subscriptions TO service_role;

-- SECURITY DEFINER: whoever may delete the row need not be able to write, or remove, the saved copy.
CREATE OR REPLACE FUNCTION public.keep_orphan_subscriptions()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $func$
BEGIN
  IF OLD.user_id IS NULL THEN
    IF coalesce(current_setting('careermonke.allow_orphan_subscription_delete', true), '') <> 'on' THEN
      RAISE EXCEPTION 'Subscription % has no user and is the record of a deleted account, so it is not deleted', OLD.id
        USING HINT = 'See 20270102d_keep_orphan_subscriptions.sql for deleting one on purpose.';
    END IF;
    INSERT INTO public.deleted_subscriptions (row_id, row_data) VALUES (OLD.id, to_jsonb(OLD));
  END IF;
  RETURN OLD;
END;
$func$;

REVOKE ALL ON FUNCTION public.keep_orphan_subscriptions() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_keep_orphan_subscriptions ON public.subscriptions;
CREATE TRIGGER trg_keep_orphan_subscriptions
  BEFORE DELETE ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION public.keep_orphan_subscriptions();

COMMIT;

-- Read-only check after applying (one row, tgenabled = 'O'):
--   SELECT tgname, tgenabled FROM pg_trigger WHERE tgname = 'trg_keep_orphan_subscriptions';
--
-- ROLLBACK (run manually if this must be undone; copy deleted_subscriptions out first, it can hold the only copy of a row):
--   DROP TRIGGER IF EXISTS trg_keep_orphan_subscriptions ON public.subscriptions;
--   DROP FUNCTION IF EXISTS public.keep_orphan_subscriptions();
--   DROP TABLE IF EXISTS public.deleted_subscriptions;
