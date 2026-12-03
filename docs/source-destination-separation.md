# Source vs destination separation (86-list row 37): design note

Status: **offline contract evaluator + design only. No wiring, no adapter or ingestion change.**
Evaluator: `scripts/analysis/source-destination-leaks.ts`; tests: `src/lib/__tests__/sourceDestinationLeaks.test.ts`.
Companion to the apply-destination work (#903, `docs/verification/row37-provider-destination-audit.md`), which covers
`applyDestination`; this covers the text fields users read.

## Contract

Destination fields `title`, `company`, `location` and `description` must not contain source-system identifiers:

| Kind | Match | Examples |
| --- | --- | --- |
| `vendor_name` | whole token, case-insensitive | greenhouse, ashby, workday, smartrecruiters, workable, recruitee, bamboohr |
| `url_fragment` | case-insensitive substring | `boards.greenhouse.io`, `jobs.lever.co`, `jobs.ashbyhq.com`, `myworkdayjobs.com`, `.bamboohr.com` |
| `board_slug` | the row's own board token, whole token, **only when opaque** (contains a digit, `-` or `_`) | `acme-labs-2` |

No fuzzy matching. Every finding names the job id, the field and the token. Vendors whose names are ordinary words
(Lever, Join, Gem, Breezy, Pinpoint, Rippling, Oracle) are matched **only** by URL fragment, so "join our team" is not a
leak. A plain slug such as `stripe` is also the employer's name, so it is not matched. The denylist is data
(`DEFAULT_DENYLIST`, `row37-denylist-v1`); `--denylist file.json` swaps it. Known limit: "greenhouse" is matched as a
token, so a horticulture employer's own text would be reported for review.

## Results

- **Raw adapter fixtures** (`scripts/fixtures/{greenhouse,lever,ashby}-response.json`, `python-greenhouse-canary.json`;
  28 rows, mapped as the adapters map them, before any sanitizer): **0 leaks** in title / location / description
  (company is not in those responses; it comes from source config).
- **Synthetic corpus** (`scripts/analysis/fixtures/source-destination-corpus.json`, 8 rows): 7 leaks in 5 rows:
  title 1, company 1, location 1, description 4. Clean rows, an employer-name slug, ordinary words ("join", "lever")
  and substrings ("Workdays", "Greenhouses") are not reported.

## Where a guard would sit later (not done here)

1. **After normalization, before persistence**: one pure check over the `NormalizedJob` destination fields, beside the
   existing `RequisitionTracker` dedupe in `src/lib/jobs/highVolumeEnrichment.ts`, shared by `scripts/ingest.ts`,
   `scripts/board-ingest.ts` and (through the identity-contract mirror) the Python path.
2. **Report, don't rewrite**, at first: log `{source, source_job_id, field, token}` to source health. Stripping text
   automatically could damage legitimate content (a link the employer put in its own description).
3. **Serializer backstop**: the feed routes already mask by tier; a final assertion there (tests only) would catch
   regressions without touching stored data.
