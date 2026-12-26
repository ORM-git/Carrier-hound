-- The size of a stored posting body, without the body (26 Dec 2026).
--
-- A reader who is neither signed in nor Pro is served `descriptionState` and never the text: the recommended route's
-- masked shape sets `description: ""` for that reader and search does the same, and a guest has no score to make from
-- the body either. The full read ran for them anyway and every body it returned was thrown away. Measured live on build
-- 064a05734, guest, banded, pageSize 50: 50 of 50 rows reported `complete` with `description` length 0, and the read
-- cost 452ms at 10 ids against 897-913ms at 50.
--
-- `char_length` gives that reader the state it needs (`complete` / `snippet` / `empty`) without moving the text. The
-- trim matches the JS side's `text.trim().length`, which is what decides the 400-character snippet floor, so a body of
-- trailing whitespace cannot read as a full posting on one side and a snippet on the other.
--
-- A view rather than a generated column: it rewrites no table and changes no write path, which matters because the
-- ingest side owns `job_descriptions` and is not this change's to touch.
CREATE OR REPLACE VIEW public.job_description_states AS
SELECT
  job_id,
  COALESCE(char_length(btrim(description_text, E' \t\n\r')), 0) AS text_chars
FROM public.job_descriptions;

COMMENT ON VIEW public.job_description_states IS
  'Stored posting body size in characters, for readers who are served the description state but not the text.';

-- The API reaches this view through the service role only. No anon or authenticated grant: nothing in the app reads it
-- from a browser, and the state travels on the row the route already builds.
GRANT SELECT ON public.job_description_states TO service_role;
