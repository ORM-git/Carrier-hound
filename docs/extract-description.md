# Row 26: description cleaning and section splitting (design only)

Status: **proposal**. Nothing here is wired. The offline evaluator is `scripts/analysis/extract_description.py`
and its tests are in `scripts/scraper/test_extract_description.py` (that folder is where the existing CI pytest job looks).

## What already exists on main

- `src/lib/jobs/descriptionText.ts`: display cleanup (decodes entities, at most 3 passes, and removes script/style).
- `src/lib/jobs/descriptionSections.ts`: lifts bullets under explicit headings, for six sections.
- `src/lib/jobs/descriptionSectionPersistence.ts` (#924): a persistence model with evidence and an `unassigned` bucket.

The evaluator mirrors those heading rules. It adds the three things main does not have:
1. a markup-residue report;
2. boilerplate detection;
3. an `about` section.

## Proposed rules for later wiring

### Cleaning
1. Decode entities, at most 3 passes, because some feeds double-escape them.
2. Drop the contents of `script`, `style`, `iframe` and `object`.
3. Turn `li` into `- ` bullets, and block tags (`p`, `div`, `br`, `h1`–`h6`, `ul`, `ol`, `section`, `tr`) into line breaks.
4. Collapse whitespace and drop empty lines.
5. Report `residual_after_clean`: any tag or entity still left after cleaning. It must stay empty. If it is not, flag the row and do not show it as clean.

### Section splitting
- A section starts only at an explicit heading line. Markdown `#`, `**bold**` and a trailing `:` are allowed.
- Recognised sections: responsibilities, requirements, preferred, benefits, education, languages and about.
- Every section except `about` takes only the bullets under its heading. `about` also keeps prose lines.
- A paragraph, an unknown heading or a boilerplate line closes the open section.
- With no recognised heading, the description stays `unsplit` with one of these reasons:
  - `no explicit heading markers`
  - `headings present but no items under them`
  - `no description in source`

  Nothing is guessed from keywords.

### Boilerplate
| kind | matches (case-insensitive) |
|---|---|
| eeo | "equal (employment) opportunity employer", "without regard to race/sex/gender/age/religion", "EEO" |
| cookie | "we use cookies", "cookie policy/settings/preferences", "accept (all) cookies" |
| legal | "privacy notice/policy", "E-Verify", "reasonable accommodation(s)", "pay transparency", "applicant privacy" |

Every hit is reported with its kind, the exact matched string and the line number. Boilerplate never joins a section. The evaluator reports it but does not delete it: deleting is a display choice for later.

### Honesty check (`verify`)
Every section item must:
- sit at its recorded line in the cleaned text;
- have a matching explicit heading above it.

An `unsplit` report must have no sections and must give a reason. The mutation tests fabricate a section, invent an item, relabel a section and loosen the heading rule. `verify` must reject all four.

## Findings on the repo fixtures (3 Dec)
- The 6 ATS records (greenhouse ×2, lever ×2, ashby ×2) carry entity-escaped HTML and `script`/`style` blocks.
- Cleaning leaves no residue in any of them.
- None has a recognised heading. Ashby's `Research Focus` is not one, so all 6 are reported `unsplit` with a reason, and none has a section invented for it.
- One record has no description, and the report says so.

## Later wiring (not done here)
1. Port the `about` heading and the boilerplate list into `descriptionSections.ts`/`descriptionSectionPersistence.ts`, so there is still one parser and not two.
2. Run the evaluator on a raw-snapshot sample before showing the split to users.
3. shortcut: the Python heading rules copy the TS ones. Drop this script once the TS module reports markup and boilerplate itself.
