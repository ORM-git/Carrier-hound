-- Fixture migration a: base table, index, function, trigger.
-- A function body, a comment and a string below each contain fake DDL that must not be registered.

CREATE TABLE IF NOT EXISTS public.widgets (
  id        uuid PRIMARY KEY,
  name      text NOT NULL,
  owner_id  uuid REFERENCES public.owners(id),
  CONSTRAINT widgets_name_len CHECK (char_length(name) > 0)
);

CREATE INDEX IF NOT EXISTS widgets_name_idx ON public.widgets (name);

CREATE OR REPLACE FUNCTION public.touch() RETURNS trigger LANGUAGE plpgsql AS $fn$
BEGIN
  CREATE TABLE inside_body (x int);
  RETURN NEW;
END;
$fn$;

CREATE TRIGGER widgets_touch BEFORE UPDATE ON public.widgets FOR EACH ROW EXECUTE FUNCTION public.touch();

-- CREATE TABLE commented_out (x int);
COMMENT ON TABLE public.widgets IS 'has; a semicolon CREATE TABLE fake (x int)';
