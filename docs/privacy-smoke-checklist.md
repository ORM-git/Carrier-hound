# Privacy masking: post-deploy smoke checklist (owner-run, read-only)

Use this to check the deployed site against the matrix in `docs/privacy-masking-audit.md`. Every step is a GET and changes nothing. You need `curl` and `jq`, plus two session tokens from your own accounts: one Free and one Pro. To get a token, sign in, open devtools, go to Network, and copy the `Authorization: Bearer …` value from any `/api/jobs/*` request. Put the tokens in shell variables and never paste them anywhere else.

```bash
BASE=https://careermonke.com
FREE="<free token>"; PRO="<pro token>"
J='.jobs[] | {company, companyId, company_id, companyGroupId, salary, applyUrl, logoUrl, companyDomain, description, skills}'
```

| # | Check | Command | Pass when |
|---|-------|---------|-----------|
| 1 | Guest list is masked | `curl -s "$BASE/api/jobs/search?limit=5" \| jq "$J"` | `company` = "Verified Employer"; `companyId`/`company_id`/`logoUrl`/`companyDomain` null or absent; `salary`, `applyUrl`, `description` = ""; `skills` = [] |
| 2 | Guest group id is a pseudonym | same output | `companyGroupId` is 12 lowercase hex characters, and is not a UUID |
| 3 | Guest detail is masked | `curl -s "$BASE/api/jobs/search?id=<a job id from step 1>" \| jq "$J"` | same as step 1 |
| 4 | Guest recommended is masked | `curl -s "$BASE/api/jobs/recommended?pageSize=5" \| jq "$J"` | same as step 1 |
| 5 | Free list: salary policy | `curl -s -H "Authorization: Bearer $FREE" "$BASE/api/jobs/search?limit=20" \| jq '.jobs[] \| {salary, company, applyUrl}'` | jobs with a salary show it; jobs without one show ""; `company` is still "Verified Employer"; `applyUrl` is "" |
| 6 | Free detail and recommended | repeat steps 3 and 4 with `-H "Authorization: Bearer $FREE"` | salary as in step 5, everything else as in step 1 |
| 7 | Free UI | open a job that has no salary while signed in as Free | the salary row reads "Not disclosed" |
| 8 | Pro gates hold | `curl -s -o /dev/null -w "%{http_code}\n" "$BASE/api/jobs/pro?id=<id>"`, then again with `-H "Authorization: Bearer $FREE"` | `401`, then `403` |
| 9 | Pro unlocks (positive control) | `curl -s -H "Authorization: Bearer $PRO" "$BASE/api/jobs/search?limit=5" \| jq "$J"` | real `company` and `companyId`; `companyGroupId` absent |
| 10 | Radar shows no real employers | `curl -s "$BASE/api/radar" \| jq '[.cities[].topCompanies[], .worldwideRemote.topCompanies[]] \| unique'` | `[]` (the masked view has no real names) |
| 11 | Stats are public-safe | `curl -s "$BASE/api/stats" \| jq 'keys'` | exactly `["jobsToday","updatedAt"]` |

**Known findings (expected to "fail" until fixed).** Record what you see; do not file these as regressions:

- **F1**: `curl -s "$BASE/api/jobs/search?limit=50&company=<a real employer>" \| jq '.jobs \| length'` returns a narrowed count for a guest.
- **F2**: same with `&q=<a real employer>`.
- **F3**: same with `&salaryMin=200000`.
- **F5**: `curl -s "$BASE/api/ticker" \| jq '.[0]'` shows a real company, title and posted_at. Its title and posted_at can be found in the guest feed. Owner decision pending.

Record for each run: date, deploy SHA, and pass or fail per row number. A fail on rows 1-11 blocks sign-off for rows 47 and 11.
