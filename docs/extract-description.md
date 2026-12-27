# Description cleaning + section splitting (86-list row 26): design note

Status: **offline evaluator + design only. No adapter, ingestion, API or UI change.**
Evaluator: `scripts/analysis/extract_description.py`. Cases: `scripts/fixtures/extract_description_cases.json` (SYNTHETIC).
Tests: `scripts/scraper/test_extract_description.py` (placed there so the existing CI pytest step runs it).
It follows the heading discipline of the merged TS contracts `src/lib/jobs/descriptionSections.ts` and
`descriptionSectionPersistence.ts` (#924) and adds markup/boilerplate reporting and an `about` section.

## Proposed rules (in order)

1. **Clean**: decode entities until none remain (max 3 passes; double-escaped feeds such as `&lt;p&gt;` need two),
   drop `<script>` / `<style>` blocks with their content, turn block tags (`p`, `div`, `br`, `li`, `h1-6`...) into
   line breaks (`<li>` becomes `- `), strip the remaining tags. Report tag names, dropped blocks, the number of entity
   passes, and any **residue** (tag- or entity-shaped text) left after cleaning.
2. **Boilerplate**: a line matching an explicit pattern is reported as `{kind, matched, line}` and is never a section
   item; it also closes any open section. Kinds: `cookie` (we use cookies, cookie policy...), `eeo` (equal opportunity
   employer, without regard to race..., EEO, affirmative action employer), `legal` (E-Verify, reasonable
   accommodation, privacy notice/policy, all rights reserved).
3. **Split** only at a line that *is* a heading (after stripping `#`, `**`, a trailing `:`): responsibilities,
   requirements, preferred, benefits, education, languages, about (patterns in `HEADINGS`). Items are the bullets
   under it; `about` also takes prose lines. Any other paragraph or unknown heading closes the section, so footer
   prose cannot bleed in. Inline `Qualifications: Go and PostgreSQL.` is **not** a heading.
4. **Unsplit** keeps the cleaned text whole, with a reason: `no explicit heading markers`,
   `explicit headings found but no list items under them`, or `empty description`.
5. **Verify** (`verify()`): every section needs an explicit heading line and every item must appear in the cleaned
   text; unsplit needs a reason. The mutation tests inject a fabricated section, a fabricated item and a heading-less
   section, and all three fail.

## Results

- **Raw adapter fixtures** (greenhouse, python canary, lever, ashby; 28 descriptions): **0 split / 28 unsplit**
  (all `no explicit heading markers`); 26 carry markup, 4 had `<script>`/`<style>` blocks dropped, **0 residue**
  after cleaning, 0 boilerplate. The fixtures are short one- or two-paragraph texts, so they cannot show splitting.
- **Synthetic cases** (7): 3 split, 4 unsplit (2 no headings, 1 heading without items, 1 empty); one boilerplate
  case reports eeo, legal and cookie lines with the matched strings.

## Where it would slot in later (not done here)

After adapter normalization and before persistence, beside the #924 persistence model: cleaning would replace the
ad-hoc strip in `scripts/utils` sanitizers only after a parity run against stored descriptions (owner export). The raw
description stays authoritative; sections and boilerplate flags would be derived columns, re-computable by version
(`row26-extract-description-v1`). Display stays a separate UI decision.

shortcut: line-based patterns, no HTML parser and no language detection; upgrade if an owner export shows headings
or footers these patterns miss.
