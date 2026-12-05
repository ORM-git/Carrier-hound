-- Fixture migration c. Its header mentions 20260102b (NOT APPLIED), which must not mark this file.

CREATE TABLE IF NOT EXISTS public.widgets (
  id   uuid PRIMARY KEY,
  name varchar(80)
);

CREATE OR REPLACE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END; $$;

DROP INDEX IF EXISTS public.widgets_name_idx;

CREATE POLICY widgets_owner_read ON public.owners FOR SELECT USING (true);
