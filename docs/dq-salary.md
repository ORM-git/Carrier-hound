# Row 21: salary amount / currency / period audit (Pack 5 A-1)

Status: **offline evaluator, report only.** `scripts/analysis/dq_salary.py` reads job records and emits flags; it never
edits adapters, ingestion, the parser or serving code, and nothing calls it at runtime.
Tests: `scripts/scraper/test_dq_salary.py` (existing CI pytest step). Cases: `scripts/fixtures/dq_salary_cases.json`.

```
python scripts/analysis/dq_salary.py     # flag counts over the fixture cases and the repo corpus
```

## Input and output

Input: one record in the normalized job shape: `salary_min`, `salary_max`, `currency`, `salary_period`,
`salary_period_stated`, `salary_text`, plus an optional `source_period_label` (the source's own pay-range title, e.g.
Greenhouse `pay_input_ranges[].title`).

Output: `stated` holds the values as the source gave them. `period` and `currency` are null when not stated, and
nothing is ever defaulted. `honesty_violations()` checks this, and mutation tests fail on a fabricated `yearly` or `USD`.
The output also has `magnitude` (`ok`, `flagged`, or null when not checkable), `notes`, and `flags[]`. Each flag has
`{code, reason, evidence}`, and the evidence carries the numbers.

## Flag catalogue

| Code | Fires when | Evidence |
|---|---|---|
| `swapped_min_max` | `salary_min > salary_max` | min, max |
| `zero_amount` / `negative_amount` | an amount is 0 (a sentinel) or below 0 | the amount |
| `implausible_range_width` | max/min > `maxMinRatio` (5, as in the parser) | min, max, ratio |
| `currency_not_stated` | amounts present, currency null | none |
| `currency_invalid` | the currency is not an active ISO 4217 code | currency |
| `currency_mismatch` | `salary_text` states another currency or a second one (ISO codes or unambiguous symbols; `$` never implies USD) | currency, text currencies |
| `period_set_but_not_stated` | `salary_period` is set but `salary_period_stated` is false (a default, not the source). Reported period becomes null | period |
| `magnitude_implausible_for_period` | the stated period's bounds do not fit the amounts (e.g. 160k-210k labelled hourly) | period, amounts, bounds, the periods that do fit |
| `label_amount_conflict` | `source_period_label` names a period whose bounds do not fit the amounts (the #1072 "Hourly rate" + 160k-210k canary) | label, amounts, fits |

A missing period is not a flag. It is a note ("period not stated in source: left null, never guessed"), and with no
period the magnitude check is skipped.

## Thresholds (config block at the top of the script)

The bounds mirror `validateSalaryScale()` in `src/lib/salary/parser.ts` on main, read and not imported:

| Currency | hourly | monthly | yearly |
|---|---|---|---|
| USD, EUR, GBP, CAD, AUD, CHF, SGD, NZD | 10-600 | 800-50,000 | 15,000-1,500,000 |
| INR | 100-25,000 | 8,000-2,500,000 | 100,000-35,000,000 |

Any other currency is **not checked** (`magnitude: null`, note "no bounds configured"). The parser does something
different: it measures every non-INR currency with the Western bounds. See owner question 2.

## Relation to existing PRs (read, not duplicated)

- **#1068 (merged)** added the `salary_period_stated` flag and period labels in the adapters and `parser.ts`. This audit
  consumes that flag (`period_set_but_not_stated`) and does not re-detect periods from free text.
- **#1072 (merged)** made the Python Greenhouse fetcher keep the period null when an "Hourly rate" title carries
  yearly-sized amounts. Its canary fixture (`scripts/fixtures/python-greenhouse-canary.json`) is part of this audit's
  repo corpus as raw `pay_input_ranges`. The audit flags the raw source, and the adapter on main already handles it.
- **#1094 (open)** drops the period suffix when serving a salary whose period is null. That PR is serving-side; this
  audit only reports and touches none of its files.

## Results

| Corpus | Records | Flagged | Flags |
|---|---|---|---|
| Fixture cases | 20 | 13 | swapped 3, label conflict 2, magnitude 2, currency mismatch 2, currency not stated 1, invalid 1, width 1, zero 1, negative 1, period-not-stated default 1 |
| Repo corpus (#1072 canary raw ranges + custom-connector expected rows) | 4 | 3 | swapped 2, zero 2, label conflict 1 |

The repo-corpus flags are raw-source issues: Greenhouse `max_cents: 0` one-sided ranges, and the swapped "Hourly rate"
range. On main the adapter turns `0` into null and leaves the period null. The canary test pins this.

## Owner questions (listed, not answered)

1. `supabase/migrations/20261001_phase1_storage_optimization.sql` declares `salary_period TEXT DEFAULT 'yearly'`. An
   insert that omits the column stores `yearly` for a period the source never stated. Should the default be dropped,
   so that unknown stays null (the `period_set_but_not_stated` flag)?
2. `validateSalaryScale()` measures every non-INR currency (JPY, KRW, IDR and others) with USD-sized bounds, so a
   JPY 6,000,000 yearly salary is rejected as implausible. Should bounds be per currency, or should the check be
   skipped when no bounds exist (this audit's behaviour)?
3. A source range with `min > max` (the canary's raw 210k/160k) is silently re-ordered by the Python adapter: the
   canary test expects `(160000, 210000)`. Is a silent swap intended, or should it be flagged or nulled?
