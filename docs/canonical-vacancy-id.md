# Canonical vacancy id (86-list row 20) — design only

Status: **design + offline evaluator. Nothing is wired, no column, no migration.** Evaluator:
`scripts/analysis/canonical-vacancy-evaluator.ts`, tests: `src/lib/__tests__/canonicalVacancyEvaluator.test.ts`.

## Problem

One real vacancy shows up as several `jobs` rows: one per location on the same board, the same role on two
ATS boards (or a board plus a feed), and reposts under a new `source_job_id`. Today's layers
(`docs/job-dedupe.md`) only remove exact repeats: `(source, source_job_id)`, `apply_url`, and the in-run
company::title::location keys. `dedupe_hash` (`docs/canonical-dedupe-hash.md`) is advisory and keys on the
first location segment, so two cities of one vacancy get two hashes. `job-dedupe.md` lists "location differs
between boards" as not covered. The row 20 contract (`src/lib/jobs/multiLocationVacancy.ts`, PR #920) groups
on exact explicit keys only; this note adds the similarity evidence it deliberately left out.

## Key

| Part | Source field | Rule |
| --- | --- | --- |
| employer | `company_id`, else `company` | `id:<company_id>` when stated; else `name:` + `cleanCompany(alias(company))`. Aliases come only from the row 34 alias table (repo data). An id-keyed row and a name-keyed row never match. |
| title | `title` | `cleanTitle` (NFKC, lowercase, whitespace). No synonym or seniority folding. |
| location bucket | `country_code`, `remote` | Stated ISO alpha-2 country, else `remote` when `remote === true` and no country. Cities collapse inside a country (that is the multi-location case). Different countries stay different vacancies (different hiring entity / pay). |
| description | `description` | Word 3-shingle Jaccard (HTML stripped). Same-key rows merge when similarity >= `similarityThreshold` (0.6 in `row20-cv-eval-v1`). |

Honesty rule: a part the source did not state is never derived. No country from location text, no employer
from the URL, no default threshold inside the evaluator. A row that cannot be keyed is excluded with a reason
(`missing_identity`, `missing_title`, `missing_employer`, `location_bucket_unstated`). A row without a
description never merges; its key-mates are reported as `description_unstated`.

## Derivation

```
canonical_vacancy_id = "cv1:" + sha256( lenframe("cv1", employer, title, bucket, anchor) )
anchor = min over members of "<source>:<source_job_id>" (lexicographic)
lenframe = "<utf8 byte len>:<part>" joined with "|"   (same framing idea as dedupe_hash v2)
```

The anchor separates two genuinely different vacancies that share a key (they fall into different
similarity components). Known limit: if a new member sorts below the current anchor, the id changes. Any
consumer must treat the id as re-derivable, not as a foreign key, until a stored mapping exists (below).

## Collision risks the evaluator reports

- `key_match_below_threshold`: same key, descriptions differ. These are the "different jobs that would merge"
  on the key alone; the similarity guard keeps them apart.
- `borderline_merge`: merged with similarity < threshold + margin. Review before trusting.
- `transitive_chain`: A~B and B~C merged A and C although A and C are below the threshold.
- `description_unstated`: shares a key but cannot be compared.

## Fixture corpus result (`scripts/analysis/fixtures/canonical-vacancy-corpus.json`, SYNTHETIC, 19 rows)

`rows=19 excluded=3 exact_duplicates=1 groups=10 multi_member_groups=4 largest_group=3`;
risks: `key_match_below_threshold=3 borderline_merge=0 transitive_chain=0 description_unstated=1`.
All 4 known-duplicate sets merged (3-city Acme incl. a cross-board copy, Globex across two boards with a
legal-suffix spelling difference, Initech repost, Umbrella remote on two feeds); all 6 near misses stayed apart.
The repo holds no live job rows, so no live counts are claimed.

## Where it would slot in later (not done here)

1. After normalization and the existing exact-identity dedupe, before insert: compute the key per row (pure).
2. Similarity needs the other members, so it runs as a batch step over active rows of one employer, not per row
   in the adapter. Candidate home: a post-ingest job beside `scripts/utils/crossSourceDedupe.ts`.
3. Storage (owner decision, separate migration PR): a nullable `canonical_vacancy_id` on `jobs` or a
   `vacancy_members(canonical_vacancy_id, job_id)` table, plus a dry-run audit view first, mirroring the
   `20261107a_jobs_role_dedupe.sql` pattern. Nothing reads it until the feed decides how to collapse members.
4. Never: deleting or expiring rows because they share an id. Members stay; display collapses them.
