# Row 19: remote-allowed countries, regions and timezones, data-quality view (Pack 5 A-2)

Status: **offline evaluator, report only.** `scripts/analysis/dq_remote.py` changes nothing in ingestion, serving,
matching or the UI, and nothing calls it at runtime.
Tests: `scripts/scraper/test_dq_remote.py`, run by the existing CI pytest step through tsx.
Cases: `scripts/fixtures/dq_remote_cases.json`.

## What it reuses and what it adds

- **Extraction is not re-implemented.** The evaluator runs main's merged
  `src/lib/jobs/remoteEligibilityDetails.ts` (`extractRemoteEligibilityDetails`) through tsx, in one batch. That
  extractor already reads only explicit statements, keeps every item's sentence and matched text, never expands
  regions, and reports conflicts.
- **#938 (open)** is a different thing: a TS checklist evidence bundle with a claim/state contract. This evaluator
  does not reproduce that bundle or its contract.
- **What this evaluator adds:**
  - One per-job output: `status` (`countries`, `worldwide`, `regions`, `timezones_only`, `conflicting` or `unknown`),
    plus `countries`, `regions`, `timezones` and `worldwide`, each item carrying `{field, quote, matched}`.
  - Regions are reported as regions, for example `EMEA` with the quote `Remote - EMEA`. The extractor files them under
    `ambiguous`.
  - Nothing stated means `status: "unknown"`, every value null, and `reason: "scope not stated"`. This covers bare
    "Remote" and a plain city.
  - Data-quality flags:
    - `conflicting_countries` / `conflicting_timezones`, taken from the extractor, with all evidence kept.
    - `stored_worldwide_but_text_restricts`
    - `stored_restricted_but_text_worldwide`
    - `stored_not_remote_but_location_remote`

    The last three compare the stored `remote` / `remote_eligibility` with the text, and report without correcting.
  - `honesty_violations()`:
    - Every quote must appear verbatim in the record.
    - A worldwide item must come from worldwide wording, never from "Remote" alone.
    - A country must never come from region text.
    - An unknown result must carry null values and its reason.

    Mutation tests fail on each of these fabrications.

## Results

| Corpus | Records | Status | Flags |
|---|---|---|---|
| Fixture cases | 19 | 4 countries, 2 regions, 2 conflicting, 3 timezones only, 2 worldwide, 6 unknown | conflicting countries 2, one of each stored-field flag |
| Repo corpus (`scripts/eval/ranking/synthetic-v1.json`, 27 jobs) | 27 | 4 countries, 23 unknown | none |

### Extractor gaps found (actual behaviour pinned, not fixed)

1. "Working hours: UTC-5 to UTC+1 overlap is required." The word "overlap" without hours drops the window and gives
   `overlap_without_hours`, so the job ends up `unknown`. Without the word, the same window is extracted.
2. "Hours: UTC-5 to UTC+1 with 3 hours of overlap." The window is dropped, and the overlap keeps only the first
   offset (UTC-5).
3. "Work from anywhere in the world." in a description gives `unknown`, although "anywhere in the world" is in the
   extractor's own worldwide list. "open to candidates worldwide" and "You can work from anywhere." are extracted.

## Proposed explicit region-to-country table (design only, not applied)

Regions stay regions until the owner approves a table. The proposed format is a versioned JSON file, not created
here:

```json
{
  "version": "region-table-v1",
  "approvedBy": null,
  "regions": {
    "DACH": {"countries": ["DE", "AT", "CH"], "source": "<citation or owner decision id>", "exact": true},
    "EMEA": {"countries": null, "source": null, "exact": false, "note": "no agreed membership; stays a region"}
  }
}
```

Extension rules:
1. **One row per region word** the extractor already matches (its `REGION` regex). Adding a word means changing the
   extractor and the table together.
2. **Expand only exact rows.** `countries` is a full ISO 3166-1 alpha-2 list, and `exact: true` only when the source
   defines the membership (e.g. EU member states). Marketing regions (EMEA, APAC, LATAM, Americas) stay
   `countries: null` and are never expanded.
3. **Cite every row.** Each row names its `source` (a citation or an owner decision id). A row without one is not used.
4. **Keep the region.** An expanded job keeps the region item and its quote next to the derived countries, and the
   countries are marked `derived_from_region`, so they are never shown as if the posting had named them.
5. **Version changes.** Any change bumps `version`, and a test pins the table, the same way the evaluator's pins work.

## Owner questions (listed, not answered)

1. Should "UTC-5 to UTC+1 overlap" keep the window (extractor gaps 1 and 2)?
2. Should "Work from anywhere in the world" count as worldwide (extractor gap 3)?
3. Should regions ever expand into countries? If yes, who approves each `exact` row of the table above?
4. When the stored `remote_eligibility` and the text disagree, which one should the product trust?
