# Dead boards

Boards whose ATS endpoint answers 404 for the board itself. They are **removed** from the config, not left in it
switched off: `scripts/config/companies-scheduled.json` requires every entry to be enabled
(`scripts/test-ingest-board-scale.ts`), and a disabled entry in a list that is supposed to be enabled is a trap for
the next person. This file is where the record lives instead: the slug, the id it had, when it was checked and what
the board answered, so re-adding one deliberately is a one-line edit with the history in front of you.

Checked 2026-12-10 by direct request to the board endpoint, and again 2026-12-16 before the entries were removed. A
404 from the board API means the board token does not exist on that host; it is not a rate limit and not a transient
failure, so retrying it every run only adds noise and failure counts. The ingest-side guard that fails the gate when a
new target dies is `scripts/check-source-health.ts` (row 35).

## Removed 2026-12-16 (404 on every fetch)

| Slug | Id it had | Config it was removed from | Type | Status seen | Board elsewhere |
| --- | --- | --- | --- | --- | --- |
| `cursor` | `cursor` | `companies-phase2.json` | ashby | 404 | none of greenhouse/ashby/lever |
| `noyo` | `noyo` | `companies-phase2.json` | ashby | 404 | none of greenhouse/ashby/lever |
| `abnormalsecurity` | `abnormalsecurity` | `companies-phase2.json` | greenhouse | 404 | none of greenhouse/ashby/lever |
| `doctolib` | `doctolib` | `companies-phase2.json` | greenhouse | 404 | `ashby/doctolib` answers 200, already scheduled as `ashby-doctolib` |
| `sixt` | `sixt` | `companies-phase2.json` | greenhouse | 404 | none of greenhouse/ashby/lever |
| `thoughtworks` | `thoughtworks` | `companies-phase2.json` | greenhouse | 404 | `ashby/thoughtworks` answers 200, already scheduled as `ashby-thoughtworks` |
| `udemy` | `udemy` | `companies-phase2.json` | greenhouse | 404 | none of greenhouse/ashby/lever |

`abnormalsecurity` was also the one dead board the scheduled ingest was still fetching, and it is removed from
`companies-scheduled.json` too. The other six were only in `companies-phase2.json`, which the scheduled run does not
read.

## Removed 2026-12-16 after Source Health Monitoring flagged them

The scheduled gate saw repeated failed fetches and a 404 for each board. A fresh check using the scraper's
robots-aware fetch returned HTTP 404 on both the gate probe URL and the adapter's normal list URL. This retires
the specific API targets, not the employers. Existing jobs, the dead-target baseline, and gate settings are unchanged.

| Slug | Id it had | Config it was removed from | Type | Status seen |
| --- | --- | --- | --- | --- |
| `payabli` | `ashby-payabli` | `companies-scheduled.json` | ashby | 404 |
| `rollstack` | `ashby-rollstack` | `companies-scheduled.json` | ashby | 404 |
| `drivewealth` | `greenhouse-drivewealth` | `companies-scheduled.json` | greenhouse | 404 |
| `drivewealth` | `drivewealth` | `companies-phase2.json` | greenhouse | 404 on the same board token |
| `goodwin` | `greenhouse-goodwin` | `companies-scheduled.json` | greenhouse | 404 |

## Re-homed, not removed (the board answers on another host)

| Slug | Id | Was | Now | Status seen 2026-12-16 |
| --- | --- | --- | --- | --- |
| `axiom` | `axiom` | ashby (404) | greenhouse | 200, 14 postings |
| `comet` | `comet` | greenhouse (404) | ashby | 200 with `{"jobs":[]}` |

`ashby/comet` is an **empty** board, not a dead one: it answers, and a board that answers may have postings tomorrow.
It stays enabled in `companies-phase2.json` and is not in the scheduled list until it actually serves postings;
disabling it would hide a company that is simply not hiring today.

## Bank ABC JazzHR target retired 2026-12-16

`jazzhr-bankabc` (`bankabc`) was removed from `companies-scheduled.json`. The gate's probe has no JazzHR URL
and therefore did not produce a verdict. Checked by hand using the adapter's normal robots-aware fetch:
[the JazzHR export](https://app.jazz.co/feeds/export/jobs/bankabc) returned HTTP 410 twice, and
[the hosted board](https://bankabc.applytojob.com/apply) displayed JazzHR's inactive career-page screen.
These checks retire the old JazzHR target, not Bank ABC as an employer.

## If one comes back

Add the entry to the config it lived in with its old id, keep this line, and note the date it started answering
again. The id is kept here so a re-added board lands on the same identity and its history attaches to it.
