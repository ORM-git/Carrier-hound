# Industry backfill, clean-sectors pass (proposed, not applied)

Status: **proposed**. Nothing here has been written to production. This is the pass that would ship if the rules
classifier ships at all: it writes only where the audit found the evidence trustworthy, and leaves everything else
blank on purpose.

## Why per sector and not global

Measured on 2026-12-14, the failures in the rules classifier were not random. Every miss in the three audits had
one shape: **a role, a product line or a client was read as the employer.** Viber (a messaging app) became
banking-fintech because a title said "Product Manager, Fintech - Viber Pay". The Quality Group (sports nutrition)
became banking-fintech on "SAP FI/CO & Finance" analyst titles. Cardata (mileage-reimbursement software) became
banking-fintech on "Product Manager (Payments)". Orbem (AI MRI for eggs and fruit) became healthcare on
"Occupational Health & Safety Expert". Beacon Holdings, a holding company that owns 45 software businesses, became
cybersecurity because two of its three titles were security engineers. No threshold, weight or agreement rule
separates those from a real match, because the words are real; they are just about the wrong noun.

So the pass stops trying to be universal. It writes five sectors, on evidence the audit actually tested, and
returns nothing anywhere else.

## The predicate

A company is written only if every one of these holds:

1. **Sector allowlist**: the classifier's sector is one of `healthcare`, `travel-hospitality`, `education-edtech`,
   `legal-professional`, `software-saas`. Those are the five the audits found clean; `banking-fintech` is excluded
   outright at 62-70% precision.
2. **Evidence allowlist**: the deciding evidence is the company name, its domain, or a curated override. A
   description may decide only when the term that won is a weight-3 term in that sector's dictionary (`pharma`,
   `hospital`, `cyber`, `semiconductor`, `thesis`-grade words), never a weight-1 or weight-2 word.
3. **Not agency, holding or multi-brand shaped**: the name does not match
   `staffing|recruit|talent|agency|outsourc|manpower|workforce|placement|holding|holdings|multi-brand|brands|search group|executive search`.
4. Nothing is ever written over an existing non-null `industry`.

Everything else stays `NULL`. A blank company simply does not match an include filter, which is honest. A company
labelled cybersecurity because two engineers worked there is a lie the reader cannot see.

## Projected coverage, measured over all 21,654 companies that carry active jobs

Two variants, because the description rule is the only judgement call in the predicate:

| pass | companies written | feed jobs | audited precision |
| --- | --- | --- | --- |
| A: name/domain/override only | 1,767 (8.2%) | 70,763 (10.4% of 679,510) | 94.2% (n=52 audited rows the pass writes) |
| B: A + description with a weight-3 term | 2,984 (13.8%) | 114,184 (16.8%) | 81.6% (n=80) |

B is the version I would ship: it adds 43,421 jobs for 11 points of precision, and every added row is a description
answer on a sector-specific word, which is the case the audits did not find wrong. A is the floor if he wants the
number above 90%.

Blank under B: **18,670 companies (86.2%)**. Under A: 19,887 (91.8%).

## What a reader sees when they tick a sector

This is the part that decides whether the filter looks broken. Job counts are active feed jobs whose company
carries that sector after the pass (variant B):

| sector | companies | jobs a reader sees | share of the 679,510-job feed |
| --- | --- | --- | --- |
| healthcare | 1,559 | 65,316 | 9.6% |
| travel-hospitality | 282 | 17,841 | 2.6% |
| education-edtech | 596 | 16,000 | 2.4% |
| legal-professional | 363 | 8,773 | 1.3% |
| software-saas | 184 | 6,254 | 0.9% |

Variant A, for comparison: healthcare 40,339 · travel 13,106 · education 10,670 · software 4,335 · legal 2,313.

Two consequences the product owner has to decide, not me:

- **The other nineteen sectors return zero jobs.** Every id outside the allowlist has no company behind it, so
  ticking it empties the feed. Either the picker offers only these five, or the other nineteen are visibly
  unavailable, or the filter stays off. Leaving nineteen options that return nothing is the same failure as today's
  dead filter, just with a different cause.
- **Software & SaaS is thin.** 6,254 jobs is 0.9% of the feed. A reader who ticks it and sees 6k against 680k will
  read it as broken even though it is correct. Healthcare is the only sector with a substantial body of jobs behind
  it; travel and education are usable; legal and software are not, on these numbers.
- Ticking any sector hides 83-99% of the feed by construction, because 86% of companies are blank and an include
  filter matches only what is labelled.

## How it would be applied

The gate is ~30 lines on top of the fixed backfill (`scripts/backfill-company-industry.ts`, PR #2325), applied
before the write:

```ts
const ALLOW = new Set(["healthcare", "travel-hospitality", "education-edtech", "legal-professional", "software-saas"]);
const AGENCY = /(staffing|recruit|talent|agency|outsourc|manpower|workforce|placement|holding|holdings|multi[- ]brand|brands\b|search group|executive search)/i;

function writable(row, result) {
  if (!result.industry || !ALLOW.has(result.industry)) return false;
  if (AGENCY.test(row.name ?? "")) return false;
  if (result.matchedField === "name" || result.matchedField === "domain") return true;
  if (result.matchedField === "description") {
    return (INDUSTRY_TERMS[result.industry] ?? []).some((t) => t.term === result.matchedTerm && t.weight >= 3);
  }
  return false;
}
```

Run order: dry run with a CSV, read the per-sector table back, then `--apply` in one wave. The CSV already records
`matched_term`, `matched_field`, confidence and the active-job count, so the pass can be audited against the numbers
above before and after.

## What this pass does not do

- No taxonomy change. Aerospace/defence, fitness and staffing stay blank; a 25th sector is a product decision.
- No change to `jobs_matching_industry_filter`, its flag, or the UI.
- No `banking-fintech`, ever, under this pass: 62% precision on the sector a reader is most likely to tick is worse
  than no label.
- No model. The paid stage is separate (PR #2326) and unapproved.
