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

## Two things to know before you read any number below

**`enabled=true` in the `companies` table is not the schedule.** The scheduled ingest reads
`scripts/config/companies-scheduled.json` (`scripts/ingest.ts:1206`), and nothing else. The table holds roughly 32,000
enabled company rows while the scheduled list holds roughly 20,700 entries, and that gap is expected: the table is
the registry of every company we know, the list is the subset the cron actually fetches. A board with `enabled=true`
and no entry in the list does not run, and an entry in the list runs whether or not the table agrees. If those two
numbers are read as "a third of our boards stopped running", the read is wrong.

**A source-health alert id can name a board that has no company row.** The dead-target guard builds its id as
`<type>-<target>` from the scheduled entry, and the registry keys a company by its own `ats_type` and `slug`. Those
drift: the alert `greenhouse-wongdoody` names a source, while the only row we held was `arbeitnow/wongdoody`. When an
alert id matches no row, do not go hunting for the row. Check whether the id and the company identity ever agreed,
and record the answer here.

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

## Removed 2026-12-16 and 2026-12-17 (the seven the gate had been naming)

These were the reds behind every Source Health run in that week: the freshness verdict was healthy each time, and
the gate failed on `[DEAD-TARGET-ALERT] newly dead enabled target` for these boards. `6802af595` removed three and
`2a95b94e0` removed four. Re-checked on 2026-12-20 board by board, because a 404 on the old slug is not the same as a
dead employer:

| Id it had | Board | Verdict, checked 2026-12-20 | What we did |
| --- | --- | --- | --- |
| `ashby-context` | `ashby/context` | **Gone.** 404 for `context`, `Context`, `context-dev`, `contextdev`, `contextlabs`; aggregators still list 3 roles and one dates the board as untouched for 7 months. | Removed. Correct. |
| `ashby-jinba-io` | `ashby/carnot-ai` | **Moved, off Ashby.** Roles are now pages on `jinba.io/careers/...`. No ATS API to point at. | Removed. Correct until a fetcher exists for their site. |
| `greenhouse-wongdoody` | `greenhouse/wongdoody` | **Gone.** Board API 404 `{"status":404,"error":"Job not found"}`, public board 404, Workable account answers with `{"jobs":[]}`. The only wongdoody row we hold is `arbeitnow/wongdoody`. | Removed. Correct, and see the id-versus-row note above. |
| `teamtailor-fit-health-clubs` | `teamtailor/fit-careers` | **Gone at that tenant.** `fit-careers.teamtailor.com/jobs` 404 while `aranya` and `engagedhr` tenants answer 200 on the same request, so it is not bot-blocking. `fitclubs.com/careers` carries no ATS link. | Removed. Correct. |
| `ashby-inbolt` | `ashby/inbolt` | **Moved.** `inbolt.com` links to `welcometothejungle.com/companies/inbolt/jobs`. | Removed. Correct until a Welcome to the Jungle fetcher exists. |
| `ashby-lotus-ai` | `ashby/lotushealth` | **Moved, board alive.** `api.ashbyhq.com/posting-api/job-board/lotus` answers 200 with 4 roles (Research Engineer SF, Member of Technical Staff SF, Clinical Growth Lead NY, Head of Talent & Community SF); `lotushealth` 404s. | **Retired by mistake, restored as `ashby-lotus`.** A slug change is a re-point, not a removal. |
| `greenhouse-cloud-chamber` | `greenhouse/cloudchamberen` | **Moved, consolidated.** Studio token 404; the studio's careers page routes to `2k.com/careers`, and `greenhouse/2k` is enabled with 78 jobs. | Removed. Coverage retained through the parent board. |

The lesson worth keeping: six of seven were dead at the address and one had only moved. Probing the old slug alone
cannot tell those apart, so a retirement needs the employer's own careers page checked before the entry is deleted.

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

## Removed 2026-12-26 (404 on every attempt, re-checked against the board API)

Source-health run 56 (2026-12-26T17:46:08Z) flagged these as enabled targets that failed on every attempt. Each was
then requested directly from the canonical Ashby posting API (`https://api.ashbyhq.com/posting-api/job-board/<token>`)
on 2026-12-26 and answered 404, so the board is gone rather than blocked. None of the six has a board on another
provider: no greenhouse, lever, bamboohr or workable entry exists for the same target.

| Slug | Id it had | Config it was removed from | Type | Status seen |
| --- | --- | --- | --- | --- |
| `sabi` | `ashby-sabi` | `companies-scheduled.json` | ashby | 404 |
| `riseguide` | `ashby-riseguide` | `companies-scheduled.json` | ashby | 404 |
| `puzzle-consulting-services` | `ashby-puzzle-tech` | `companies-scheduled.json` | ashby | 404 |
| `payabli` | `ashby-payabli` | `companies-scheduled.json` | ashby | 404 - recorded in the 16 Dec section above and re-added by `f92c8dce9` (21 Dec), removed again here |
| `dapster` | `ashby-dapster` | `companies-scheduled.json` | ashby | 404 |
| `mexdigital` | `ashby-multibank-group` | `companies-scheduled.json` | ashby | 404 |

