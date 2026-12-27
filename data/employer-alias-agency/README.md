# Employer alias + agency table (86-list row 34) — provenance

`v1.json` (version `employer-alias-agency-v1`) is generated, offline, from repo files only:

```
npx tsx scripts/analysis/employer-alias-agency.ts --out data/employer-alias-agency/v1.json
```

**Nothing reads it at runtime.** Ingestion, profiles, filters, scoring, the API and the UI are unchanged. It sits below
the source-declared contract in `src/lib/companies/employerIdentityEvidence.ts` (#929): a provider's own
agency/employer field always outranks the name heuristic here.

## Sources (sha256 of the LF text, recorded in `v1.json.sources`)

| File | What is read |
| --- | --- |
| `scripts/scraper/enrichment.py` | `COMPANY_ALIASES` lines: reviewed token -> canonical name (provenance `file:line`) |
| `data/ats-company-registry.json` | `company`, `name`, `ats`, `token` |
| `scripts/scraper/company_seeds.json` | `layer1_public_ats` `name`/`token`; `workday_cxs` `name`/`tenant` |
| `data/ats-candidates.json` | `company`, `ats`, `token` |
| `data/ats-candidates-all.json` | `company`, `ats`, `token` (only 551 of 27,588 rows state a company) |

Every alias carries its provenance (`file[index] (board ats:token)` or `file:line`); every canonical carries
`canonicalProvenance`. These files are read only, never edited.

## Alias rules (no similarity, no guessing)

1. A reviewed `COMPANY_ALIASES` entry: token -> canonical name.
2. One board (same `ats` + `token`) stated with two or more different company names across the files above.
   Canonical = the reviewed name when one matches, else the first claim in file order (registry, seeds, candidates).

Resolution is exact after NFKC/case/whitespace folding. "Microsoft India" never resolves to "Microsoft"; no prefix match.

**The MAP case.** Board token `map` appears on Greenhouse and BambooHR with no company name in any repo file. It is
listed under `unresolved` (token -> ATS list) and never aliased; it also does not resolve to Mapbox / Maple / Mapa.
941 tokens are in this state.

## Agency rules

Flag only when a **spaced employer name** contains an explicit term (`agency.rules`): staffing, recruitment,
recruiters, recruiting firm/agency/group/partners/solutions, headhunter(s)/headhunting, executive search,
employment/placement/temp agency, manpower services/solutions/consultants. Everything else is **not flagged, with a reason**:
`no_name_stated`, `single_token_not_read` (board tokens and one-word names), `no_explicit_agency_term`, `control:ats_vendor`.

False-positive controls: "agency" alone (Criminal Justice Agency, The Brand Agency), consulting/services/solutions,
"talent" and "campus recruiting" never flag; ATS vendors (SmartRecruiters, Recruitee, ...) are an explicit control list.
`agency.tokensNotRead` lists 129 board tokens containing agency-like words. Tokens are never classified, so real
staffing firms in that list are **missed by design** (conservative), and none is flagged.

## v1 counts

98 reviewed alias entries; 1,157 name claims, 799 distinct names; **55 alias rows / 64 aliases**; 941 unresolved
tokens; **0 agency flags** (587 single-token, 212 multi-word names with no explicit term); 129 tokens not read.
Zero flags is the honest result: no stated company name in repo data contains an explicit staffing term.
