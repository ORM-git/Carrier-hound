# Row 27: normalized required/preferred skills (design only)

Status: **proposal**. Nothing is wired yet.

- Evaluator: `scripts/analysis/extract_skills.py`
- Alias table: `scripts/fixtures/extract_skills_aliases.json`
- Tests: `scripts/scraper/test_extract_skills.py`

## What already exists on main

- `src/lib/jobs/skillRequirements.ts` and `skillRequirementNormalization.ts` (#928): the TS extractor and its normalization contract, with cue grades, alternatives, negation and conflicts.
- `src/lib/matcher/scoring.ts` `GENUINE_SKILL_ALIASES`: the canonical skill ids.

This evaluator is the offline, report-only check that the spec asked for. It deliberately does less than #928:
- no alternatives or negation;
- a bucket comes only from the source's own field name or heading;
- one cue check (a "preferred" cue inside a Requirements list, or the reverse).

## Sources (the only places a skill can come from)

| source | bucket it states |
|---|---|
| field `required_skills` | required |
| field `preferred_skills` | preferred |
| field `skills` | unspecified (the source does not separate levels) |
| heading Requirements / Qualifications / Required skills / Must-have skills | required |
| heading Preferred/Desired/Nice-to-have qualifications, requirements or skills | preferred |
| heading Skills / Key, Technical or Core skills | unspecified |

Only bullets under those headings are read. Prose, Responsibilities, Benefits and title text are never read.

## Output per record

- `required`, `preferred`, `unspecified`: each a list of `{skill, display, raw, source, evidence}`, or `null`. A `null` bucket always has an entry in `reasons`. An empty list means a source exists but names no known skill.
- `status`: `extracted` or `not_stated`. With no source at all, every bucket is `null` and `reasons.all` is "no explicit skills field or skills/requirements section".
- `ambiguous`:
  - a cue that contradicts its list ("Kafka is a plus" under Requirements);
  - a skill stated as both required and preferred. It is removed from both lists, and no winner is picked.
- `unrecognized`: source bullets that name no skill in the table. They are kept for review and never guessed at.

`verify()` checks each emitted skill against three things. If any fails, the skill is reported as fabricated (the mutation tests cover all three):
1. it is an alias-table hit in its evidence;
2. the evidence is an explicit item of its recorded source;
3. the source states the bucket it is in.

## Alias table format

```json
"kubernetes": {"display": "Kubernetes", "aliases": ["kubernetes", "k8s"]}
```

- The key is the canonical id. It uses the same keys as TS `GENUINE_SKILL_ALIASES`, so a later wiring keeps ids stable. A test fails if a TS id is missing here.
- `display` is how the skill is shown.
- `aliases` are lowercase. Matching:
  - is whole-token, and the longest alias wins;
  - is case-insensitive, except `CASE_SENSITIVE` short or common words (`go`, `js`, `ts`, `pg`, `py`, `rest`, `node`, `spark`). Those match only as written in UPPER or Capitalised form, so "you'll go far" or "rest assured" is not a skill.
- Keys starting with `_` are comments.

## How to extend

1. Add a skill to `src/lib/matcher/scoring.ts` `GENUINE_SKILL_ALIASES` first, if matching should know it. Then add the same key here. Keys that exist only here, like `spark`, `kafka` and `airflow` today, are fine for reporting.
2. Keep distinct technologies apart: React ≠ React Native, Java ≠ JavaScript, SQL ≠ PostgreSQL.
3. If a new alias is a common English word, add it to `CASE_SENSITIVE` and add a test in `test_short_aliases_are_case_guarded`.
4. Run `python -m pytest scripts/scraper/test_extract_skills.py`, then `python -m scripts.analysis.extract_skills`.

## Findings on the repo fixtures (3 Dec)

- None of the 6 ATS records has a skills field or a skills/requirements heading, so all are `not_stated` with a reason.
- Lever's "Must have Python, Spark, and Kafka" is prose and is **not** read.
