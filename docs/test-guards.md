# Writing a source-inspection guard that survives a rename

Some of our tests read source text and assert on shape or ordering rather than running the code
(`scripts/test-scheduled-jobs-policy.ts` is the clearest example). They are cheap and they catch
things a unit test cannot, but they fail in a way that is easy to misread: a rename looks exactly
like a behaviour break.

Two of them went red in one day for that reason - the open-card suites and the scheduled-jobs
policy guard - and neither was a behaviour break.

## Rules

1. **Match the call, not the variable.** `.from('jobs').upsert(` is a fact about the code. The
   identifier passed to it is a naming choice. Prefer the pattern that survives a rename:

   ```ts
   const dbWriteMatch = ingestCode.match(/\.from\(['"]jobs['"]\)\s*\.upsert\(/);
   ```

   But the pattern has to match the call at the site that owns the ordering, not merely anywhere in
   the file. Dropping the variable name is the easy half. `scripts/ingest.ts` touches the jobs table
   in more than a dozen places, and an assertion about what happens after the fetch race is about one
   call site, not any upsert on that table. A loose pattern that matches the wrong site passes while
   the site under test breaks. Anchor on enough of the surrounding call - the argument shape, the
   conflict target, the statement immediately before it - to be sure the match is the one the
   ordering claim is about.

2. **If you must pin a name, pin it in one place and say why.** A regex that requires `jobsPayload`
   is a promise that nobody will ever rename it. If that promise matters, write it as a comment
   above the regex so the next person knows the rename is the breaking change, not the guard.

3. **Say what you matched.** On failure, print the pattern and the offset it found, so the message
   distinguishes "not present" (index -1) from "present in the wrong order". Today's guard prints
   only the assertion name, which is why it took reading the source to see the payload variable had
   changed.

4. **A guard that fails on a rename is fixed in the guard.** Not by reverting the rename, not by
   loosening the assertion until it cannot fail, and not by deleting it. The assertion should still
   prove the ordering it was written for.

5. **Read the source before concluding behaviour broke.** An index of -1 and an index on the wrong
   side of the comparison both fail the same assertion. They mean different things.

6. **A fallback that re-reads a legacy column is not equivalent to the path it replaces.** Before
   swapping which column or table a fallback reads, check both against the same rows. The lean
   scoring path reads a stored `scoring_inputs` and, for rows without one, falls back to
   `jobs.description` - the legacy column - not `job_descriptions`, where the bodies actually live.
   Measured 16 Dec: that fallback is empty on every one of 200 sampled rows, so nulling a stored
   value there is inert, but pointing the same fallback at `job_descriptions` moved 1 of those 200
   rows from 68.07 to 50.00. A one-line change to which table is read would have been a live score
   change on real rows, and nothing in the diff would have looked like one.

7. **A guard is only real if something exercises it.** A guard, a flag or a hit test is load-bearing -
   if it is wrong, the change looks fixed and is not. Reasoning about what the state should be is not
   evidence of what it is. Trace it to the code that produces the state, in the same read.

   Trace the writer. When the load-bearing part of a claim is a guard, trace it to the code that
   sets the value the guard reads. If that trace is not in the code in hand, the claim is unverified
   rather than established. On 16 Dec a hidden-dot guard was described as a width/height check. That
   is true of a pin that was never placed and false of a pin that has gone behind the globe: the
   renderer skips a far-side pin without moving it, so it keeps a real, non-zero box at a stale spot.
   The guard was fine; the description of it was not, and the description was what got repeated.

   Trace the binder, not only the handler. A hit test argued to run before the DOM path was right
   about which handler would decide and wrong about whether the event reaches it. The pixel belonged
   to a sibling overlay above the stage, not to anything inside it, so the pointerup bound on the
   stage never fired and no drawer opened with or without the fix. Which handler decides is a
   different question from whether it runs.

   Prove the test exercises it. Remove the guard and confirm the named test reddens. If nothing
   reddens, the test describes the guard rather than exercising it, and it will keep passing through
   the regression it was written to catch.

   Both cases are from 16 Dec on the globe hit test, #2579.

8. **A change to what the scorer reads is a score change.** The rule, its four points and the measurement behind it are in the section at the end of this file.

9. **A proof that can run somewhere other than where it claims is not a proof.** A merge gate's local-merge
   step claims to test a branch against the current tip inside a scratch worktree. On 16 Dec that step exited
   1 for two merges and the run continued, because the exit read as "the check failed" rather than "the check
   never happened": the scratch directory had been deleted without pruning its worktree registration, the next
   `git worktree add` failed, the `cd` into the missing directory failed too, and the merge then ran in the main
   clone, where local state made it error. A failed proof and a proof that never ran produce the same non-zero
   exit, and the run cannot tell them apart.

   Make the location a checked fact rather than a convention: `git worktree prune` before every add, and after
   the `cd`, assert that `git rev-parse --show-toplevel` equals the scratch path before the merge command runs.
   Abort loudly when it does not, instead of falling through to the next command in the wrong directory.

   And treat a non-zero exit from a proof as no merge until it is explained, even when the other signals are
   green. A clean `mergeable_state` is the stronger signal when it is available, but a green check next to a
   broken proof means we do not know what was checked, and that is a question for the person who owns the
   merge, asked before the PUT rather than after it.

