# Employer facts provenance (86-list row 30): design note

Status: **offline evaluator + design only. No wiring, no migration, no UI change.**
Evaluator: `scripts/analysis/employer-fact-provenance.ts`; tests: `src/lib/__tests__/employerFactProvenance.test.ts`.

## Today

Employer facts live in `company_profile_facts` (`20261122a_company_profile_data.sql`): `fact_key`, `fact_value`,
`source_url`, `source_kind`, `retrieved_at`, `observed_at`, plus conflict columns. They come from first-party JSON-LD
(`src/lib/company-profile/enrichment.ts`) and Wikidata (`src/lib/company-profile/wikidata.ts`).

| Asked for | Fact key | Real source fields read today |
| --- | --- | --- |
| website | `website` | `jsonld:Organization.url`, `wikidata:P856` |
| HQ | `headquarters` | `jsonld:Organization.headquarters`, `wikidata:P159` |
| size | `employee_count_range` | `jsonld:Organization.numberOfEmployees`, `wikidata:P1128` |
| industry | — | **none.** `companies.category` is regex-derived (`scripts/scraper/enrichment.py`), not stated by a source |
| (others) | `overview`, `founded_year`, `linkedin_url`, `twitter_url` | `Organization.description` / meta description, `foundingDate` / `P571`, `sameAs` / `P4264`, `sameAs` / `P2002` |

**Gap:** provenance is page-level only. A stored fact says which page and which kind of source supplied it, but not which
**field** on that page. So "this HQ came from `Organization.headquarters`" cannot be checked later.

## What the evaluator checks

For every fact: a provenance record exists (`missing_provenance`), it has url/kind/retrieved_at (`incomplete_provenance`)
and it names a source field (`no_source_field`). That field must be one an extractor really reads for that key
(`dangling_source_field`; `unregistered_fact_key` covers keys no extractor defines). When the page snapshot is in the
repo, the field must exist there (`source_field_not_in_snapshot`) and state the value (`value_not_stated_by_source`).
Provenance for a fact that does not exist is `orphan_provenance`. Unknown means flagged with a reason; no value is ever filled in.

### Fixture results

- **Today's extractor over `scripts/fixtures/company-profile/official-pages.json`**: 6 facts (Affirm; the other two pages
  are correctly not verified by the extractor). **6/6 flagged `no_source_field`**, 0 verified. With the fields the
  extractor actually read attached, all 6 verify against the page's own JSON-LD (test), so the registry matches real data.
- **Synthetic corpus** (`scripts/analysis/fixtures/employer-fact-provenance-corpus.json`, 8 employers, 15 facts): 9 verified;
  missing 1, incomplete 1, dangling 2 (incl. industry), not in snapshot 1, value not stated 1, orphan 1.

## Proposed provenance shape (for later wiring)

One record per stored fact (and per conflict value):

```
{ fact_key, source_field,        // e.g. "jsonld:Organization.headquarters", "wikidata:P159"
  source_url, source_kind,       // as today
  fetched_at,                    // = retrieved_at today
  observed_at,                   // source's own as-of date, when stated
  extractor, extractor_version,  // "official-page-jsonld" | "wikidata", a version string bumped when parsing changes
  raw_sha256 }                   // hash of the fetched body, links to the raw snapshot (row 25 store)
```

Smallest wiring later: `extractOfficialCompanyPage` / the Wikidata parser attach `source_field` + `extractor_version` where
they already call `add(...)`; one nullable `source_field` column on `company_profile_facts` (owner-applied migration). The
evaluator then runs over an owner-provided read-only export. An industry fact needs a stated source (e.g. Wikidata P452)
before it can exist; until then it stays absent, not inferred.
