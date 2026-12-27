# The skills vocabulary pass: a measured negative result

**Conclusion first.** Filling `jobs.skills` by matching a curated term list against job descriptions does not
reach a precision this product can ship. Three vocabularies were measured on the live corpus; none cleared 95%,
and **narrowing the vocabulary made precision worse**. The remaining gap needs bodies and a context-aware
extractor, not a word list. The score reads `jobs.skills`, so a wrong skill is worse than a blank one.

Nothing was written to the database. `skills_source = 'vocab-2026-12-27.v1'` was reserved for the pass and is
deliberately left unused: its absence is the record that no rows were written.

## The gap, measured correctly

| | rows |
|---|---|
| active jobs | 732,378 |
| `array_length(skills,1) >= 1` (carry skills) | 157,846 (21.6%) |
| `skills` is `[]` (empty array) | 563,985 |
| `skills` is NULL | 10,547 |
| **no skills at all** | **574,532** |

Of the 574,532, a 1,000-row draw found **860 with a description body of 200+ characters** (86%). The addressable
population is real; the matching is what fails.

## The three vocabularies

| vocabulary | terms | coverage of no-skills rows | precision (hand-read) |
|---|---|---|---|
| broad (everything attested in `jobs.skills` + healthcare terms) | 191 | 36.8% | 88.6% |
| broad, product and technology terms only | 130 | 16.4% | 90.2% / 90.7% / 89.1% |
| narrow (unambiguous product names only) | 101 | 5.2% | 84.5% |
| narrow + employer-name guard | 101 | 4.8% | 79.5% |

**Narrowing made it worse.** Concentrating on product names concentrates exactly the terms that are also company
names, ordinary English words, or acronyms with a second life in another field.

## Error classes, with the examples that matter

**The employer is the product.** "Our Enterprise Sales Executives target and close new business with Datadog's
largest customers"; "Databricks seeks an experienced attorney"; OpenAI scored twice on investor and citation
lists. An employer-name guard removes these and reveals a worse class.

**The acronym belongs to another field.** "CBT or other evidence-based approaches (MI, DBT, SFBT)" is
Dialectical Behaviour Therapy, not dbt. "Familiarity with ASTM, NASA, AWS industry standards" is the American
Welding Society. "unsteady multi-blade row CFD, flutter analysis" is aeroelastic flutter, not Flutter. "inscription
au tableau de l'OIIC" is the French professional register, not Tableau.

**The product name is a verb or a common noun.** "able to think and react on your feet" scored react.
"you excel at closing the gap" scored Excel. "agile work environment" scored Agile.

**Capability words are guesses.** "Build the best technology in-house using machine learning" scored machine
learning on a graduate analyst job; "we strive to conduct our patient care operation" scored patient care on a
customer-service job. This is why the capability half of the vocabulary was dropped: it is a model's job done
badly with a word list.

**Mislabelled sector vocabulary.** `derived_skills`' healthcare terms are not safe wholesale: in a job posting
"dental" is overwhelmingly a **benefit line** ("Health, Dental, Vision"), and it scored in 13 of 50 rows before a
benefit-context rejection. A vocabulary mined from the corpus is not automatically a vocabulary about the work.

## Two predicate bugs worth remembering

1. **`array_length` of an empty array is NULL, not 0.** `WHERE array_length(skills,1) = 0` therefore matches only
   NULL rows and silently samples the wrong population. Use `coalesce(array_length(skills,1),0) = 0`. This produced
   three confident coverage figures measured on 10,547 rows while they were reported as if measured on 574,532.
2. **A sample overlap measures the pool.** Two independent 1,000-row draws overlapping by 95 rows is the birthday
   collision for a pool of 10,547 (1000²/10,547), not sampling noise. If two draws overlap more than you expect,
   compute the pool size the overlap implies before trusting any rate from them.

## The one thing that worked

**Strip HTML before matching.** `re.sub(r'<[^>]{0,2000}>', ' ', body)`. Matching against raw description text
scores `css` from `class="... css-9jay18 ..."` and `php` from markup. Both vanish with the strip, and so does the
whole class of short terms that appear in class names. This is reusable by anyone matching terms against this
corpus, and it is a preprocessing fix, not a vocabulary one.

## What this means for the gap

65-94% of active jobs still have no skills after the most favourable estimate, and no vocabulary size closes that.
The remaining work is (a) bodies - 14% of no-skills rows have no usable description at all - and (b) a
context-aware extractor that can tell a requirement sentence from an about-us paragraph and a product from an
employer's name. The paused model arm was built for (b); the description backfill is (a).

## Evidence

Everything below is re-runnable, in `/workspace/skills-pass/` in the working sandbox:

- `match6.py` - the matcher (boundaries, guards, HTML strip, employer-name guard)
- `term_sets.json` - the 130-term broad set and the 83 excluded terms
- `term_sets_narrow.json` - the 101-term narrow set
- `bulk.py` - the keyset batch writer, with the corrected `coalesce` predicate. **Never run.**
- `samples*.json` - the five hand-read samples with the judged errors
- `pilot*.json` - the draws, so any figure above can be recomputed
