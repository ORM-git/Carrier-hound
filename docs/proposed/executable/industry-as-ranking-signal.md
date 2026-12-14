# Industry as a ranking signal, not a hard include (proposed, not implemented)

Status: **proposed**. Nothing implemented, nothing applied. This is the variant to ship unless the owner says
otherwise; the hard include stays behind its flag (`CM_INDUSTRY_FILTER_RPC`) until the coverage below is real.

## The problem this fixes

The clean-sectors pass labels 2,984 companies carrying 114,184 of 679,510 active feed jobs (16.8%). The other
565,326 jobs (83.2%) sit on 18,670 companies that stay blank on purpose.

A hard include filter over that data does not filter, it hides. Ticking Healthcare returns 65,316 jobs and silently
drops 614,194, and the reader has no way to tell "not relevant" from "never labelled". Nineteen of the twenty-four
sectors return zero. That is worse than the dead control we started with: a dead control looks broken, and this one
looks like an answer.

## What changes

- The sector stops being a `WHERE` clause and becomes a term in the score. `jobs_matching_industry_filter` and its
  include path are **not used**; no job is excluded for having no industry.
- Ticking a sector lifts jobs whose company carries that sector, in the order. Jobs whose company is blank are
  neither lifted nor dropped: they keep whatever position their existing score earns.
- The five-sector allowlist and the evidence gate from `industry-backfill-clean-sectors.md` are unchanged. The
  classification does not get looser; only its effect changes from exclusion to ordering.

## What a reader sees

| sector | hard include: jobs shown | hard include: jobs hidden that their own titles say are that sector | ranking: jobs still in the feed | ranking: jobs lifted |
| --- | --- | --- | --- | --- |
| healthcare | 65,316 | 5,912 (155 companies) | 679,510 | 65,316 |
| travel-hospitality | 17,841 | 765 (24) | 679,510 | 17,841 |
| education-edtech | 16,000 | 791 (48) | 679,510 | 16,000 |
| legal-professional | 8,773 | 1,225 (82) | 679,510 | 8,773 |
| software-saas | 6,254 | 4,711 (222) | 679,510 | 6,254 |

The hidden column is the honest measure of what the hard filter costs: jobs whose company stayed blank but whose
own postings name the sector. Software & SaaS is the worst case, where the hard filter would hide 4,711 software
jobs to show 6,254, so a reader ticking it loses nearly half the sector and is told nothing. Across all five sectors
531 companies and 13,404 jobs (2.0% of the feed) are in that position.

Under ranking, all of them stay findable. They are not lifted, so they sit lower than labelled matches, and the
reader can still reach them by paging, searching or opening the company.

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

All four, per sector, not in aggregate:

1. **Coverage**: at least 50% of the jobs whose own postings name that sector carry a label. The proxy is
   measurable today: labelled jobs against blank-but-titled jobs in the same sector. Healthcare is at 92%
   (65,316 labelled against 5,912 blank-titled) and would pass. Software is at 57% (6,254 against 4,711) and is
   borderline. Legal is at 88% on this proxy but has only 8,773 jobs, which fails point 4.
2. **No silent loss**: the blank-but-titled count for that sector is under 10% of its labelled count. Software
   fails outright at 75%.
3. **A visible accounting**: the filter states, in the UI, how many jobs it is hiding because they are unlabelled,
   and offers a one-click way to include them. Without that, "showing 8,773" is indistinguishable from "there are
   8,773 jobs".
4. **Enough behind it**: a sector is only offered as a hard include when it has a body of jobs worth filtering -
   my suggestion is 25,000 active jobs. Today only healthcare (65,316) clears that; travel (17,841), education
   (16,000), legal (8,773) and software (6,254) do not.

Until then the hard include stays off, and the honest answer to "the filter works now" is: the control responds,
the ordering changes, the card says why, and nothing disappears from the feed because we have not labelled it.

## What this does not do

- No change to `jobs_matching_industry_filter`, its flag, or its include path. They stay unused and available.
- No taxonomy change, no new sector, no looser evidence gate.
- No model call. The paid stage (PR #2326) is unapproved and this variant does not need it: ranking tolerates
  incomplete coverage, which is the whole point.
