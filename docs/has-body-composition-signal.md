# `has_body` is a composition signal before it is a quality signal

On 22 Dec 2026 the scoring gate's `has_body` share fell from 75-78% to **31.7%** in one window (968 of 3,054 rows
with a description of 60+ characters). The gate itself was reading correctly. What changed was **who was writing
rows**: `softgarden` wrote 1,993 rows in a four-minute burst, none of them with a body, because its adapter maps the
vacancy list page and sets `description: ''` with no detail fetch. Every other source in that window sat at or near
100%.

## Why this distinction matters

The instinct on seeing `has_body` fall is to look at the scoring gate, because that is the number the gate reports.
It is the wrong place to look first. Two different things produce the same symptom:

- **A scoring regression:** the gate stops writing values for rows it used to score. `with_value` falls while
  `has_body` holds, and `has_from != any_value` is the tell.
- **An ingest-composition change:** a source starts contributing rows the corpus did not have before, and the
  denominator moves. `with_value` and `has_body` fall together, the drop concentrates in one source, and it
  coincides with that source's first batch.

This one was the second: `with_value` 636 and `has_body` 968 both fell in proportion, and 65% of the window's rows
came from a single source that had never written before.

## The gap this found

The gate held it **silently**. Its rules are `violations > 0`, `refusal_pct` outside 10-70, and
`has_from != any_value` - the refusal rate was 34.3%, inside its band, and only `has_body` moved. So a real change in
what the corpus contains was caught by a person reading a number, not by the gate.

`has_body` therefore belongs in the gate's own thresholds. That is **not** a change to make in a hurry, because the
threshold has to survive a legitimate drop: a source added on purpose with thin rows, a cohort of postings that
genuinely carry short descriptions, a seasonal board that posts one-liners. The rubric that separates them:

- **Composition change (worth a line, not an alarm):** the drop concentrates in one or two sources, it coincides
  with a new source's first batch or a config change, and every other source holds its share.
- **Quality regression (worth an alarm):** the drop is spread across sources that were previously healthy, or it
  follows a deploy that touched description handling, or it persists across windows without a new source.
- **Quality regression, and the case that would otherwise hide (worth an alarm):** the drop is concentrated in a
  single source **that used to write bodies and has stopped**, whatever the other sources are doing. This is the
  quadrant a "is it concentrated?" test misses, because an adapter that breaks looks exactly like an adapter that
  never had a detail fetch: one source at 0%, everything else healthy. Six months from now that is the shape a
  softgarden whose detail page changed would have, and it must not read as composition.

The distinguishing fact is not "is it concentrated" but **"did this source used to write bodies and stop"**. That is
also the cheap version to implement when this becomes a threshold, because it needs only the source's own prior
share - not a global model of what the corpus should look like.

Until that rubric is agreed, the reading stays a person's job. The rule that keeps it honest is the phrasing: report
`has_body` **as a composition share** - "968 of 3,054, 65% of the window from one new source with no bodies" - not as
a quality verdict.
