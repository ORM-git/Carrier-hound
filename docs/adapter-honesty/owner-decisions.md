# Adapter honesty: three owner decisions after #997

#997 made the breezy, personio, teamtailor and recruitee adapters omit any field the source does not state. Three places outside the adapters still assume those fields are present. This page lays out each one as a decision with its options. **It decides and implements nothing.**

The four vendors are not in any live ingest config, and recruitee and personio are gated to `enabled:false`. So nothing breaks today. These decisions block **activating** those two vendors.

Line references are as of #997 head `319d1208`.

---

## D1. `jobs.location` is `text NOT NULL`

**Where:** `supabase/schema.sql:33`. The writer sends `location: j.location` (`scripts/ingest.ts:815`).

**What breaks:** any honest row with no stated location fails the insert. Rows are written in batches of 50 (`ingest.ts:803`), so in one statement the whole batch likely fails with it; the writer's per-row retry behavior was not checked. In the refreshed fixtures, recruitee `1002` (a remote job), personio `2002` and teamtailor `302` all have no location.

| option | what it means | tradeoffs |
|---|---|---|
| **A. Drop NOT NULL** (migration) | absent location is stored as NULL | Most honest. Needs a prod migration, and the live column must be checked first: the repo schema and prod have drifted before. 59 non-test files under `src/` read `.location`, and their null-safety has not been audited. `computeDedupeHash(…, j.location)` would receive `undefined`. |
| B. Keep NOT NULL, write `''` | empty string means "not stated" | No migration. But `''` and NULL mean the same thing in two shapes, and every reader that tests truthiness must already handle `''`. |
| C. Keep NOT NULL, skip rows without a location | the writer drops them | No schema change. Loses real jobs, especially remote ones. That is a coverage regression hidden as a filter. |
| D. Write-time sentinel (`'Unspecified'`) | what the adapters used to do, moved into the writer | No migration. It brings back the fabrication #994 flagged, one layer down. Only acceptable with a provenance flag, and that means a schema change anyway. |

**Unblocks:** inserting honest rows without a location. This is a prerequisite for any `enabled:true` recruitee or personio entry. D3 depends on it: the writer cannot send NULL until the column allows it.

---

## D2. `NormalizedJob` requires `location`, `remote` and `job_type`

**Where:** `scripts/types.ts:39`, `:41` and `:44`. The four adapters build a `Record<string, unknown>` and cast it with `as unknown as NormalizedJob`.

**What breaks:** nothing at runtime. The type lies about the rows, and CI does not catch it, because `tsconfig.json` excludes `scripts/`.

| option | what it means | tradeoffs |
|---|---|---|
| **A. Make the three fields optional** | the type matches what the adapters emit | Smallest change. Every `NormalizedJob` consumer in `scripts/` becomes nullable at those keys, but without a `scripts/` type-check nothing reports where. Pair it with a scoped `tsc --noEmit` over `scripts/` (a CI change, owner-run), or the fix stays unchecked. |
| B. Keep them required, keep the casts | status quo | No work. The type keeps claiming a value the row may lack, and a later reader can trust it. |
| C. A separate `StatedJob` type for honest adapters | keeps `NormalizedJob` for the existing sources | Makes the distinction explicit. But it adds a second job type and a conversion point, and the writer must still accept absence (D1, D3). |

**Unblocks:** removing the `as unknown as NormalizedJob` casts in the four adapters. It also lets a type-check flag a writer that assumes presence. This decision is independent of D1, but cleaner if made with it.

---

## D3. The writer refills defaults at write time

**Where:** `scripts/ingest.ts:808–851`. Each value the writer invents when the source is silent:

| key | writer behavior | kind |
|---|---|---|
| `currency` | `j.currency \|\| 'USD'` (`:824`). The DB column also defaults to `'USD'` (`schema.sql`, migration `20261001_ingestion_pipeline.sql`), and `20261116b` declares `DEFAULT 'INR'` behind `ADD COLUMN IF NOT EXISTS`, so the live default is unverified. | a false claim |
| `category` | `j.category \|\| detectCategory(j.title)` (`:825`) | inference |
| `remote_scope` | `j.remote_scope \|\| (j.remote ? 'remote' : 'onsite')` (`:817`): an unstated remote becomes `'onsite'`. `remote` also has DB default `false`. | a false claim |
| `seniority`, `remote_eligibility` | `\|\| 'unknown'` (`:848–849`) | a sentinel that says "unknown", so not a false claim |
| `description` | `` `${title} at ${company}` `` when absent and there is no `job_descriptions` table (`:834`) | synthesized text |

**Note:** greenhouse already omits `currency` when there is no salary (`greenhouse.ts:170`). The USD default therefore already lands on salary-less greenhouse rows today, not only on the four new vendors.

| option | what it means | tradeoffs |
|---|---|---|
| **A. Per-source honesty** | for recruitee, personio, breezy and teamtailor, the writer sends an explicit `null` for unstated `currency`, `category` and `remote_scope` | Confined to the new vendors, so greenhouse, ashby and lever rows are unchanged. The value must be an explicit `null`: omitting the key lets the DB default `'USD'` fire. It adds a source branch in the writer. |
| B. Global honesty | stop the USD default and the inferred `category`/`remote_scope` for every source | One rule everywhere. But it changes stored values for existing live greenhouse, ashby and lever rows (salary-less rows lose `currency='USD'`). Any UI or filter that reads `currency` or `category` without a salary needs checking first. |
| C. Keep the defaults, add provenance | for example `currency_stated` and `category_inferred` columns | Readers can tell a claim from a default. It needs a schema change and reader updates, and the stored value is still a guess. |
| D. Status quo | the four vendors stay `enabled:false` | No risk today. The adapter honesty from #997 is undone at write time the moment any of them is activated. |

**Sub-decision:** keep `seniority='unknown'` and `remote_eligibility='unknown'` (an honest sentinel), or switch them to NULL. Either is defensible. Switching to NULL is only needed if readers treat `'unknown'` as a value.

**Unblocks:** honest rows reaching the DB unchanged. Together with D1, this is the last code gate before an owner can flip a recruitee or personio entry to `enabled:true`, which the validator's `GATED_ATS` also blocks by design.

---

## Suggested order (for the owner to accept or reject)

1. **D1-A**, after checking the live column.
2. **D3-A**: per-source, with no change to existing rows.
3. **D2-A**, with a scoped `scripts/` type-check.

Other open items that block activation:
- whether Personio's `experienced` stays unmapped;
- Recruitee's `experience_code` value list;
- real redacted samples for Breezy and Teamtailor.
