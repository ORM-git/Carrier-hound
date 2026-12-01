-- SYNTHETIC test fixture for the offline DB harness (scripts/db-harness.ts). Local GoTrue users only.
-- The emails and the password are the ones the existing DB suites already hardcode (test-admin-suite.ts,
-- verify-top10-score-consistency.js); they exist only in this throwaway local database. Fixed bcrypt salt and fixed
-- timestamps keep the dump identical across setups.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change
)
select
  '00000000-0000-0000-0000-000000000000'::uuid,
  md5('harness-user-' || u.handle)::uuid,
  'authenticated',
  'authenticated',
  u.email,
  extensions.crypt('TestPassword123!', '$2a$10$harnessharnessharnessu'),
  timestamptz '2026-11-01 00:00:00+00',
  '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb,
  timestamptz '2026-11-01 00:00:00+00',
  timestamptz '2026-11-01 00:00:00+00',
  '', '', '', ''
from (values
  ('admin', 'xbsuryakant@gmail.com'),
  ('free',  'xbsuryakant+free@gmail.com'),
  ('pro',   'xbsuryakant+test@gmail.com'),
  ('four',  'harness-user-4@harness.example')
) as u(handle, email)
order by u.handle;

insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select
  md5('harness-identity-' || u.id)::uuid,
  u.id,
  u.id::text,
  jsonb_build_object('sub', u.id::text, 'email', u.email, 'email_verified', true),
  'email',
  timestamptz '2026-11-01 00:00:00+00',
  timestamptz '2026-11-01 00:00:00+00',
  timestamptz '2026-11-01 00:00:00+00'
from auth.users u
where u.id in (select md5('harness-user-' || h)::uuid from unnest(array['admin', 'free', 'pro', 'four']) as h)
order by u.id;
