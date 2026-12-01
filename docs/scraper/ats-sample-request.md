# Sample request: Breezy and Teamtailor

**What it unblocks:** Breezy and Teamtailor are `sample_blocked`. #997 keeps both in `PENDING_ATS` until there is one real, redacted feed sample per vendor. Each sample is about a 5-minute browser task for the owner.

**What to capture:** the exact feed URL each adapter reads (from `scripts/adapters/breezy.ts` and `teamtailor.ts`):

| vendor | adapter reads | save as |
|---|---|---|
| Breezy | `https://<slug>.breezy.hr/json` (a JSON array of jobs) | the raw response body, unedited except for redaction |
| Teamtailor | `https://<slug>.teamtailor.com/jobs.rss` (RSS XML) | the raw response body, unedited except for redaction |

For each sample, also record:
1. the company's careers URL you started from;
2. the link that revealed `<slug>` (for example the job board link on that page);
3. the date captured.

**Redaction:** replace any personal name, email or phone in the body with `REDACTED`. Change nothing else: no reformatting, and no added or removed fields. The adapters' honesty tests compare stated fields to the raw body.

**Ideal sample:** at least one job that states a location, an employment type and a remote flag. One job that leaves them out is also useful.

## Companies to start from

These are export rows the earlier crawl tagged with these vendors. Only the company's own URL is stated, and **the slug is not known**: find it from the page's jobs link. Pick one per vendor, and fall back down the list if a page no longer links the vendor.

**Breezy** (11 rows):
1. Arpio: https://arpio.io/careers (row 1144)
2. Zendar: https://zendar.ai/careers (row 16151)
3. Driver: https://driver.ai/careers (row 4223)
4. Others: Amity, Aviron Interactive, BizScout, Destro AI, Engage Squared, ISHIR, Netrix, Vagaro Inc

**Teamtailor** (8 rows):
1. GetAccept: https://jobs.getaccept.com (row 5756)
2. haddock: https://jobs.haddock.app (row 6156)
3. Vincit: https://vincit.com/careers (row 15389)
4. Others: Bamboo, DcubeD, Encuadrado, SignEasy, TripStack

If the jobs link is on a custom domain rather than `*.teamtailor.com`, note that. The adapter only builds `<slug>.teamtailor.com`, so it changes what the sample proves.

**Drop the files** (when the owner chooses) as `breezy_real.json` and `teamtailor_real.rss`, with the three notes above, in the adapter fixture area #997 uses. This doc fetches nothing itself.
