# Normalized title + occupation code (86-list row 24): design note

Status: **offline evaluator + design only. No adapter, ingestion, scoring or UI change.**
Evaluator: `scripts/analysis/title-occupation-evaluator.ts`. Table: `scripts/analysis/title-occupation-map.v1.json`.
Tests: `src/lib/__tests__/titleOccupationEvaluator.test.ts`. It builds on the merged row 24 contract
(`src/lib/jobs/titleOccupation.ts`, #919), whose `normalizeTitle` it reuses; that contract keeps seniority words and maps
only to internal categories. This slice adds the strip rules and an explicit occupation-code table.

## Normalization (in order, all from the table)

1. **Bracketed noise**: drop `(...)`, `[...]`, `{...}` segments (e.g. `(m/w/d)`, `[Req #4411]`); each is reported.
2. **Location suffix**: split at the **first** ` - `, ` – `, ` | `, ` / ` or `, `; drop the trailing segment only when every
   part is a known location term (`locationTerms` + country names and ISO codes from `src/lib/countries.ts`). "Engineer -
   Payments" keeps "Payments". Location words with no separator ("Remote Canada Engineer") are **not** stripped: that
   would need a guess about which word is the role.
3. `normalizeTitle` from #919 (NFKC, case-fold, punctuation).
4. **Seniority**: leading `seniorityLeading` tokens and trailing `seniorityTrailing` tokens (roman numerals, levels), never
   the last remaining token ("Lead" stays "lead").

## Occupation code

Exact lookup of the core title in `occupations[].titles`. Only codes in the table are emitted, as
`{ code, system: "SOC-2018", label, validated: false }`. Unmapped => `null` with reason
`core title "<x>" is not in row24-title-occupation-map-v1`. No near matches, no word overlap, no fallback code.
The seven SOC 2018 codes in v1 are **not validated against the official list in this repo**; the owner should check them
before anything reads them.

## Coverage

- **Raw adapter fixture titles** (`scripts/fixtures`, 28): 2 changed (seniority), 0 brackets, 0 location suffixes,
  **3 mapped / 25 unmapped**. Most unmapped titles are the Python canary's synthetic location-prefixed titles
  ("Chicago Remote Engineer") plus roles the table does not define (Program Manager, Payments Engineer, Data Engineering Lead).
- **Synthetic corpus** (`scripts/analysis/fixtures/title-occupation-corpus.json`, 10): 6 changed, 1 brackets, 3 location,
  2 seniority, **6 mapped / 4 unmapped**.

## Extending the table

Add a title variant to an existing entry's `titles`, or a new `{code, system, label, titles}` entry, and bump `version`
(`row24-title-occupation-map-v2`). Rules: one core title belongs to at most one code; codes come from the official SOC
2018 list (or another named system, recorded in `system`); add a fixture case for each new entry. Seniority and location
lists grow the same way. Unmapped titles from an owner-provided export are the work queue, ranked by job count.

## Where it slots in later (not done here)

After adapter normalization and before scoring: a pure step that stores `core_title`, `occupation_code`,
`occupation_system`, `occupation_map_version` (nullable, owner-applied migration) next to the raw title. The raw title
stays the display title. Scoring and filters would read the code only after an owner decision.
