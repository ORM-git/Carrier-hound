# Row 28: education and language requirements (design only)

Status: **proposal**. Nothing is wired yet.

- Evaluator: `scripts/analysis/extract_education.py`
- Tests: `scripts/scraper/test_extract_education.py`
- Fixture cases: `scripts/fixtures/extract_education_cases.json`

## What already exists on main

`src/lib/jobs/educationLanguageRequirements.ts` (#914) is the richer TS extractor, with buckets, field of study, `orEquivalent`, chain rules and conflicts. #870 shows Education/Languages sections on job detail.

This evaluator is the offline, report-only check, and every value carries its evidence quote. Its degree levels, language list and proficiency words copy the TS rules.

## Where values may come from

The evaluator reads only bullets under explicit headings:
- Education
- Languages
- Requirements/Qualifications
- Preferred

Title, Responsibilities, Benefits, About and prose are never read. For example, "Mentor Master's students" under Responsibilities is not a degree requirement.

- **Education.** A level is recorded only when the bullet names it: high school/GED, associate, bachelor/BSc/BA/B.Tech…, master/MSc/MBA…, doctorate/PhD.
  - Abbreviations are case-sensitive, and do not count when a capitalised word follows them ("MS Office" is not a degree).
  - Several levels in one bullet are kept together as alternatives, for example `["bachelor","master"]`.
  - "degree" with no level, and negations ("No degree required"), go to `ambiguous` and never become a value.
- **Language.** A language name counts only when it is used as a language. In a Requirements or Preferred bullet it also needs a proficiency or speaking/writing word next to it. Before any other word it is a modifier: "German tax law" goes to `ambiguous` as a modifier.
  - A proficiency is attached only when the bullet names exactly one language and one proficiency.
  - In any other case the proficiency is `null`, and the bullet is listed as not attributable.

## Proposed normalized schema

```json
{
  "education": [{"value": ["bachelor", "master"], "evidence": "Bachelor's or Master's degree in Computer Science", "source": "requirements"}],
  "languages": [{"value": "German", "proficiency": "Fluent", "evidence": "Fluent German", "source": "languages"}],
  "ambiguous": [{"field": "languages", "reason": "language name used as a modifier: German", "evidence": "Proficiency in German tax law", "source": "requirements"}],
  "reasons": {}
}
```

- A field with nothing stated is `null`, with `reasons.<field> = "not stated in source"`. It is never an empty list, and never a default such as "bachelor" or "English".
- `value` uses the same level ids as the TS `EducationLevel` union, so a later merge into the TS contract keeps ids stable.
- `evidence` is the whole source bullet, as it appears in the cleaned text.

`verify()` checks four things:
1. every value is named in its quote;
2. the quote is a bullet under an explicit heading of the recorded source;
3. a stated proficiency appears in the quote;
4. a `null` field carries the reason.

The mutation tests (a default bachelor, a default English, an invented proficiency, a value taken from Responsibilities, an upgraded level, null without a reason) must all fail `verify()`.

## Later wiring (not done here)

1. Keep the TS extractor (#914) as the one runtime source. Add the per-value `evidence` quote to it if the UI needs it.
2. shortcut: the Python language check reads only the next word, while TS reads whole chains ("English and German GAAP"). Either port the chain rule here, or drop this script once the TS contract reports evidence.

## Findings on the repo fixtures (3 Dec)

None of the 6 ATS records has an Education, Languages or Requirements heading, so both fields are `null` with "not stated in source".
