# Industry on the job axis, not the employer axis (measured, not built)

Status: **measured offline**. Nothing implemented, nothing written, nothing spent. This sits next to the
company-level numbers so the choice is a comparison.

## Why the axis changes the question

Every miss in the company-level audits had one shape: a role, a product line or a client was read as the employer.
That was an error because the question was "what business is this employer in". A reader who ticks Healthcare wants
healthcare jobs, not employers whose only business is healthcare. A Registered Nurse role at a staffing agency is a
healthcare job. "Product Manager (Payments)" at a messaging company is a payments job to the person who ticks
banking-fintech. On the job axis those labels stop being errors and become the answer.

## 1. Coverage of classifying jobs from their own text

Method: the same dictionaries, applied to the job's own title (field weight 2) and description (weight 1), with the
classifier's thresholds unchanged in shape (score >= 4, winning term >= 2, margin >= 2).

- Every active job's title was classified: 173,675 of 694,919 (25.0%) get a sector from the title alone.
- A 24,819-job spread sample with descriptions (76.1% of those jobs have one): title + description gives 41.4%,
  which scales to about **287,987 of 694,881 jobs**.
- Per sector, scaled: healthcare 61,455 · banking-fintech 37,405 · software-saas 21,138 · ai-ml 20,411 ·
  real-estate 17,331 · education 14,587 · retail 13,047 · legal 12,123 · cybersecurity 11,787 · travel 11,619 ·
  logistics 11,031 · automotive 8,875 · hr 8,623 · media 8,231 · energy 6,664 · manufacturing 6,524 ·
  semiconductors 4,732 · food 3,948 · pharma 3,220 · government 2,380 · telecom 1,428 · chemical 924 · it-services 504.

Against the company pass: 114,184 jobs (16.8%). On the whole board the job axis is 2.5x the company axis.

## 2. Precision, checked against the job itself

100 jobs sampled from the classified set, 20 per allowlisted sector, each judged from its own title and description
(not the employer's website). Categories: **role-correct** (the job is that sector), **employer-driven** (the label
is true of the company, not of the job: a DevOps engineer at a health-tech), **wrong**.

| sector | role-correct | employer-driven | wrong | precision (role-correct / all) |
| --- | --- | --- | --- | --- |
| healthcare | 16 | 4 | 0 | 80% |
| software-saas | 19 | 1 | 0 | 95% |
| travel-hospitality | 15 | 2 | 3 | 75% |
| legal-professional | 13 | 6 | 1 | 65% |
| education-edtech | 12 | 6 | 2 | 60% |
| **all five** | **75** | **19** | **6** | **75% (94% counting employer-driven as acceptable)** |

That is a different number from the company axis, and it should be read differently. On the company axis a wrong
label hides a company's jobs from the wrong readers. On the job axis a wrong label shows one job in the wrong
place. The five misses here are a nanny sent to education by "school", a health coach sent to education by
"coaching", a retail merchandising auditor sent to legal by "audits", and two non-travel roles sent to travel by
"airline" and "resort" in a marketing description.

False negatives, from 25 sampled blank jobs: 9 clearly belonged to a sector (a corporate accountant, a "MXDR" sales
role at a security firm, a biologics process scientist, a verification-platform lead at Wise, a locum
cardiographer, an R&D software engineer, an FPGA engineer, a baker, a forward-deployed engineer), 7 were arguable,
9 were correctly blank. So 41.4% coverage understates what a reader would call sector-relevant by roughly a third
of the blank set.

## 3. What a reader sees

| sector | company axis: jobs | job axis: jobs | share of the 679,510-job feed (job axis) |
| --- | --- | --- | --- |
| healthcare | 65,316 | 61,455 | 9.0% |
| software-saas | 6,254 | 21,138 | 3.1% |
| education-edtech | 16,000 | 14,587 | 2.1% |
| legal-professional | 8,773 | 12,123 | 1.8% |
| travel-hospitality | 17,841 | 11,619 | 1.7% |

The honest reading: on the five clean sectors the two axes are a wash in total (114,184 company vs 120,923 job), and
the job axis does not fix the thin-sector problem - software and legal improve, travel and education get thinner,
healthcare barely moves. A hard include over five sectors still hides 82% of the feed under the job axis against
83% under the company axis.
The 41.4% overall figure comes from the nineteen other sectors (banking-fintech 37,405, ai-ml 20,411 and so on),
which is exactly where the company axis was least trustworthy. Allowing all twenty-four sectors would take a hard
include from hiding 83% to hiding 59% of the feed, and would expose banking-fintech at 62-70% precision.

## 4. The write

The jobs table is 4,490 MB: 1,424 MB heap, 2,068 MB of indexes across **44 indexes**, 695k rows (~6.5 KB/row with
its description payload).

- Adding a nullable column with no default is metadata-only and instant.
- Backfilling 695k rows is 695k new row versions. **If the column is indexed first, none of those updates are HOT**,
  and all 44 indexes take a new entry per row: ~30M index writes, plus bloat the table carries until autovacuum
  (tuned at scale factor 0.02 on this table) catches up.
- The cheaper shape is a side table: `job_industry(job_id primary key, industry, source, matched_term, confidence)`.
  It writes ~288k rows into an empty table with one index, never touches the 4.5 GB table or its 44 indexes, and is
  trivially re-runnable and droppable. The feed joins it the way it already joins companies.
- If a column on `jobs` is preferred: add it, backfill in waves of ~50k by id range while it is still unindexed (HOT
  applies, no index churn), then build the partial index afterwards. Waves are ~3-5 seconds of write each, 14 of
  them, and the feed keeps serving throughout - there is no table lock and no long transaction. `CREATE INDEX
  CONCURRENTLY` cannot run in the dashboard's SQL editor (it wraps statements in a transaction), so the index build
  needs psql or a migration.

## 5. What gets worse, not just better

- **Duplication becomes visible.** 17.1% of the healthcare jobs carry a title that appears at three or more
  companies ("medical assistant" at 126, "dental assistant" at 52, "pharmacy technician" at 45). Software is 35.9%
  ("senior software engineer" at 653). Under a job-level filter the reader sees the same handful of roles posted by
  many employers and by agencies, where the company axis showed each employer once.
- **The employer is often unknown.** A healthcare job at a company the reader has never heard of is still a
  healthcare job, but the card's credibility rests on the company name, and the long tail of agencies is exactly
  where trust is thinnest.
- **In exchange**, the reader finds work they would never see under the company axis: a nurse role at a staffing
  agency, a payments role at a messaging company, a software job at an aerospace firm.

My read: for a reader, job-level is better for finding work and worse for browsing employers. It is the right axis
for a search filter and the wrong one for a company directory, and this product is a job feed.

## What would have to be true to ship it

1. Precision at 75% strict is not enough for a hard include on its own; it is enough for ranking. The soft variant
   (`industry-as-ranking-signal.md`) is still the fallback and the two compose: rank by job sector, keep the include
   behind the flag.
2. Before a hard include on the job axis: per-sector precision above 85% (software already; healthcare needs the
   employer-driven rows dropped), and a visible count of what the filter hides.
3. Deduplication by title+company is worth more than more coverage: 17-36% of the visible rows in the two biggest
   sectors are repeats.

## What this does not do

No taxonomy change, no model, no spend, no write. The clean-sector pass, the soft ranking variant and the fix PR
#2325 all stand as they are; the dictionaries and the audits carry over either way.
