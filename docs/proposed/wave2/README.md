# Wave 2 (discovered from the Sheet's company websites, live-verified 2026-12-01)

- Method: 14,016 Sheet rows with a plain company website were fetched once each (robots.txt first, one request per site, no retries, identifying user agent). 1,081 pages showed an ATS link or embed. 655 distinct greenhouse/lever/ashby boards were checked live (serial, 1 request per second per host, no 429/403): 543 had jobs, 28 were empty, 32 returned 404, 52 were already listed.
- The 543 boards with jobs went through the verified-board pipeline (504 companies, 37 duplicates, 2 greenhouse links without a board token) and the registry planner on top of wave 1: add 501, conflict 3 (same company, different board token; held).
- `csv_row_to_sheet_row.json` maps each pipeline row to its row in the Sheet "Companies" tab. `live_evidence_2026-12-01.json` keeps the first 3 postings per board (id, title, url only).
- Registry rows are `enabled: false`. The scheduled list is a separate PR (held). 16 tokens with characters the list validator rejects are not in that list.
- Rollback: `DRY_RUN_ONLY.rollback.json`. Approval: `approval.json` (owner WhatsApp 2026-12-01 14:44 IST). Nothing here sets a flag or touches the database.
