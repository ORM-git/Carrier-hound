# One claim per board, across both ingest lanes

**Status: design only, not built.** Written 24 Dec 2026 after the measurement below; held until the score/category
deadline clears.

## What the measurement found

Over the 24 hours to 24 Dec 05:30Z there were 15 ingest runs, 8 on the TypeScript lane and 7 on the Python lane, and
six windows where a run of each lane was alive at the same time. Four of those are harmless: the Python run's ingest
job was skipped, so it fetched and wrote nothing. Two had both lanes working:

| pair | overlap | TS sources | PY sources | shared boards | duplicated visits | rows the second lane rewrote |
|---|---|---|---|---|---|---|
| A: TS 51448279931 (shard 8) x PY 51461649855 | 22 min | 1,452 | 29 | 0 | 0 | 0 |
| B: TS 51488422009 (shard 9) x PY 51509649016 | 44 s | 1,509 | 29 | 2 | 350 | 350 of 350 |

Pair B, in full: `greenhouse:airbnb` (198 rows) and `greenhouse:figma` (152). The TypeScript run had just fetched and
written both - figma 152 written, airbnb 0 written because its content already matched. The Python run then fetched the
same 350 postings and its set-diff found **every one of them different**: airbnb `inserted 0, updated 198`, figma
`inserted 0, updated 152`.

It is the collision that causes it, not the boards moving. The same Python cohort ran the same two boards at 19:30 and
at 23:16 the same day and updated **0** rows on both. At 04:30, after the TypeScript lane had written them, it updated
198/198 and 152/152. The second lane is not seeing new postings; it is seeing the other lane's version of the same
postings and replacing it.

## What the collision costs

350 row rewrites on the second lane, and the same 350 again when the TypeScript lane next visits that shard and finds
the Python version - about 700 row writes per collision. On the figures already measured for this database (119 GB of
WAL a day across roughly 63,600 row updates, so a few hundred KB to 1.9 MB per row update depending on how much of it
is full-page images), 700 rewrites is **0.3 to 1.3 GB of WAL**, against 119 GB a day: under 1%. At two collisions a
day it is well under 1%.

**So this is a correctness fix, not a performance one.** Two lanes take turns overwriting each other's rows with
different normalisations of the same posting, and whichever ran last decides what a reader sees. The bytes are noise;
the flip-flop is the problem.

## The design

One table, `public.ingest_source_claims`, keyed by `source_id` (the board identity both lanes already use:
`greenhouse:airbnb`, `workday:tenant:site`), holding `claimed_by_run`, `lane`, `claimed_at`, `expires_at`. A run
claims the boards it is about to fetch in one statement before it fetches them, releases them when the board's write is
done, and never fetches a board whose claim is live and held by another run.

**Taking a claim without a race.** Insert-or-fail, never read-then-write:

```sql
insert into public.ingest_source_claims (source_id, claimed_by_run, lane, claimed_at, expires_at)
values (...)
on conflict (source_id) do update
   set claimed_by_run = excluded.claimed_by_run, lane = excluded.lane,
       claimed_at = excluded.claimed_at, expires_at = excluded.expires_at
 where public.ingest_source_claims.expires_at < now()      -- only an expired claim may be taken
returning source_id;
```

The rows that come back are the boards this run may fetch; the ones that do not are held by somebody else. One call per
chunk of ids, not one per board.

**When a run dies holding claims.** The claim expires on its own: `expires_at` is set to now + the run's own maximum
lifetime (120 minutes, the ingest job timeout), so a killed runner blocks a board for at most one cycle and never for
ever. A board whose claim expired is simply claimable again by whoever comes next, and the expiry is the only cleanup
that is required - no reaper job, no admin step.

**What it costs.** One claim call and one release call per run, batched at 100 ids: about 15 calls for a 1,500-board
TypeScript fire and one for a 30-board Python run, against a 100-minute deadline and a fire that already spends 5-6
round trips per source. It is not free, but it is one round trip per hundred boards rather than per board.

## The open questions, in the order they decide the shape

1. **Does a claim actually stop the flip-flop?** No - not on its own. It stops two runs writing the same board in the
   same window. The alternating rewrite happens on *successive* visits: the Python lane writes its version at 04:49, and
   the TypeScript lane's next visit to that shard finds 350 differences and writes them back. Stopping that needs a
   shared record of **when a board was last visited by either lane**, and each lane skipping a board another lane
   visited inside a window it does not need to redo. That is a cadence change, not a lease, and it is a bigger
   behavioural change than the claim table. **This is the decision I would want made first**, because if the answer is
   "yes, add recency", the claim table is a small part of the work and the window rule is most of it.
2. **What is the claim's lifetime?** Run lifetime (120 min) is simple and makes a dead run's claims expire with the
   run. Per-board (a few minutes, refreshed) releases capacity faster but needs a refresh heartbeat, and a run that is
   alive but slow would lose a board it is still writing. I would start with run lifetime.
3. **Fail open or fail closed when the claim table is unreachable?** Fail open - fetch as today and count the
   degradation - because a claim service that stops the crawl is worse than a collision. It must be a counter on the
   run, not a silent fallback.
4. **Does the claim cover the whole board or a page of it?** The TypeScript lane pages a board; a claim per board means
   a slow board holds it for its whole fetch. That is correct and cheap; per page would need more rows and more calls.
5. **Which lane wins when both want the same board at the same moment?** The one that claims first. There is no
   priority rule today and the design should not invent one - but it should say so, because "whoever gets there first"
   means the Python lane's 30 big boards can starve a TypeScript shard for a cycle.
6. **Where does the lane identity come from?** A column, not a guess from the run id: the two lanes must be able to
   report "held by the other lane" in their logs, and that line is the only way anyone will notice the guard working.
7. **Does the existing fire guard stay?** Yes. It already stops two runs of the *same* lane colliding - it is doing that
   correctly today, including the two shard-9 runs on 24 Dec (51471508530 cancelled at 00:44, 51488422009 live from
   02:06). The claim table is the cross-lane half that does not exist, not a replacement.

## What is not in scope

Changing either schedule, stopping either lane, or merging the two lanes. The measurement shows the two lanes fetch
overlapping boards with different normalisations; whether they should is a separate question and a much larger one.
