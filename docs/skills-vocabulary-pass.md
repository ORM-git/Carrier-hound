# The skills vocabulary pass: a measured negative result

**Conclusion first.** Filling `jobs.skills` by matching a curated term list against job descriptions does not
reach a precision this product can ship. Three vocabularies were measured on the live corpus; none cleared 95%,
and **narrowing the vocabulary made precision worse**. The remaining gap needs bodies and a context-aware
extractor, not a word list. The score reads `jobs.skills`, so a wrong skill is worse than a blank one.

Nothing was written to the database. `skills_source = 'vocab-2026-12-27.v1'` was reserved for the pass and is
deliberately left unused. Measured on the production table at 18:33 on 27 Dec 2026:

```sql
SELECT coalesce(skills_source,'(null)') AS src, count(*) FROM jobs WHERE is_active GROUP BY 1 ORDER BY 2 DESC;
-- (null)                  692,528
-- extract-2026-12-24.v1    39,937
```

The vocabulary label is absent from the set, not merely absent by name: the only two sources on active rows are
NULL and the December extraction run, and they sum to the active total. Measured 18:34 IST, 27 Dec 2026.

## The gap, measured correctly

| | rows |
|---|---|
| active jobs | 732,378 at 18:00, 732,465 at 18:34 |
| `array_length(skills,1) >= 1` (carry skills) | 157,846 (21.6%) |
| `skills` is `[]` (empty array) | 563,985 |
| `skills` is NULL | 10,547 |
| **no skills at all** | **574,532 at 18:00, 574,620 at 18:34** |

**These counts move with ingest** - 88 rows in half an hour on the evening of 27 Dec - so they are snapshots, not
constants. Both readings are given rather than reconciled: they are the same measurement at two times, and the
second is not a correction of the first.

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

The most favourable vocabulary covers 36.8% of the 574,532 no-skills rows, leaving 63.2% of that population - **49.6% of active jobs**. The narrow one leaves 94.8% of it - **74.4% of active jobs**. So 65-94% is the share of no-skills rows; against active jobs the range is 50-74%. No vocabulary size closes that.
The remaining work is (a) bodies - 14% of no-skills rows have no usable description at all - and (b) a
context-aware extractor that can tell a requirement sentence from an about-us paragraph and a product from an
employer's name. The paused model arm was built for (b); the description backfill is (a).

## Evidence

The scripts, term sets and hand-read samples are in this directory, so every figure above can be re-derived rather
than trusted:

- `match6.py` - the matcher: word boundaries, the guard table, the HTML strip, the employer-name guard
- `term_sets.json` - the 130-term broad set, and the 83 excluded terms with the exclusions carried in the doc above
- `term_sets_narrow.json` - the 101-term narrow set
- `bulk.py` - the keyset batch writer, with the corrected `coalesce(array_length(skills,1),0)` predicate.
  **Prepared and never executed** - see the zero-count above.
- `samples*.json` - the hand-read samples, each row carrying the term, the sentence it matched, and the row it came
  from, so the judged errors can be re-judged.

The draws themselves are not committed - they carry full description bodies. Each was taken with the same query
shape, and any figure can be reproduced by re-running it:

```sql
WITH s AS (
  SELECT id FROM jobs
  WHERE is_active AND coalesce(array_length(skills,1),0) = 0
  ORDER BY md5(id::text || '<salt>') LIMIT 1000
)
SELECT s.id, j.title, j.category, j.company, left(d.description_text, 6000) AS body
FROM s JOIN jobs j ON j.id = s.id
LEFT JOIN job_descriptions d ON d.job_id = s.id;
```

The salts used were `draw2`, `pilot3`, `truepop1`, `poststrip1`, `guard2`, `narrow1` and `narrow2`.
