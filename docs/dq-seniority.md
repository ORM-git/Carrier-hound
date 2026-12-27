# Row 16: seniority level and years of experience (Pack 5 A-3), design note

Status: **offline evaluator, report only.** `scripts/analysis/dq_seniority.py` changes nothing in ingestion, filters,
matching or the UI, and nothing calls it at runtime.
Tests: `scripts/scraper/test_dq_seniority.py`, run by the existing CI pytest step through tsx.
Cases: `scripts/fixtures/dq_seniority_cases.json`.

## Sources (explicit statements only)

| Output | Read from | Reused code (read, never edited) |
|---|---|---|
| Level from the title | leading seniority tokens and trailing level tokens | row 24's `seniorityLeading` / `seniorityTrailing` lists and its positional rule (#1073, `scripts/analysis/title-occupation-map.v1.json`). The real file is used once #1073 merges. Until then a pinned copy with provenance is used (`scripts/fixtures/dq_seniority_tokens.json`), and a test requires the copy to equal the real file. |
| Level from the description | only the explicit phrases main's `LEVEL_ALIASES` accepts: "entry level", "mid-level", "senior level", "new grad", "internship" | `src/lib/jobs/experienceLevels.ts` |
| Years | the description | main's merged `extractYearsEvidence` (`src/lib/jobs/requiredYears.ts`), run through tsx with its evidence. It already rejects company age, candidate age, negated and ambiguous text. |

Never read: salary, company, company size, industry. A test feeds the same posting with and without huge salary and
company fields and requires identical output.

Each output has `value` + `evidence` (field, verbatim quote, matched token). An absent value is null with
`reason: "not stated in source"`. An unusable years mention gives `"years statement not usable: <status>"`, and a level
token without an agreed level gives `"level token [...] has no agreed level"`. `honesty_violations()` rejects any value
without a verbatim quote and any null without a reason. Mutation tests check this.

## Conflicts (flagged with both evidences, never resolved)

| Code | Rule (config `CONFLICT` at the top of the script) |
|---|---|
| `junior_title_vs_years` | intern/entry title, and the stated minimum years ≥ 5 |
| `senior_title_vs_years` | senior/lead/director title, and the stated upper bound ≤ 2 years |
| `title_vs_description_level` | title and description state different levels: level value null, `candidates` listed |
| `multiple_title_levels` | the title itself states two levels (e.g. "Senior Junior Developer") |

## Proposed normalized level scale (design only)

Use main's existing scale, `CANONICAL_EXPERIENCE_LEVELS` (`intern < entry < mid < senior < lead < director`), with
no new levels. The proposed token mapping is below. Each row cites main's existing vocabulary, and a test checks it
against `LEVEL_ALIASES`:

| Token(s) | Level | Source on main |
|---|---|---|
| intern | intern | `LEVEL_ALIASES.intern` |
| junior, jr, associate, entry-level | entry | `LEVEL_ALIASES.junior`, `ENTRY_KEYWORDS` (associate) |
| mid, mid-level | mid | `LEVEL_ALIASES.mid` |
| senior, sr | senior | `LEVEL_ALIASES.senior`, `SENIOR_KEYWORDS` (`sr.`) |
| lead, staff, principal | lead | `LEVEL_ALIASES.lead/staff`, `LEAD_KEYWORDS` |
| graduate, I/II/III/IV/V, 1-4, L1-L6 | **none** (null + reason) | no agreed company-independent meaning |

The years stay a separate field (`min_experience_years` / `max_experience_years`, the existing columns), and a level is
never derived from years or years from a level. When both are stated and disagree, the conflict flag is the output.

## Results

| Corpus | Records | Level | Years stated | Flags |
|---|---|---|---|---|
| Fixture cases | 17 | senior 3, lead 2, entry 2, intern 1, conflicting 2, null 7 | 5 | one each of the 4 conflict codes |
| Repo corpus (`scripts/eval/ranking/synthetic-v1.json`) | 27 | senior 5, lead 3, entry 3, null 16 | 0 | none |

Behaviour of the reused rules, pinned as it is:
- "Lead Generation Specialist" gets level **lead**, because row 24's leading-token rule reads "Lead" as seniority.
- "Software Engineer, Senior" gets **null**, because a trailing "Senior" is not a row 24 trailing token.
- "No experience required." gives no years (null, "not stated"). The extractor does not turn it into 0.

## Owner questions (listed, not answered)

1. Should row 24's leading-token rule skip "Lead" when it is part of an occupation ("Lead Generation")?
2. Should a trailing ", Senior" or "(Senior)" count as a title level?
3. Should "graduate" and the company-specific level tokens (II, L4) ever map to a level?
4. Should "No experience required" become `min_experience_years = 0`, or stay null?
5. Are the conflict thresholds (junior with 5+ years, senior with ≤ 2 years) right?
