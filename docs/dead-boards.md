# Dead boards

Boards whose ATS endpoint answers 404 for the board itself. They are kept in the
config files with `"enabled": false` so the row, its id and its history survive, and
so re-enabling one is a one-word edit. Disabled is not deleted: if a company comes
back on the same board, flip `enabled` back to `true` and it rejoins the rotation.

Checked 2026-12-10 by direct request to the board endpoint. A 404 from the board API
means the board token does not exist on that host; it is not a rate limit and not a
transient failure, so retrying it every run only adds noise and failure counts.

| Board id | Company | Config | Type | Status 2026-12-10 | Board elsewhere |
| --- | --- | --- | --- | --- | --- |
| `axiom` | Axiom | `companies-phase2.json` | ashby | 404 | re-homed to `greenhouse/axiom`, scheduled as `greenhouse-axiom` |
| `cursor` | Cursor | `companies-phase2.json` | ashby | 404 | none of greenhouse/ashby/lever |
| `noyo` | Noyo | `companies-phase2.json` | ashby | 404 | none of greenhouse/ashby/lever |
| `abnormalsecurity` | Abnormal Security | `companies-phase2.json`, `companies-scheduled.json` | greenhouse | 404 | none of greenhouse/ashby/lever |
| `comet` | Comet | `companies-phase2.json` | greenhouse | 404 | re-homed to `ashby/comet`, scheduled as `ashby-comet` |
| `doctolib` | Doctolib | `companies-phase2.json` | greenhouse | 404 | `ashby/doctolib` answers 200, already scheduled as `ashby-doctolib` |
| `sixt` | Sixt | `companies-phase2.json` | greenhouse | 404 | none of greenhouse/ashby/lever |
| `thoughtworks` | ThoughtWorks | `companies-phase2.json` | greenhouse | 404 | `ashby/thoughtworks` answers 200, already scheduled as `ashby-thoughtworks` |
| `udemy` | Udemy | `companies-phase2.json` | greenhouse | 404 | none of greenhouse/ashby/lever |

`abnormalsecurity` is the only one of the nine that the scheduled ingest
(`companies-scheduled.json`) was fetching. The other eight are only in
`companies-phase2.json`, which the salary backfill and board discovery read.

## Re-homed

`axiom` and `comet` still have a live board on a different ATS, so both were moved
rather than left dead: the phase-2 rows now point at the host that answers
(`greenhouse/axiom`, `ashby/comet`), and `greenhouse-axiom` and `ashby-comet` are
added to `companies-scheduled.json` so the scheduled ingest fetches them.

Doctolib and ThoughtWorks needed no move: their live Ashby boards are already
scheduled as `ashby-doctolib` and `ashby-thoughtworks`, and the disabled Greenhouse
rows were stale duplicates of them.
