# Job/company data evidence bundle

Covers rows 15, 16, 19, 20, 28, 30, 31, 35, 37, 39, 44, 79, 85 and 86.

Module: `src/lib/checklist/dataEvidence.ts` (`checklist-data-evidence-v1`). It is pure and unwired.

## Shared model
A caller passes **claims**: `{ ref: { source, sourceRowId, observedAt, mappingVersion }, field, value, span? }`.

`resolveClaims` returns `{ contractVersion, row, field, state, reason, value?, evidence }`, where `state` is one of `present`, `unknown`, `conflicting`, `stale` or `blocked`.

How the state is decided:
- **Not evidence:** a claim missing any part of its source reference, its value, or (where required) its exact source span.
- **unknown:** no usable claim.
- **conflicting:** claims disagree. Every claim is kept and none is chosen. Arrays are compared ignoring order.
- **stale:** the newest claim is older than the caller's `maxAgeMs` at the caller's `now`. It is reported, never refreshed.
- **blocked:** the freshness policy is incomplete.

## Rows
| Row | Function | Rule |
|---|---|---|
| 15 | `occupationVsIndustry` | `employer_industry` claims go only to the industry result, never to occupation |
| 16 | `seniorityAndYears` | Years come only from description spans, via the existing `extractYearsEvidence`; the title is never read. Seniority comes only from explicit source fields. |
| 19 | `remoteConstraints` | `allowed_countries` and `timezone_constraints` claims; location text is passed through unparsed |
| 20 | `canonicalVacancies` | Wraps the merged `groupMultiLocationVacancies` (deterministic, exact-match) |
| 28 | `educationLanguage` | Required and preferred results are kept separate, and each needs a source span |
| 30 | `companyFact` | Freshness-aware fact; can be stale |
| 31 | `leadershipOrNews` | Needs a span (source URL or text); can be stale |
| 35 | `applicantCount`, `deletionAndRepost` | Count only when the source schema defines it. Deletion means a removal after a sighting; repost means a repost after a removal. |
| 37 | `providerSourceDestination` | Provider, source and destination are separate. The destination comes from the existing URL classifier, is always `url_only`, and is never `directEmployerVerified`. |
| 39 | `dailyMetrics` | Wraps the merged row 39 metric and reports these separately: fetches, source-row arrivals, updates, canonical-new, cross-board duplicates, reposts, retained-today display |
| 44 | `logoDecision` | Hosted logo, then a non-ATS/aggregator employer domain, then hide. ATS and aggregator hosts never count. |
| 79 | `identityDecision` | Only matching authoritative keys merge. Similarity alone gives `review_candidate`. |
| 85 | `companyProfileFields` | Allowlisted: company_url, founded_year (integer), employee_range. `crunchbase_url` and `proprietary_verification` are `blocked` unless sourced. |
| 86 | `hiddenJobSemantics`, `applicantCount` | `unknown` unless the source schema defines them |

## Proposed row 20 SQL (text only, NOT applied)
```sql
-- canonical_vacancies(id, employer_key, normalized_title, canonical_vacancy_id, contract_version, created_at)
-- canonical_vacancy_locations(vacancy_id, job_id -> jobs.id, location_key, work_model,
--   UNIQUE (vacancy_id, location_key)); source identity stays jobs_source_source_job_id_unique.
```

## Not proven
Live coverage of any field. Row 33 (funding, investors, H1B) and row 36 (social connections) are owner decisions; see `checklist_closeout.md`.
