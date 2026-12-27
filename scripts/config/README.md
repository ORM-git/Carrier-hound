# Scheduled board config

`companies-scheduled.json` in this directory **is** the schedule. The scheduled ingest reads this file
(`scripts/ingest.ts:1206`) and nothing else, so an entry here runs and a board without one does not, whatever the
`companies` table says.

That table holds roughly 32,000 rows with `enabled = true` while this file holds roughly 20,700 entries. The gap is
expected: the table is every company we know about, the file is the subset the cron fetches. Do not read the two
numbers as a board outage.

Two rules this file lives by:

- **Every entry must be `enabled: true`.** `scripts/test-ingest-board-scale.ts` enforces it. A dead board is
  **removed** and recorded in `docs/dead-boards.md`, never left here switched off.
- **A 404 on the old slug is not a dead employer.** Check the company's own careers page first: if the board moved,
  the fix is a new entry with the new target, not a deletion. `ashby-lotus` was lost and restored that way on
  2026-12-20.

JSON has no comments, and this file is read with `JSON.parse`, so a comment added here would break every scheduled
run. This README is the note instead.
