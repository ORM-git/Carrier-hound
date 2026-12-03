# Normalized required/preferred skills (86-list row 27): design note

Status: **offline evaluator + design only. No adapter, ingestion, scoring, API or UI change.**
Evaluator: `scripts/analysis/extract_skills.py`. Alias table: `scripts/fixtures/extract_skills_alias_table.json`.
Cases: `scripts/fixtures/extract_skills_cases.json` (SYNTHETIC). Tests: `scripts/scraper/test_extract_skills.py`
(there so the existing CI pytest step runs it). It is a simplified Python mirror of the merged TS contracts
`src/lib/jobs/skillRequirements.ts` / `skillRequirementNormalization.ts` (#928), which it does not change.

## Sources (nothing else is read)

| Source | Bucket |
| --- | --- |
| structured `requiredSkills` / `preferredSkills` | required / preferred |
| structured `skills` | unspecified (a flat list says nothing about must vs nice) |
| bullets under a Requirements / Qualifications / "What you'll need" heading | required |
| bullets under a Preferred / Nice-to-have heading | preferred |
| bullets under a Skills / Tech stack / Technologies heading | unspecified |

A cue in the bullet overrides the heading: "a plus" / "preferred" / "bonus" goes to preferred, "required" / "must"
goes to required. Both cues, or a required cue in a preferred list, go to `ambiguous`. So do "or" / "either" / "one of"
(alternatives) and negations ("not required"). Prose, title, responsibilities and company text never add a skill.

**Null rule:** a bucket the source never states is `null` with a reason in `bucketReasons` (`not stated in source`),
never `[]`. No source at all gives `status: not_stated` with reason `no skills field or skills/requirements section in
source`. Sources with no recognized skill give `skill sources present but no skill in row27-skill-alias-table-v1`.
`verify()` checks that every skill traces to a headed bullet or a structured value through a table alias, and that every
null has a reason; the mutation tests (a skill inferred from prose, a fabricated `[]`, a wrong canonical id, a null
without a reason) all fail it.

## Alias table format

```json
{
  "version": "row27-skill-alias-table-v1",
  "caseSensitiveInText": { "go": "Go", "node": "Node", "rest": "REST" },
  "excludedInText": ["js", "ts", "py", "pg", "gql"],
  "skills": [{ "id": "kubernetes", "name": "Kubernetes", "aliases": ["kubernetes", "k8s"] }]
}
```

- `id` and `aliases` mirror `GENUINE_SKILL_ALIASES` in `src/lib/matcher/scoring.ts` exactly; a test fails on drift.
  `name` is the display form.
- Text matching is whole-token and case-insensitive, longest alias first ("react native" beats "react"); the lookarounds
  stop "JavaScript" matching "java" and "go-getter" matching "Go". Aliases in `caseSensitiveInText` match only in that
  exact spelling in text; `excludedInText` aliases (too ambiguous in prose) match only in structured fields.

## How to extend

1. Add the skill to `GENUINE_SKILL_ALIASES` first (the scorer owns the vocabulary), then the same `id`/`aliases` plus a
   `name` here, and bump `version` (`row27-skill-alias-table-v2`).
2. An alias that is an ordinary word ("go", "rest", "swift") goes into `caseSensitiveInText` or `excludedInText`.
3. Add a synthetic case for the new entry. Unrecognized structured values (`unrecognizedStructured`) from an owner export
   are the work queue, ranked by count.

## Results

- **Raw adapter fixtures** (28): **0 extracted / 28 not_stated**. No fixture has a structured skills field or a headed
  skills/requirements list; lever-2001 says "Must have Python, Spark, and Kafka experience." in prose, which is not read.
- **Synthetic cases** (6): 4 extracted, 2 not_stated; required 3, preferred 3, unspecified 1, 3 ambiguous clauses, 1
  unrecognized structured value (Terraform).

## Where it would slot in later (not done here)

After description cleaning (row 26) and before persistence: store the normalized items beside the #928 contract output,
keyed by table version. Scoring reads them only after an owner decision.

shortcut: cue words per bullet, not per clause ("Java required, Kotlin preferred" goes to ambiguous instead of being
split); upgrade to the TS contract's clause scoping if owner data shows many such bullets.
