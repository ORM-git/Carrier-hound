# jobs.company beside companies.name (Database row 65, normalization)

`public.jobs.company` (text) duplicates `public.companies.name`, with a nullable `jobs.company_id` link. This is a
deliberate read-speed trade: feeds and search read the name from `jobs` without a join. The cost is that a company
rename must reach two places. Status: **documented and guarded, not removed.** The row stays PARTIAL.

## Who writes companies.name today (verified by `scripts/test-company-name-writers.ts`)

| writer | how | rename risk |
|---|---|---|
| `scripts/ingest.ts` | inserts a company row when a job's company is new | none, insert only |
| `src/lib/companies/logoQueue.ts` | inserts a company row for a logo target | none, insert only |
| `scripts/discovery.ts` | `upsert(... onConflict: 'slug')` with the discovered name | **can change the name of an existing company without touching jobs.company** |

No admin or API path renames a company. The only way the two copies drift is the discovery upsert (or SQL run by hand).

## Drift audit (read-only)

`docs/audits/company-name-drift.sql`. The owner can run it any time; it writes nothing. It counts linked jobs whose
`jobs.company` differs from `companies.name` (case and whitespace folded) and lists the top 20 companies by affected jobs.
A non-zero count is expected after a discovery rename until a refresh runs. Fixing drift is a data change, so it is
not automated here.

## Guard

`scripts/test-company-name-writers.ts` fails when a new file starts writing to `companies` (insert, upsert or update).
Adding a writer means deciding how `jobs.company` follows, then adding the file to the table above and to the guard.