10. **A cancelled run is evidence about nothing.** A check row is green when it is `success` or `skipped`, red
   when it is `failure` or `timed_out`, and `cancelled` means the run was superseded - evidence about nothing, to
   be reported as cancelled rather than as either of the other two. A filter that can only say pass or fail will
   call a superseded run a failure and a skipped guard a pass.

   Two ways this bites on the same data. Reading `status` instead of `conclusion` blocks on a row that is
   finished: a check with conclusion `success` and a `completed_at` can still carry `status: in_progress`, and a
   gate that treats anything but `completed` as pending waits forever on a label. Reading only "did it fail"
   goes wrong the other way, treating a run that was superseded by a newer push as a defect in the code. Read
   the conclusion, and report `cancelled` as its own outcome rather than folding it into either side.

## Signals that look like evidence, and are not

The rules above are about a guard's own text. These are about the shortcuts used to *find* work, which fail
the same way: they measure something adjacent to the fact and then get read as the fact. Each of these has
already cost a session.

1. **A line-shaped match misses a reformat.** The N+1 scan looked for `await ... .from(` on one line, so a
   branch that pressed Enter inside the call left the scan's scope without changing a single statement
   (#1704). The scan went green and the N+1 stayed. If the property is about structure - which calls are
   awaited, which query feeds which loop - read the parsed source, not the lines. Line shape is a naming
   choice, exactly like a variable name.

2. **A similarity percentage over a large rewrite measures the rewrite.** A near-duplicate pass reported
   50-95% overlap across dozens of PR pairs and looked like a rich seam of duplicates. It was an artifact:
   when two branches both rewrite a big file, the untouched remainder is most of the file, so the overlap
   is large whether or not the changes have anything to do with each other. Overlap only means something
   between small diffs, and even then it is a lead, not a verdict.

3. **"This file is gone from main" is only staleness if the branch modified it.** A sweep for dead branches
   flagged thirty PRs whose changed files no longer existed on main, which read as thirty cheap closes. Every
   one of them was an addition - a new test, a new fixture, a new module - and a new file is trivially
   "missing" from the base. The signal that works is: of the files the branch **modified** (present at its
   merge base), how many are gone from main now? If none of the modified files are gone, the branch is not
   dead by that test, whatever its added files say.

The pattern in all three: the measurement has to distinguish the case you are looking for from the case that
merely resembles it. If it cannot, it is a way to choose what to read next, not a finding to act on.

## A change to what the scorer reads is a score change

The score-drift gate has two legs and both are about the scorer's own code and fixtures:

- `src/lib/eval/__tests__/goldenScoreCorpus.test.ts` scores 12 fixture jobs against 4 fixture profiles and fails if any
  pair moves while `MATCH_SCORE_VERSION` is unchanged.
- `scripts/score-distribution-check.ts` compares a live distribution against `docs/baselines/score-drift-live.json`,
  again over the same fixture profiles.

Neither leg can see a change that alters the **input** the scorer reads rather than the formula it applies. On 16 Dec
the read-time resume cleaner (#2568) normalised the skills list of every stored profile before ranking saw it. The
golden corpus stayed green, because its fixture profiles were already clean. The scorer's output for real readers
moved anyway.

Measured over 40 active engineering jobs for the account whose stored list held debris, with everything except the
skills list held constant: 4 rows changed score, 1 up and 3 down, the largest move -7.67 raw, and one row crossed a
band a reader sees (62.10 shown to 56.65, GOOD MATCH to FAIR MATCH). The same comparison over a 200-row
random-within-category sample moved nothing, which is why a sample can pass this by luck.

So the rule is:

1. **Ask what the scorer reads, not what it computes.** A normalisation, a stored-data cleanup, a mapper that rewrites
   a field on the way out of the database, a migration that rewrites rows - each of these changes scores without
   touching a weight or a formula.
2. **When the answer is "it reads something different", treat it as a scorer change.** Bump `MATCH_SCORE_VERSION` in
   the same PR so cached scores drop, exactly as an intended formula change does. A version that stays put leaves
   readers on scores computed from input that no longer exists.
3. **Check it against real stored rows, not only fixtures.** The fixture profiles cannot move for a change that only
   touches real debris. The check is the same rows scored twice - once with the input as stored, once as it comes out
   of the new code - and it reports how many rows moved, in which direction, and whether any crossed a band boundary.
4. **Do not read "zero rows moved" on one sample as zero.** Say which sample it was. A 40-row sample of newest rows and
   a 200-row random sample disagreed on this exact change, and only one of them contained the row that moved.

A move that looks like a regression is not automatically one: on that row the debris had been matching the word
"systems" in postings through a fragment, so cleaning removed a match that was never evidence. That is worth knowing
before someone reports the drop as a bug, and it is also the reason a drop has to be explained rather than waved
through.
