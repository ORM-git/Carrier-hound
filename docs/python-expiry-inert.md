# Python expiry is inert, and that is the guard working

The python ingest expires a job only when its last read of that board was **proven complete**
(`all_pages_ok_total_matches` or `single_response_source`). Everything else is skipped with
`skipped_unproven_read` or a neighbouring reason, and nothing is expired. Since the read-acceptance guard landed on
22 Dec 2026 (#3179), that is what has happened on every run.

## The numbers

| Run (UTC) | Cohort reports | `skipped_unproven_read` | Other skips | Expired |
| --- | --- | --- | --- | --- |
| 22 Dec 14:23 | 32 non-workday, 3 workday | 10 | 22 | **0** |
| 22 Dec 19:51 | 32 non-workday, 3 workday | 11 | 21 | **0** |

67 expiry decisions across the two runs, 0 expirations. `SELECT count(*) FROM jobs WHERE expiry_reason IS NOT
NULL` returns **0** over 832,098 rows: no `python_expire:*` stamp has ever been written.

## Why the guard is right, and not too strict

`skipped_unproven_read` means we could not prove the read was complete, so we cannot tell whether a job is gone or
whether we simply never looked at the page it was on. Expiring on that deletes live jobs, and a deleted live job is
worse than a stale one: the reader who was about to apply finds nothing, and nothing tells them why. The guard
binding on 11 of 32 companies is a statement about our reads, not about the guard.

So: **python expiry is inert.** Report it as `expired 0 of 67 decisions, guard-bound`. Never as "expired 0", which
reads like nothing needed expiring - that is the misreading this note exists to prevent.

## The decision

- The guard stays exactly as it is.
- The acceptance set is **not** loosened to make the number look better. The lever is proving coverage - a board
  whose read we can prove complete can be expired safely - which is the coverage work already in flight, not a
  policy change.
- Until read-proof improves, no expiry decision should be read as evidence about the corpus.

## Flagged, not started: stale jobs cannot leave

Because nothing expires on an unproven read, stale rows stay active. Measured on 22 Dec 2026 against
`status='active'` (771,594 rows):

| Age basis | Rows | Share |
| --- | --- | --- |
| `last_seen_at` older than 48h | 195,766 | 25.4% |
| `last_seen_at` older than 7d | 102,758 | 13.3% |
| `last_seen_at` older than 30d | 236 | 0.03% |
| `posted_at` older than 48h | 680,046 | 88.1% |

`posted_at` is not a staleness measure - a job posted three days ago and still open is not stale - so the rows that
matter are the `last_seen_at` ones. The 30-day tail being 236 says something is still expiring at a horizon longer
than a week; the 102,758 between 7 and 30 days is the population that cannot leave on proof.

The shape to look at is **hiding by age with a clear rule rather than deleting**: a stale row that is hidden can
come back if it is seen again, and hiding needs no proof that the posting is gone. That is a separate piece of work
and it is not started.
