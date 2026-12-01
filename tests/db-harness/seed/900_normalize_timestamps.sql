-- SYNTHETIC test fixture for the offline DB harness (scripts/db-harness.ts).
-- Determinism: migrations and triggers fill some timestamp columns from their apply-time clock default. This resets
-- every such value written during setup (after 2026-11-15, i.e. not a fixed seed date) to the fixed harness date, with
-- user triggers off so the reset itself writes no new rows. Seed dates are all <= 2026-11-01 or in 2099.
do $$
declare
  r record;
begin
  for r in
    select c.table_name, c.column_name
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and c.is_generated = 'NEVER'
      and c.data_type like 'timestamp%'
      and (c.column_default ilike '%now%' or c.column_default ilike '%current_timestamp%')
    order by c.table_name, c.column_name
  loop
    execute format('alter table public.%I disable trigger user', r.table_name);
    execute format(
      'update public.%I set %I = timestamptz %L where %I > timestamptz %L and %I < current_date + 2',
      r.table_name, r.column_name, '2026-11-01 00:00:00+00', r.column_name, '2026-11-15 00:00:00+00', r.column_name
    );
    execute format('alter table public.%I enable trigger user', r.table_name);
  end loop;
end $$;
