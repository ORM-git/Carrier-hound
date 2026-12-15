# Education + language requirements (86-list row 28): design note

Status: **offline evaluator + design only. No adapter, ingestion, matching, API or UI change.**
Evaluator: `scripts/analysis/extract_education.py`. Cases: `scripts/fixtures/extract_education_cases.json` (SYNTHETIC).
Tests: `scripts/scraper/test_extract_education.py` (there so the existing CI pytest step runs it). A simplified Python
mirror of the merged TS contract `src/lib/jobs/educationLanguageRequirements.ts` (#914), which it does not change.

## Extraction rules

- Read only bullets under explicit **Education / Languages / Requirements / Preferred** headings. Title, company,
  location, seniority and prose are never read ("London", "English-speaking clients" in prose give nothing).
- Education: any Education bullet; a Requirements/Preferred bullet only if it names a level (high school, associate,
  bachelor, master, doctorate; case-sensitive abbreviations, so "MS Office" is not a degree) or says degree/diploma.
  Several levels joined by "or" / "/" are alternatives; otherwise ambiguous. Field of study only as written after "in".
- Languages: any Languages bullet; a Requirements/Preferred bullet only if it names a language **and** a proficiency
  or a speaking/writing/language word ("German tax law" is not a language requirement). A proficiency is attached only
  when the bullet names exactly one language and one proficiency.
- Bucket: section default (Requirements = required, Preferred = preferred, Education/Languages = unspecified),
  overridden by a cue in the bullet. Both cues, a required cue in a Preferred list, or a negation ("no degree
  required") go to `ambiguous` with the quote, never to a value.
- `verify()`: every value's evidence is a headed bullet in the source; levels, field, language and proficiency are in
  that quote; nulls carry a reason; `[]` is rejected. Mutation tests (a default bachelor's degree, a default English
  from the location, a fabricated proficiency, an upgraded level, a null with no reason, `[]` for none) all fail it.

## Proposed normalized schema (later; owner-applied migration)

```
education_requirements: {
  value: [{ levels: ("high_school"|"associate"|"bachelor"|"master"|"doctorate")[], field: string|null,
            or_equivalent: boolean, bucket: "required"|"preferred"|"unspecified", evidence: string }] | null,
  reason: "not stated in source" | null,
  parser_version: "row28-extract-education-v1"
}
language_requirements: {
  value: [{ language: string, proficiency: string|null, bucket: "required"|"preferred"|"unspecified", evidence: string }] | null,
  reason: "not stated in source" | null,
  parser_version: "row28-extract-education-v1"
}
ambiguous: [{ field: "education"|"languages", reason: string, evidence: string }]
```

`null` + reason means the post does not say; it never means "no requirement", and nothing defaults to a degree or to
English. Proficiency stays as written (CEFR mapping would be a later, versioned step).

## Results

- **Raw adapter fixtures** (28): **0 education / 0 languages stated, 0 ambiguous**. The fixtures have no headed lists.
- **Synthetic cases** (4): education stated in 1 (2 requirements), languages stated in 1 (3 requirements), 2 ambiguous
  (negated, mixed cues), and an absent case returning both null with `not stated in source`.

## Where it would slot in later (not done here)

After description cleaning (row 26) and before persistence, beside the #914 contract output; matching or filters read
it only after an owner decision.

shortcut: keyword rules per bullet, not the TS contract's language-chain/modifier analysis; upgrade if owner data shows
"<Language> <noun>" modifiers in Languages sections.
