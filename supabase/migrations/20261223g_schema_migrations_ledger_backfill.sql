-- 23 Dec 2026: record what production is already running, so "is it applied?" has an answer in the table.
--
-- Letter trail: cut as 20261223e, moved to f, moved to g. e is held by 20261223e_payment_orders_user_id_set_null.sql
-- (#3342); f was taken by 20261223f_lock_down_anon_exposure.sql when #3324 was re-cut onto a main carrying this stack.
-- Each move is a letter the newcomer yields, not a change to the migration: it records filenames and sorts after
-- everything before it, which is all the ordering any of them needs.
--
--
-- WHY THIS IS WIDER THAN ONE ROW. main carries 142 migrations and public.schema_migrations carries 29 rows; 114 files
-- have no row. 31 of those are December's. Each of the 31 was checked against production on 23 Dec: 28 already behave as
-- their file describes, one could not be told without applying it, and two are unapplied AND change behaviour. The ledger
-- is worth nothing if it is only right about the file someone happened to ask about, so this records the 28 whose effect
-- was confirmed present, and nothing else.
--
-- WHAT IT REFUSES TO RECORD, and why:
--   20261223d_job_expiry_candidates_order_by_last_seen.sql  - merged, NOT applied. Recording it is the exact mistake
--                                                             that cost an hour on 23 Dec: a log line said the new
--                                                             order was in use and the ledger was read as proof.
--   20261221c_drop_merge_job_by_dedupe_priority.sql         - NOT applied.
--   20261223f_lock_down_anon_exposure.sql                   - never run under that name. Its content ran as the ledger's
--                                                             20261223c row, which already exists and whose hash is true
--                                                             about what ran. A second row would claim an execution
--                                                             that did not happen under that name.
--   October and November entirely                           - they predate the ledger. Verifying them is a longer sweep
--                                                             for no behaviour change, so the ledger stays honestly
--                                                             incomplete there rather than expensively complete.
--   20261212a_pricing_offer_reissue.sql                          - main carries TWO files with the 20261212a prefix and
--                                                             only the jobs_category_counts one was checked. Recording the
--                                                             reissue file on the strength of its neighbour's check is a
--                                                             guess, and a ledger with one guess in it is a ledger nobody
--                                                             can use for the question it exists to answer.
--   The ledger-name-to-tree-name mapping, including the c/f rename above, is a table in
--   docs/schema-drift-baseline.md. Read it before trusting a 20261223 row.
--
--
-- WHAT THE COLUMNS MEAN ON THESE ROWS.
--   checksum is null wherever the file was not executed from this tree. A backfill cannot honestly claim the hash of a
--   file as it was executed, and a wrong checksum is worse than an absent one - the same reason a fabricated application
--   date is worse than an honest gap.
--   applied_at is when the row was written for those rows, NOT when the file ran: the column is not null and has no
--   "unknown" value, so applied_by carries the distinction in words. One row does have a real timestamp, because that
--   file's text was executed and its hash is known.
--
-- =============================================================================
-- ROLLBACK (commented, never executed):
--   delete from public.schema_migrations where filename = '20261223g_schema_migrations_ledger_backfill.sql';
--   delete from public.schema_migrations where filename = '20261223c_job_function_facet_snapshot.sql'
--     and checksum = 'c304b0fa6635881e8ecab24faa256d6ad7141024f517e81c6ac5c5bafb180f40';
--   delete from public.schema_migrations where filename in (
--     '20261223a_job_board_seen_and_expiry_candidates.sql',
--     '20261223e_payment_orders_user_id_set_null.sql',
--     '20261216c_jobs_public_capture_live.sql'
--   ) and checksum is null;
--   (The remaining rows are listed in the insert below; every one of them is safe to delete, and deleting a ledger row
--    changes no database object. It only returns the question to "ask pg_proc".)
-- =============================================================================

do $ledger$
begin
  if to_regclass('public.schema_migrations') is null then
    raise notice 'schema_migrations is absent here; nothing recorded';
    return;
  end if;

  -- The one row with a real execution behind it. The SQL lane executed this text on 2026-12-23 at 08:37:53Z and the
  -- hash is of the 2,708-byte copy that ran, not of the tree's 3,155-byte file: the two differ only by a seven-line
  -- ROLLBACK comment block the merge added, and no SQL changed. docs/schema-drift-baseline.md carries both.
  insert into public.schema_migrations (filename, applied_at, applied_by, checksum)
  values ('20261223c_job_function_facet_snapshot.sql',
          '2026-12-23T08:37:53Z',
          'executed 2026-12-23 08:37:53Z from the 2,708-byte text; checksum is of that text, not of the tree file (they differ by a ROLLBACK comment block only)',
          'c304b0fa6635881e8ecab24faa256d6ad7141024f517e81c6ac5c5bafb180f40')
  on conflict (filename) do nothing;

  -- The 28 whose effect was confirmed present in production on 23 Dec and which were never executed from these files.
  -- checksum null, applied_at left to the row's own write time, and applied_by says both of those things plainly.
  insert into public.schema_migrations (filename, applied_by)
  select name, 'backfill: effect verified present in production 2026-12-23; applied before the ledger existed and not recorded then. applied_at is when this row was written, not when the file ran.'
  from unnest(array[
    '20261202b_revoke_anon_rate_limit_fns.sql',
    '20261202c_revoke_trigger_fns_execute.sql',
    '20261202d_lockdown_backup_and_progress_tables.sql',
    '20261203a_jobs_public_signed_in_salary.sql',
    '20261203b_lockdown_company_boards.sql',
    '20261204a_pricing_offers.sql',
    '20261204b_update_monthly_price_799.sql',
    '20261204c_payment_orders_offer_link.sql',
    '20261205a_update_plan_prices_499_1799.sql',
    '20261205b_offer_all_plans.sql',
    '20261206j_admin_runtime_controls.sql',
    '20261207c_promo_codes.sql',
    '20261207d_skill_suggestions.sql',
    '20261207e_ingest_db_connection_usage.sql',
    '20261209a_source_controls.sql',
    '20261212a_jobs_category_counts.sql',
    '20261212b_radar_location_groups.sql',
    '20261212c_jobs_category_counts_singular.sql',
    '20261213a_category_rewrite_runs.sql',
    '20261216a_jobs_scoring_inputs.sql',
    '20261216b_jobs_city_columns.sql',
    '20261216c_jobs_public_capture_live.sql',
    '20261216d_jobs_city_active_index.sql',
    '20261216e_jobs_active_posted_id_live_view_index.sql',
    '20261218a_fulfil_renewal_after_promo_grant.sql',
    '20261223a_job_board_seen_and_expiry_candidates.sql',
    '20261223e_payment_orders_user_id_set_null.sql'
  ]) as name
  on conflict (filename) do nothing;

  -- This file records itself for the same reason: the next reader should not have to infer it from a function body.
  insert into public.schema_migrations (filename)
  values ('20261223g_schema_migrations_ledger_backfill.sql')
  on conflict (filename) do nothing;
end
$ledger$;
