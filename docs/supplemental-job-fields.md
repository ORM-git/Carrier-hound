# Benefits, why-join, recruiter, easy-apply (86-list row 84): design note

Status: **offline evaluator + design only. No wiring, no migration, no UI change.**
Evaluator: `scripts/analysis/supplemental-fields-evaluator.ts`, a thin runner over the merged row 84 contract
`src/lib/jobs/supplementalJobFields.ts` (#930). Tests: `src/lib/__tests__/supplementalFieldsEvaluator.test.ts`.

## Extraction rules (from the contract, unchanged)

| Field | Counted only from |
| --- | --- |
| benefits | an explicit benefits heading followed by bullets (`descriptionSections`), or a caller-mapped structured field |
| why_join | an explicit "Why join us / Why work with us"-style heading followed by bullets, or a mapped structured field |
| recruiter | a mapped structured field only (never title, employer, apply URL, or prose like "our recruiter Sam") |
| easy_apply | a mapped structured field only (never inferred from the apply host or vendor) |

Per job the evaluator emits `field -> { value, evidence }` (evidence = the exact structured `name: value`, or heading +
bullets) or `{ value: null, reason: "not stated in source" }`. Differing source values give
`{ value: null, reason: "conflicting source values" }` with every quote kept. Which ATS field means "recruiter" or
"easy apply" is an explicit mapping table, empty today: no repo fixture has such a field.

## Coverage on the fixture corpora

- **Raw adapter fixtures** (`scripts/fixtures` greenhouse, python canary, lever, ashby; 28 jobs): **0 / 0 / 0 / 0**
  (benefits / why_join / recruiter / easy_apply). One near miss: canary job 8172510 says "Benefits: health coverage and
  paid leave." as inline prose with no heading and bullets, so it stays null by design.
- **Synthetic corpus** (`scripts/analysis/fixtures/supplemental-fields-corpus.json`, 6 jobs): 1 / 1 / 1 / 1; absent,
  prose-only, conflicting and empty-structured jobs all null.

## Proposed normalized schema (later; owner-applied migration)

One nullable JSONB column per field on `jobs` (or one `supplemental` JSONB), each value carrying its evidence:

```
benefits:   { items: string[],  evidence: [{ kind: "headed_section" | "structured", heading|name, quote }], parser_version } | null
why_join:   { items: string[],  evidence: [...], parser_version } | null
recruiter:  { name: string, contact?: string, evidence: [{ kind: "structured", name, quote }], parser_version } | null
easy_apply: { value: boolean,   evidence: [{ kind: "structured", name, quote }], parser_version } | null
```

`null` means not stated; never `false` / `[]` as a stand-in. A conflict is stored as null plus a source-health note, not
a chosen value. Contact details in `recruiter` are personal data: they need the data-classification review
(`docs/data-classification.md`) and a Pro/redaction decision before any column exists.

## Where it would slot in later (not done here)

After normalization in the adapters' return objects: each adapter passes its own structured fields with an explicit
per-vendor mapping (e.g. a Greenhouse metadata name the owner confirms) to `extractSupplementalFields`, and ingest stores
the result. Display is a separate UI decision.