Three further targets in the same run - `personio-bbdo-germany`, `recruitee-ace-company` and
`breezy-zeus-fire-and-security` - are **not** removed in this section: their endpoints are not the Ashby API, so a
404 from a guessed URL would not be evidence. Each is checked against its own adapter's URL and removed in the wave-2
section below.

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

## Removed a second time, 2026-12-26 (re-added by the 21 Dec reconciliation)

`f92c8dce9` (21 Dec, "reconcile the greenhouse wave-4 branch") added **1,569 entries to the config in one commit,
with no deletions**, taking the file from 20,737 entries at its parent `de6a7656` to 22,306. Among them were boards
this file already records as removed, so the register and the config disagreed for five days. Each of the eight below
was requested again on 2026-12-26 and still answered 404, so each is removed a second time:

| Slug | Id it had | Config | Type | Status seen 2026-12-26 |
| --- | --- | --- | --- | --- |
| `context` | `ashby-context` | `companies-scheduled.json` | ashby | 404 |
| `inbolt` | `ashby-inbolt` | `companies-scheduled.json` | ashby | 404 |
| `jinba-io` | `ashby-jinba-io` | `companies-scheduled.json` | ashby | 404 - roles now pages on jinba.io, no ATS API |
| `cloud-chamber` | `greenhouse-cloud-chamber` | `companies-scheduled.json` | greenhouse | 404, and 404 on ashby and lever too |
| `drivewealth` | `greenhouse-drivewealth` | `companies-scheduled.json` | greenhouse | 404 |
| `goodwin` | `greenhouse-goodwin` | `companies-scheduled.json` | greenhouse | 404 |
| `wongdoody` | `greenhouse-wongdoody` | `companies-scheduled.json` | greenhouse | 404 |
| `fit-health-clubs` | `teamtailor-fit-health-clubs` | `companies-scheduled.json` | teamtailor | 404 |

Three ids this file names are **deliberately present** in the config and must stay, because the board is alive at a
new address: `ashby-doctolib` (116 postings), `ashby-thoughtworks` (45) and `ashby-lotus` (4), each re-checked
2026-12-26. `ashby-rollstack` answers 200 with zero postings - an empty board, not a dead one, and this file's 404 row
for it is stale. `jazzhr-bankabc` now answers an HTML page where this file recorded a 410, so it is unresolved and
left alone.

The origin of the re-add is in this file's history and it is a reconciliation commit, not a whole-file regeneration.
Nothing in the repo compared the result against this register, which is what `scripts/test-dead-board-register.ts`
now does.

## Removed 2026-12-26, wave 2 (404 on the board API, checked against the adapter's own URL)

The dead-target gate flagged 31 enabled targets in source-health run 56. Six of them are already recorded above and
removed in the same round; these nineteen are the rest that could be verified. Each was requested with the URL the
adapter itself uses, with the target token exactly as configured:

| Slug | Id it had | Config | Type | Status seen 2026-12-26 |
| --- | --- | --- | --- | --- |
| `anagram` | `ashby-anagram` | `companies-scheduled.json` | ashby | 404 |
| `bridger` | `ashby-bridger` | `companies-scheduled.json` | ashby | 404 |
| `sainapse` | `ashby-sainapse` | `companies-scheduled.json` | ashby | 404 |
| `SKELAR` | `ashby-skelar` | `companies-scheduled.json` | ashby | 404 |
| `TENTENS-Tech` | `ashby-tentens-tech` | `companies-scheduled.json` | ashby | 404 |
| `airia` | `greenhouse-airia` | `companies-scheduled.json` | greenhouse | 404 |
| `cloud-chamber (fr)` | `greenhouse-cloud-chamber-montreal` | `companies-scheduled.json` | greenhouse | 404 - both cloud-chamber tokens are gone, and ashby and lever have no board for the company either |
| `daylight` | `greenhouse-daylight` | `companies-scheduled.json` | greenhouse | 404 |
| `exadelinc` | `greenhouse-exadel-inc-website` | `companies-scheduled.json` | greenhouse | 404 |
| `extenteam` | `greenhouse-extenteam-client-roles` | `companies-scheduled.json` | greenhouse | 404 |
| `hotmartcareersbr` | `greenhouse-hotmart` | `companies-scheduled.json` | greenhouse | 404 - both hotmart tokens are gone, and ashby and lever have no board for the company either |
| `hotmartcareersesp` | `greenhouse-hotmart-esp` | `companies-scheduled.json` | greenhouse | 404 |
| `layerzerolabs` | `greenhouse-layerzerolabs` | `companies-scheduled.json` | greenhouse | 404 |
| `liberate` | `greenhouse-liberate` | `companies-scheduled.json` | greenhouse | 404 |
| `vest81` | `greenhouse-vest81` | `companies-scheduled.json` | greenhouse | 404 |
| `martin-systems` | `breezy-zeus-fire-and-security` | `companies-scheduled.json` | breezy | 404 on the adapter URL (martin-systems.breezy.hr/json) |
| `ace` | `recruitee-ace-company` | `companies-scheduled.json` | recruitee | 404 on the adapter URL (ace.recruitee.com/api/offers/) |
| `bbdo` | `personio-bbdo-germany` | `companies-scheduled.json` | personio | 404 on both jobs.personio.de/xml and jobs.personio.com/xml |
| `robusta` | `workable-robusta` | `companies-scheduled.json` | workable | 404 on the widget endpoint |

