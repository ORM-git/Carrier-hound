# Score movement depends on the shape of the posting, so stratify by it

Any measurement of a change to the skills part of the score has to be split by whether the posting carries its own
skills array. If it is not, the same change measures as 0% on one sample, 10% on another, and 0.36% on the population -
all three honest, none of them the rate.

## Why the two populations behave differently

`resumeSkillsPart` in `src/lib/jobs/recommendations.ts` has two branches, and only one of them can move when the
resume's skills list changes:

- **The posting lists its own skills.** The part is coverage: how many of the job's listed skills the resume also has,
  compared through `skillKey`. Both spellings of a skill collapse to the same key, so cleaning the resume's list
  rewrites the strings without changing the set of keys it matches. Nothing moves.
- **The posting lists no skills.** The part falls back to scanning the title and description with one regex per resume
  skill and counting matches. Here the exact string matters: a fragment like `Sys-` matches the word "systems" in the
  text, and the cleaned name `System Design Basics` matches the phrase instead. Cleaning can therefore *lower* the
  part, and a longer name can miss where a fragment hit.

So a change to what the resume's skills list contains can only move scores on the second population, and a change that
rewrites a stored list can only lower it there. That is not a quirk of one fix: it is the shape of the two branches.

## What it measured on 16 Dec

The read-time resume cleaner (#2568) normalises a stored skills list before ranking sees it. Scoring 5,000 active jobs
twice for the account whose stored list held debris - identical answers, only the skills list swapped, stored against
cleaned:

| population | rows | rows that changed score |
| --- | --- | --- |
| posting carries a skills array | 2,217 | 0 |
| posting carries no skills array | 2,783 | 18 (0.65%) |
| all rows | 5,000 | 18 (0.36%) |

1 up and 17 down; largest moves +6.18 and -7.67 raw; 4 rows crossed a band a reader sees, every one of them
GOOD MATCH to FAIR MATCH. The second account's stored list was already clean, and 0 of 5,000 moved for it.

The sample was drawn as a pool by `md5(id)` over active jobs, filtered to bodies of 60 characters or more, then
round-robin across 46 strata of category x has-skills. That is what makes the split above readable; a sample drawn any
other way cannot produce it.

## The two samples that got it wrong, and why

- **200 rows sampled at random within category, every one carrying a skills array: 0 of 200 moved.** Structurally
  guaranteed. The population that can move was not in the sample.
- **40 newest active engineering rows: 4 of 40 moved, 10%.** Newest rows are skewed toward bare-bones postings with no
  skills array, so the population that can move was over-represented. 10% is roughly fifteen times the real rate.

Neither sample was dishonest. Both were unstratified, and the property that decides the answer was the one nobody
stratified on.

## The rule

1. **Split every skills-part measurement by has-skills before quoting a rate.** Overall numbers hide a 0% population
   and a 0.65% population behind a 0.36% average that describes neither.
2. **Do not sample the newest rows for a rate.** Newest is a fine way to find a defect and a bad way to size one.
3. **Report the denominator with the count.** "0 of 2,217" and "no rows affected" are different claims; only the first
   is checkable.
4. **When two samples disagree, find the population difference before averaging.** An average of 0% and 10% would have
   been the worst available answer here.
