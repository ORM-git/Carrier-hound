# Deterministic synthetic corpus (Pack 4 A-3): design note

Status: **offline test data only. Nothing reads it at runtime.**
Generator: `scripts/analysis/corpus_gen.py`. Committed corpus: `scripts/fixtures/parity_corpus_seed42.json`
(300 rows, 40 employers). Tests: `scripts/scraper/test_corpus_gen.py` (run by the existing CI pytest step).

## Guarantees

- **Deterministic:** same seed + same knobs give byte-identical output. Only `random.Random(seed)` is used; there is
  no wall clock (timestamps are offsets from the `anchor` knob), no network, and no `hash()`-dependent ordering.
  A test regenerates the committed file from the knobs recorded in its `_meta` and requires byte equality.
- **Clearly synthetic:** employers are `SynthCo-NNN` (ids `synth-emp-NNN`), cities are `Synthville-NN`, boards are
  `synthco-NNN`, products are "synthetic product NN". No realistic company names.
- **Honest nulls:** a field the generator decides to omit is written as `null`, listed in `_gen.missing`, and must stay
  null; nothing downstream may fill it.
- **Ground truth:** each row carries `_gen.kind` (`original`, `cross_post` of an earlier row on another vendor with a
  new `source_job_id`, or `exact_duplicate` repeating an earlier row's `(source, source_job_id)`) and `_gen.of`.
  Evaluators must ignore `_gen`; tests use it to score them (e.g. row 20 should merge cross-posts and report exact
  duplicates).

## Knobs (top of `corpus_gen.py`, recorded in `_meta.knobs`)

| Knob | Default | Meaning |
| --- | --- | --- |
| `seed` | 42 | RNG seed |
| `count` | 300 | rows, duplicates included |
| `employers` | 40 | number of `SynthCo-NNN` employers |
| `crossPostRate` | 0.12 | share of rows that re-post an earlier vacancy on another vendor |
| `exactDuplicateRate` | 0.03 | share of rows that repeat an earlier row verbatim |
| `missingFieldRate` | 0.15 | per optional field (`location`, `country_code`, `remote`, `description`, `posted_at`, `last_seen_at`, `expires_at`, `company_id`), chance of `null` |
| `remoteRate` | 0.2 | share of remote flags that are true |
| `headedDescriptionRate` | 0.5 | share of descriptions with explicit Requirements / Nice to have / Benefits headings |
| `vendorMix` | greenhouse .35, lever .25, ashby .2, workday .12, smartrecruiters .08 | source vendor weights |
| `anchor` | 2026-12-01T00:00:00Z | reference instant for every timestamp |

## Regenerating

```
python scripts/analysis/corpus_gen.py                              # rewrites parity_corpus_seed42.json
python scripts/analysis/corpus_gen.py --seed 7 --count 1000 --out <file>   # ad-hoc corpus, not committed
```

Change a knob default only together with the committed file (the drift test fails otherwise), and bump
`GENERATOR_VERSION` when the generation logic changes. Commit another seed only as `parity_corpus_seed<N>.json`.

## Use (later, not wired here)

Feed `rows` to the Pack 1-3 evaluators and the parity harness to compare TS and Python findings at a larger
scale than the hand-written fixtures, and score row 20 grouping against `_gen` ground truth.