**One of the 31 is left in the config on purpose: `rippling-duku-ai`.** Rippling threw 403 challenges in the same
run, the v2 board endpoint answers 403 to a direct request today and the v1 endpoint answers 404 - which is a vendor
that is unreliable today, not a verified dead board. It stays enabled and is named here rather than removed to make a
list tidy. (On 2026-12-27 commit `7d01b0c15` removed it with eight boards that do answer 404; the re-probe that day
found the same shape - 403 on the adapter URL, 404 only on the deprecated v1 endpoint - so the next commit restores
it, which is what this paragraph already asked for.)

The same caution applies to any id whose slug and token differ (`ashby-puzzle-tech` / `puzzle-consulting-services`,
`ashby-multibank-group` / `mexdigital`): a 404 proves the token is gone, not that the company is. Those were removed
in the first wave of this round and the register records the token that was checked.

## Removed 2026-12-27 (re-probed before recording)

Commit `7d01b0c15` removed nine boards from `scripts/config/companies-scheduled.json` with an empty message and no
rows here. The eight below were re-probed on 2026-12-27 with the URL each adapter itself uses, with the target token
exactly as configured, and each answers 404. Recorded now, so a removal that has already happened has a record and a
re-add has its history in front of it.

| Slug | Id it had | Config it was removed from | Type | Status seen 2026-12-27 |
| --- | --- | --- | --- | --- |
| `whitespace` | `greenhouse-whitespace` | `companies-scheduled.json` | greenhouse | 404 on `boards-api.greenhouse.io/v1/boards/whitespace/jobs` |
| `speechmatics` | `greenhouse-speechmatics` | `companies-scheduled.json` | greenhouse | 404 on `boards-api.greenhouse.io/v1/boards/speechmatics/jobs` |
| `ocrolusinc` | `greenhouse-ocrolus` | `companies-scheduled.json` | greenhouse | 404 on `boards-api.greenhouse.io/v1/boards/ocrolusinc/jobs` |
| `interwellhealth` | `greenhouse-interwell-health` | `companies-scheduled.json` | greenhouse | 404 on `boards-api.greenhouse.io/v1/boards/interwellhealth/jobs` |
| `externaljobboards` | `greenhouse-exadel` | `companies-scheduled.json` | greenhouse | 404 on `boards-api.greenhouse.io/v1/boards/externaljobboards/jobs` |
| `breezecash` | `greenhouse-breezecash` | `companies-scheduled.json` | greenhouse | 404 on `boards-api.greenhouse.io/v1/boards/breezecash/jobs` |
| `healthaxis` | `ashby-healthaxis` | `companies-scheduled.json` | ashby | 404 on `api.ashbyhq.com/posting-api/job-board/healthaxis` |
| `cargado` | `ashby-cargado` | `companies-scheduled.json` | ashby | 404 on `api.ashbyhq.com/posting-api/job-board/cargado` |

**The ninth board in that commit is `rippling-duku-ai`, and it is not recorded above because it is not a 404.** The
adapter's own URL, `ats.rippling.com/api/v2/board/duku-ai/jobs`, answers 403 to a direct request on 2026-12-27; only
the deprecated `api.rippling.com/.../v1/` endpoint answers 404. That is the same shape the 2026-12-26 paragraph above
recorded when it decided the board stays enabled, and it is why the removal over-reached there: a 403 is a vendor
refusing the client, and this file's rule is that a 404 proves the token is gone while a refusal proves nothing about
the company. The restore is its own commit so the two decisions can be read apart.

## If one comes back

Add the entry to the config it lived in with its old id, keep this line, and note the date it started answering
again. The id is kept here so a re-added board lands on the same identity and its history attaches to it.
