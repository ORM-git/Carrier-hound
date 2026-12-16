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
