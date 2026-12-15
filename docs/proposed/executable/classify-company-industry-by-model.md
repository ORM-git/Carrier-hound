# Model stage for the company-industry backfill (proposed, not run)

Status: **proposed**. Nothing here has been called against a paid API and nothing has been written to production.
The script next to this file is ready to run; the cost ceiling is a flag it will not run without.

## What it is for

The free rules classifier (`src/lib/companies/industryClassifier.ts`) answers a company from its name, domain,
titles and one job description. Measured against production on 2026-12-14, over the 21,654 companies that carry
active jobs:

| pass | companies | feed jobs |
| --- | --- | --- |
| rules, name + domain + description (as shipped) | 8,145 (37.6%) | 297,411 (43.8%) |
| rules, name + domain only | 3,678 (17.0%) | 135,267 (19.9%) |
| rules, with job titles as a field | 9,852 (45.5%) | 363,833 (53.5%) |

Audited precision (four samples; verdicts in the audit CSVs). The only comparison between passes that means
anything is the like-for-like one, on the same uniform + job-weighted shape: 65.8% for the shipped pass, 74.6% for
the title pass.

| evidence that decided the row | precision |
| --- | --- |
| name / domain / curated override | 92-95% |
| job description | 42% (n=42, uniform + job-weighted sample) |
| job title | 69% strict, 87% counting partial hits (n=40, targeted at the sectors most likely to be ticked) |
| job title, gated on the company's own titles agreeing (2 of 3) | 69% strict, 87% with partials; banking-fintech 62% (n=14) |

The gate does not fix the sectors that matter. On 40 targeted rows it leaves banking-fintech at 62%, and two of
the 40 are companies whose postings genuinely span sectors - a holding company that owns 45 software businesses
and a school-superintendent search firm - where the agreeing titles agree on the client or the internal function
rather than on the employer. The gate has no way to notice that agreement is about the wrong thing.

**The failures are not random, and this is the finding to carry forward.** In all three audits every miss had one
shape: a role, a product line or a client was read as the employer. Viber (a messaging app) became banking-fintech
on a title that said "Product Manager, Fintech - Viber Pay"; The Quality Group (sports nutrition) on "SAP FI/CO &
Finance" analyst titles; Cardata (mileage-reimbursement software) on "Product Manager (Payments)"; Orbem (AI MRI
for eggs and fruit) became healthcare on "Occupational Health & Safety Expert"; Beacon Holdings (a holding company
owns 45 software businesses) became cybersecurity on two security-engineer titles. The words are real in every
case; they are simply about the wrong noun. No threshold, weight or agreement rule separates those from a true
match, which is why the plan moved to a per-sector pass (see `industry-backfill-clean-sectors.md`).

The residual after the title pass is 11,802 companies holding 315,677 feed jobs: staffing agencies, obscure brand
names, and companies in sectors the taxonomy has no id for. Term tuning does not reach them. That is what this
stage is for, and it is the only part that costs money.

## The agreement gate

Two passes per company, same model (`openai/gpt-oss-20b`), `temperature: 0`, different framing and evidence order:

- **Pass A** lists the sectors in taxonomy order and reads name -> domain -> titles -> description.
- **Pass B** lists the sectors reversed and reads description -> titles -> domain -> name.

Two identical prompts at temperature 0 would agree by construction and prove nothing, so the second pass sees the
same facts in a different order. That is what makes agreement mean something.

- **Agree** = both passes return the same taxonomy id and neither abstains. Then the row is written with
  `industry_source = 'model'`, `industry_confidence = 'high'` when both passes name the same supporting word and
  `'medium'` when they agree on the id but not the word, and `industry_matched_term` = the first pass's word.
- **Disagree, or either pass abstains** = the row is left **blank**. The script never picks a winner, never falls
  back to the rules answer, never retries with a bigger model. Blank is a real outcome: `NULL` is what the include
  filter already treats as "cannot judge", and a wrong sector is worse than no sector because a reader cannot tell
  why their feed emptied.

## Exact payload

System message, identical in both passes:

```
You assign one industry sector to an EMPLOYER on a job board.

Rules:
- The sector is the employer's OWN business, not its customers', and not the industry the role serves.
  "We help hospitals move faster" is not healthcare. "Accountant at a bank" is banking, not accounting.
- Choose one id from the list. If the evidence does not name the employer's own sector, answer null. A wrong
  sector hides jobs from a reader who filtered for it; a null hides nothing. Prefer null when unsure.
- Reply with JSON only: {"industry": "<id>" | null, "evidence": "<the word or phrase that decided it, or null>"}
```

User message, pass A (pass B is the same facts in reverse order, with the sector list reversed):

```
SECTORS:
cybersecurity = Cyber Security
ai-ml = Artificial Intelligence (AI)
... (all 24, from src/lib/companies/industryTaxonomy.ts)

EVIDENCE (in this order):
Company name: <companies.name>
Domain: <canonical_domain | domain, or (none)>
Recent job titles: <up to 3 newest active job titles, " | " separated, or (none)>
Job description excerpt: <newest active job description, first 1200 characters, or (none)>
```

Request: `max_tokens: 200`, `response_format: json_object`. An id outside the taxonomy is treated as an abstention.

## Cost

Prices read from Groq's own model page on 2026-12-14: `openai/gpt-oss-20b` **$0.17 / 1M input**, **$0.36 / 1M
output**. USD/INR 92.2 (14 Dec close). Evidence averages 690 characters (~175 tokens) per company; with the
instruction that is ~325 input tokens per call, and 40-250 output tokens depending on how much reasoning the model
spends.

| what runs | calls | input | output | cost |
| --- | --- | --- | --- | --- |
| after the name/domain pass only (17,976 companies) | 35,952 | 11.7M | 1.4M-9.0M | **INR 230-480** |
| after the title pass (11,802 companies) | 23,604 | 7.7M | 0.9M-5.9M | **INR 150-320** |

The script measures real `usage` tokens and stops at `--max-spend-inr`, so the ceiling is enforced rather than
estimated. Rate limits on the developer plan (250K TPM, 1K RPM) put the wall clock at roughly 12-25 minutes at
4-way concurrency.

## Runbook

1. Get the spend ceiling agreed. This stage does not run on a guess.
2. Dry run on a slice first, with a CSV, so the agreement rate is visible before any write:
   `npx tsx docs/proposed/executable/classify-company-industry-by-model.ts --limit 200 --csv /tmp/model-dry.csv`
3. Audit ~50 of those agreed rows the way the rules audits were done. If agreement and precision do not both hold,
   the gate is not doing its job and the stage stops here.
4. Apply in waves with a ceiling each time:
   `... --apply --csv /tmp/model-wave1.csv --max-spend-inr 150 --limit 5000`
5. The CSV is appended before each row is written, so a crash leaves the record of what was written.

## What this stage does not do

- No taxonomy change. Aerospace/defence, fitness and staffing stay blank; a 25th sector is a product decision.
- No change to `jobs_matching_industry_filter`, its flag, or the UI.
- No write over an existing non-null `industry`; it selects `industry IS NULL` only.
- No third opinion on a disagreement.
