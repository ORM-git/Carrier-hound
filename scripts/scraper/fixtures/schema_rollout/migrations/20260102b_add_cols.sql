-- Fixture migration b.
-- Status: NOT APPLIED - owner runs this after review.

ALTER TABLE public.widgets ADD COLUMN IF NOT EXISTS color text, ADD COLUMN size integer;
CREATE INDEX widgets_name_idx ON public.widgets (name);
ALTER TABLE public.gadgets ADD COLUMN weight numeric;
