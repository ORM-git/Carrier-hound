# Evidence-to-jobs join + Workable/Recruitee sample classifier — PROPOSED, OFFLINE

Module: `scripts/scraper/evidence_job_join.py` (`contractVersion` `evidence-job-join-offline-v1`). Dry run is the only mode.
It reads only supplied files, writes only to `--out-dir`, and has no apply path, DB client or network code.
No run path imports it. It consumes #970's `offline_fetch_evidence.py` output (producer contract: #970 head `4fd905ac`,
doc `docs/proposed/python_fetch_evidence_schema.md`). It never imports #962's `fetch_evidence.py`.

## 1. Board identity resolver (DECIDED 2026-12-01)

Rule (same as the row 80 consumer): evidence carries `source` = provider name and `board` = bare token. The consumer derives
`source_id = lower(source) + ":" + lower(board)` and compares it case-insensitively and exactly, so a neighbour board never matches.

| function | contract |
|---|---|
| `canonical_source_id(provider, token)` | → `"<provider>:<token>"` lowercased. `("greenhouse","Stripe")` → `greenhouse:stripe` |
| `split_source_id(source_id)` | `"greenhouse:abc"` → `("greenhouse","abc")` (lowercased) |
| `validate_evidence_row(row)` | a #970 row must pass `canonical_source_id(payload.source, payload.board)`. It is never re-resolved |

Named errors (`BoardIdentityError.code`): `missing_provider` (bare token with no provider), `unknown_provider` (not in
#970's `PROVIDERS`), `board_not_bare_token` (empty, or contains `:` `/` or whitespace, e.g. `greenhouse:acme` as a board),
`no_evidence_for_board`, `provider_mismatch`.

Note: the Python writer (`fetchers.py`) stores `source_id` as `<provider>:<token>` with the seed token's original case. It does
not lowercase. Matching is therefore always case-insensitive and never byte-exact.

## 2. Mapping file `job_key_map.json` (`map` subcommand)

Inputs: #970 `job_fetch_evidence.jsonl` and `seen_events.jsonl`, a supplied jobs export (`[{id, source, source_id, source_job_id}]`),
and `--source/--board` for ONE board. Seen events are tied to the board through `provisional.fetchRef` on validated evidence rows.
A jobs row matches when `lower(source_id) == canonical`, `lower(source) == provider`, and `source_job_id == jobKey` (exact).

```json
{"contractVersion":"evidence-job-join-offline-v1","mode":"dry_run","source":"smartrecruiters","board":"acme",
 "canonicalSourceId":"smartrecruiters:acme","fetchRefs":["pyfe:382ab86f7ca601f3","pyfe:f7c870a4c6c4afd8","pyfe:faa67c7e1c6dcf1d"],
 "mapped":{"acme:a1":"00000000-0000-4000-8000-000000000001"},
 "unmapped":["acme:a3"],
 "ambiguous":{"acme:a2":["00000000-0000-4000-8000-000000000002","00000000-0000-4000-8000-000000000003"]},
 "counts":{"seenKeys":3,"mapped":1,"unmapped":1,"ambiguous":1},
 "livePersistence":false,"expiryInput":false,"approvalEvidence":false}
```
Unmapped and ambiguous keys are listed by name and left out of `mapped`. No id is ever guessed or picked. In the fixture,
`smartrecruiters:acme-labs` and `greenhouse:acme` rows carry key `acme:a3` and do not leak in.

## 3. Classifier `provider_classification_<provider>.json` (`classify` subcommand)

Workable/Recruitee only (Ashby/Lever are rejected, and their policy stays as #970 recorded it). It looks for an integer total at
`total` or `meta.total` on page 0. List keys: Workable `results`/`jobs` (id `shortcode`), Recruitee `offers` (id `id`).
The evidence row is built with #970's `evaluate_board_completeness` and the same payload shape (board = bare token, source = provider).

| input | classification | completeness | seenSetComplete |
|---|---|---|---|
| sample with total matching items | `sample_shows_provider_total` | `all_pages_ok_total_matches` | true |
| sample without total | `unknown` | `total_unknown` | false |
| no sample | `unknown`, `detail: "no supplied sample for <provider>"`, `evidence: null` | — | false |

```json
{"classification":"unknown","detail":"no supplied sample for recruitee","evidence":null,"provider":"recruitee",
 "seenSetComplete":false,"signal":null,"mode":"dry_run","livePersistence":false,"expiryInput":false,"approvalEvidence":false,
 "contractVersion":"evidence-job-join-offline-v1"}
```
**The Workable "with total" fixture is SYNTHETIC.** A positive classification of it proves the detector works, not that real
Workable responses carry a total. Only a real owner-supplied export can move Workable/Recruitee off `unknown`.

## Owner must run / decide
1. Supply real Workable and Recruitee sample exports (redacted), then run `classify` on them.
2. Decide #962's disposition (held, untouched by this PR).
3. Supply a real jobs export (id, source, source_id, source_job_id) for one board, then run `map` and review the unmapped/ambiguous counts.
4. The migration h reason gate stays with the backend lane. Nothing here touches migrations.
