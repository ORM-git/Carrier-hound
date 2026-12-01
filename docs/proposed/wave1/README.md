# Wave 1 (sheet-2026-11-27, live-verified 2026-12-01)

- Input: master Sheet "Companies" tab, 16,355 rows. 176 rows are known ATS board URLs; 162 verified live (HTTP 200 with at least 1 usable posting), 13 empty boards, 1 not found. One request per board, serial, 1 request per second per host, no 429 seen.
- Registry: +155 rows (`enabled: false`, as the planner always writes them). 3 skipped as already present, 1 conflict (hopper token differs), 3 smartrecruiters rows are not supported by the registry schema.
- Scheduled list (`scripts/config/companies-scheduled.json`): NOT in this PR (held in a separate PR until shard durations are known). Planned: +150 appended at the end (`enabled: true`). Appending keeps every existing board on its current shard. 2 were already listed. 3 Ashby tokens stay out of this list because the list validator allows only letters, digits, dash and underscore (ashby-flagright.com, ashby-henry.ai, ashby-resilience%20care); they are in the registry as `enabled: false`.
- `live_evidence_2026-12-01.json` keeps the first 3 postings per board with id/title/url only. The full lists were fetched and not stored.
- Rollback: `DRY_RUN_ONLY.rollback.json` for the registry; for the scheduled list, delete the last 150 entries (ids listed in `DRY_RUN_ONLY.plan.json`, action add).
- Approval: `approval.json` (owner WhatsApp 2026-12-01 14:44 IST). Nothing here sets a flag or touches the database.
