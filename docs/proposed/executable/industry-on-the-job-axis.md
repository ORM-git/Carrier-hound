# Industry on the job axis, not the employer axis (measured, and the chosen direction)

Status: **measured offline; this is the chosen axis**. Nothing implemented, nothing written, nothing spent. The hard
include stays behind its flag and off; the sector becomes a ranking signal (`industry-as-ranking-signal.md`).

## The decision, in three numbers

Job-level was chosen because its errors are the kind a reader can live with, **not** because it covered more. These
three numbers belong side by side, because someone will otherwise assume the axis with the bigger coverage won:

| | company axis | job axis |
| --- | --- | --- |
| jobs with a sector | 114,184 (16.8%) | 287,987 (41.4%) |
| the five trusted sectors only | 114,184 | 120,923 |
| precision | 81.6% (clean-sector pass, n=80) | 75% strict / 94% counting employer-driven rows (n=100) |
| software-saas | 6,254 jobs | 21,138 jobs |
| healthcare | 65,316 jobs | 61,455 jobs |

On the five trusted sectors the two axes are a wash: 114,184 against 120,923. The 41.4% headline is bought entirely
by the nineteen sectors the company axis could not be trusted on. What the job axis actually buys is the shape of
its errors - a role, a product line or a client read as the employer stops being an error when the question is "is
this a healthcare job" - and software going from 6,254 to 21,138, where the company axis was starving it.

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

What that means for the ranking, precisely: the signal is missing on about a third of the jobs that would benefit
from it. Those jobs are neither hidden nor lifted, so they keep whatever position their existing score earns - the
cost is ranking quality, not lost results. It is an argument for improving the classifier later (more terms, better
negative rules for role-vs-employer, or the paid stage if it is ever approved), and it is **not** an argument for
widening the allowlist now: the sectors outside the five are the ones whose precision was measured worst, so
admitting them would add signal that is wrong more often than the signal we are missing.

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

## 4. The write: a side table, not a column

The jobs table is 4,490 MB: 1,424 MB heap, 2,068 MB of indexes across **44 indexes**, 695k rows (~6.5 KB/row with
its description payload).

**Decision: a side table, `job_industry(job_id primary key, industry, source, matched_term, confidence)`.** About
288k rows into an empty table with one index. It never touches the 4.5 GB table or its 44 indexes, the feed joins it
the way it already joins companies, and it is re-runnable and droppable without a schema change to the busiest table
in the database.

Why not a column, for the record: adding a nullable column with no default is metadata-only and instant, but
backfilling 695k rows is 695k new row versions, and if the column is indexed first none of those updates are HOT,
so all 44 indexes take a new entry per row - about 30M index writes, plus bloat until autovacuum (tuned at 0.02 on
this table) catches up. The wave-and-index-later route works (add, backfill in ~50k waves while unindexed so HOT
applies, then build the partial index; ~3-5 seconds per wave, 14 waves, no table lock, feed keeps serving, and
`CREATE INDEX CONCURRENTLY` needs psql because the dashboard editor wraps statements in a transaction) - but it is
strictly more risk than a side table for the same result.

## 5. What gets worse, not just better

- **Duplication becomes visible, and it is a known cost of this choice.** 17.1% of the healthcare jobs carry a
  title that appears at three or more companies ("medical assistant" at 126, "dental assistant" at 52, "pharmacy
  technician" at 45). Software is 35.9% ("senior software engineer" at 653), legal 21.5%, travel 11.6%. A ranking
  signal that lifts a sector will lift the same nurse role four times, once per agency.

  **My call: collapse is a separate problem, but the boost must not amplify it.** Deduplication is a feed-wide
  issue that exists today without any filter - the unfiltered feed already shows the same title from several
  agencies - so fixing it inside the industry ranking would change results for every reader for a reason unrelated
  to industry, and it would be invisible in the industry work's own numbers. Keep it separate and measurable on its
  own. What the industry ranking does owe is a limit so the boost cannot fill a page with one title: at most two
  rows per normalised title per page of twenty-five, which is a page-level diversity rule rather than a feed-level
  collapse. If the complaint still lands after that, dedup becomes its own item with its own before-and-after count.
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
