# Industry as a ranking signal, not a hard include (proposed, not implemented)

Status: **proposed, and the chosen direction**. Nothing implemented, nothing applied. The sector is computed on the
**job axis** (`industry-on-the-job-axis.md`) and acts on the score; the hard include stays behind its flag
(`CM_INDUSTRY_FILTER_RPC`) and off until the coverage conditions at the end of this file hold.

## Why the job axis, in one paragraph

On the five sectors we trust, the two axes are a wash in total: 114,184 jobs from the company pass against 120,923
from job-level classification. Job-level was chosen because its errors are the kind a reader can live with - a role,
a product line or a client read as the employer stops being an error when the question is "is this a healthcare job"
- and because it goes from 6,254 to 21,138 jobs in software, where the company axis was starving the sector. Its
precision is 75% strict, 94% counting employer-driven rows, against 81.6% for the clean-sector company pass.

## The problem this fixes

The clean-sector company pass labels 114,184 of 679,510 active feed jobs (16.8%); the job axis labels 287,987
(41.4%). Even at 41.4%, a hard include does not filter, it hides: ticking Healthcare would return about 61,455 jobs
and silently drop the rest, and the reader has no way to tell "not relevant" from "never labelled". That is worse
than the dead control we started with: a dead control looks broken, and this one looks like an answer.

## What changes

- The sector stops being a `WHERE` clause and becomes a term in the score. `jobs_matching_industry_filter` and its
  include path are **not used**; no job is excluded for having no sector.
- Ticking a sector lifts the jobs that carry it, in the order. Jobs with no sector are neither lifted nor dropped:
  they keep whatever position their existing score earns.
- The classification comes from `job_industry` (side table, ~288k rows, joined the way companies already joins), on
  the job's own title and description. The five-sector allowlist and the evidence gate are unchanged from
  `industry-backfill-clean-sectors.md`; the classification does not get looser, only its effect changes.
- The boost is a bounded additive term, never a multiplier, and the match breakdown gets an `Industry fit` part
  beside Company type.

## What a reader sees

| sector | job axis: jobs lifted | share of the feed | company axis, for comparison |
| --- | --- | --- | --- |
| healthcare | 61,455 | 9.0% | 65,316 |
| software-saas | 21,138 | 3.1% | 6,254 |
| education-edtech | 14,587 | 2.1% | 16,000 |
| legal-professional | 12,123 | 1.8% | 8,773 |
| travel-hospitality | 11,619 | 1.7% | 17,841 |

Under ranking, every job stays in the feed: the 61,455 healthcare jobs are lifted and the other ~618,000 keep their
place. Nothing is hidden, so the 41.4% coverage costs ranking quality rather than costing the reader their feed.
The known cost is duplication: 35.9% of software jobs and 17.1% of healthcare jobs carry a title posted by three or
more companies, so a lifted sector lifts the same nurse role several times. Collapse is a separate, feed-wide
problem; the ranking owes a page-level cap (at most two rows per normalised title per page) so the boost cannot
fill a page with one title. See `industry-on-the-job-axis.md` section 5.

## Keeping it explainable

Three surfaces, all cheap, and the feature is not shippable without them:

1. **On the card**: a chip reading `Sector: Healthcare · your filter` on jobs that were lifted. A job that carries
   a sector but was not lifted for this filter gets no chip.
2. **In the match breakdown**: `Industry fit` as its own named part beside Role, Location, Level, Job type, Recency
   and Company type, with its own number rather than folded into the total. That is the pattern the codebase
   already uses for Company type, and the reason it uses it applies here: a number under a label that describes
   something else is the failure this codebase keeps producing.
3. **On the filter itself**: the drawer says what the control does, in the reader's words - "Lifts jobs in the
   sectors you pick. Jobs we have not classified stay in your feed." A job with no sector shows `Industry not
   labelled` where the sector would go, so a reader who wonders why a healthcare role sat lower gets an answer
   instead of a mystery.

A sector boost should be a bounded additive term, never a multiplier, so a strong match in another dimension can
still outrank a weak one that happens to carry the sector. Ties keep the existing order.

## What would have to be true before the hard include earns its place

All four, per sector, not in aggregate. Under the job axis the sectors have the job counts in the table above;
what is still unmeasured on this axis is the blank-but-titled proxy, which was computed for the company pass:

1. **Coverage**: at least 50% of the jobs whose own postings name that sector carry a label. On the company axis the
   proxy was healthcare 92%, legal 88%, software 57% (6,254 labelled against 4,711 blank-but-titled). On the job axis
   that proxy has to be recomputed before any sector qualifies.
2. **No silent loss**: the blank-but-titled count for that sector under 10% of its labelled count. Software failed
   this outright on the company axis at 75%.
3. **A visible accounting**: the filter states, in the UI, how many jobs it is hiding because they are unlabelled,
   and offers a one-click way to include them. Without that, "showing 12,123" is indistinguishable from "there are
   12,123 jobs".
4. **Enough behind it**: a sector is only offered as a hard include when it has a body of jobs worth filtering - my
   suggestion is 25,000 active jobs. On the job axis only healthcare (61,455) clears that; software (21,138),
   education (14,587), legal (12,123) and travel (11,619) do not.

Until then the hard include stays off, and the honest answer to "the filter works now" is: the control responds,
the ordering changes, the card says why, and nothing disappears from the feed because we have not labelled it.

## What this does not do

- No change to `jobs_matching_industry_filter`, its flag, or its include path. They stay unused and available.
- No taxonomy change, no new sector, no looser evidence gate.
- No model call. The paid stage (PR #2326) is unapproved and this variant does not need it: ranking tolerates
  incomplete coverage, which is the whole point.
