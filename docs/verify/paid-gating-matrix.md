# Paid gating matrix: score, keywords, salary/location (5 Dec 2026)

Evidence: `src/lib/__tests__/gatingEvidence/paidGatingEvidence.test.ts`. Each test runs the real handler or service and the real entitlement against an in-memory Supabase fake with synthetic rows.

## Rules (owner, settled)

- **R1:** Guests and non-Pro never get a numeric match score. A score that is present but null passes, and so does an absent one. Any number under a score-like key at any depth fails.
- **R2:** Non-Pro keywords are title-only. The test plants a sentinel keyword only in the description, the stored `top_keywords`, and the look-alike fields `keywords` and `tags`. The response body must not contain it under any field name, and every keyword list must be a subset of `extractTopKeywords(title, null, null, 8)`.
- **R3:** Guests get no salary. Signed-in Free and Pro get the salary when one exists and `""` when it doesn't (the UI shows "Not disclosed"). Location: every API path serves it to every audience. The guest location lock is UI-only, in `src/components/jobs/*` (owned by #1186), which is how it already worked.

## Paths

- **P1:** `src/app/api/jobs/search/route.ts`, list and `?id=` detail
- **P2:** `src/app/api/jobs/recommended/route.ts`
- **P3:** `netlify/functions/jobs-search.ts`, list and `?id=` detail
- **P4:** `src/lib/jobs/service.ts`, in three variants:
  - **via server:** `getLiveJobs` calling the real search and recommended routes, which is the browser's normal path.
  - **direct:** the `jobs_public` fallback used when the server can't be reached.
  - **detail:** the `getLiveJobById` fallback.

## Matrix

Statuses:
- **PASS:** a test proves the rule on main.
- **FIXED:** the test failed on main and passes after the fix in this PR.
- **KNOWN LEAK:** the leaking behaviour is pinned in a test; the fix needs a file owned by #1186.
- **KNOWN GAP:** a rule is unmet but nothing leaks; it is pinned the same way.

Pro cells are positive controls: they prove the detectors fire.

| Rule | Path | Guest | Free | Pro (control) |
|---|---|---|---|---|
| R1 score | P1 search list + detail | PASS | **FIXED** (search route: `matchScore: isPro ? … : null`, list and detail) | PASS (number) |
| R1 score | P2 recommended | PASS | **FIXED** (recommended route, non-Pro branch: `matchScore: isPro ? … : null`) | PASS (number) |
| R1 score | P3 netlify | PASS | PASS (path has no score code) | PASS for R1. Netlify emits no score even for Pro: Pro gets less there, but nothing leaks |
| R1 score | P4 via server | PASS | **FIXED** (inherits the P1/P2 fix) | PASS (number) |
| R1 score | P4 direct | PASS | **KNOWN LEAK** (see L1) | PASS (number, from the server unlock) |
| R1 score | P4 detail | PASS | PASS | not tested (the Pro detail unlock is covered by `paidGatingMatrix` S12) |
| R2 keywords | P1 search list + detail | PASS | PASS | PASS (stored keywords) |
| R2 keywords | P2 recommended | PASS | PASS (non-Pro rows carry no keywords) | PASS |
| R2 keywords | P3 netlify | PASS | PASS | PASS |
| R2 keywords | P4 via server | PASS | PASS | PASS |
| R2 keywords | P4 direct | PASS | PASS | PASS (server unlock) |
| R2 keywords | P4 detail | PASS | PASS | not tested |
| R3 salary/location | P1 search list + detail | PASS | PASS (salary shown when present, `""` when absent) | PASS |
| R3 salary/location | P2 recommended | PASS | PASS | PASS |
| R3 salary/location | P3 netlify | PASS | PASS | PASS |
| R3 salary/location | P4 via server | PASS | PASS | PASS |
| R3 salary/location | P4 direct | PASS | **KNOWN GAP** (see G1) | PASS (server unlock) |
| R3 salary/location | P4 detail | PASS | **KNOWN GAP** (see G1) | not tested |

Cross-path agreement: for guest, Free and Pro alike, every P1-P4 (via server) path returns the same verdict on numeric score, description keyword, salary shown and location. The one exception is the Pro score on P3. Netlify and the client therefore agree with the Next paths.

## For the owner: open items that need a file owned by #1186

- **L1 (R1, Free, P4 direct fallback).** `getLiveJobs` in `src/lib/jobs/service.ts` (`freeCardScore`, the masked-row `matchScore: isPro ? null : freeCardScore(row)`) still computes a numeric Free score with an `.f.` revision when the server can't be reached. `src/app/jobs/page.tsx` `getJobMatchScore` (with `detailJobForEntitlement` in `src/lib/matcher/scoreCache.ts`) still renders any `.f.` score for Free. Both encode the 28 Nov "Free gets a non-paid-input score" policy, which R1 supersedes. Smallest fix after #1186: in service.ts set `matchScore: null` for non-Pro, and in page.tsx make `getJobMatchScore` return `null` when `!isPro`. The pinned test `KNOWN LEAK R1 free` goes red at that point; replace it with `expectNoScore`.
- **G1 (R3, Free, P4 direct and detail fallbacks).** service.ts hard-codes `salary: ""` on the `jobs_public` paths, and the view has no salary columns, so Free sees "Not disclosed" even when a salary exists. Nothing leaks. The fix needs service.ts plus the view change from row 9 F4 (owner SQL). The test is pinned as `KNOWN GAP R3 free`.

- **Q1 (R3, owner question).** #1187 added `LOCK_LOCATION_SALARY` (default OFF), described as "location and salary withheld from guests and Free". This matrix proves R3 with the flag OFF, where Free still sees salary. Turning the flag ON contradicts R3 as written in this task ("signed-in Free ... see salary when present"). Please confirm which of the two decisions stands. R1 and R2 do not depend on that flag.

## Also changed: old tests that asserted the 28 Nov Free score

`src/app/api/jobs/recommended/__tests__/route.test.ts` asserted that signed-in Free gets a number on recommended, search list and search detail. Those assertions now expect `null` for Free. The `.f.` revision string is unchanged (it is not a number and it still keys caches).

## Mutation check

1. Before the fix, the new suite failed exactly at R1 Free on P1 list, P1 detail, P2, both P4 via-server variants, and the Free cross-path agreement: 6 failed, 68 passed.
2. Removing the `isPro && hasServiceKey` guard from the Netlify list keywords failed R2 guest, R2 Free and the guest and Free cross-path agreement: 4 failed. I then reverted it (`git checkout`).

## Verification status

| Claim | Status |
|---|---|
| R1-R3 hold on P1, P2, P3 and P4 via server for every audience | VERIFIED IN CI (once the PR's CI is green; verified locally on the commit) |
| L1 / G1 pinned | VERIFIED IN CI (same) |
| Live guest spot-check on https://careermonke.com showing no numeric score | NEEDS DEPLOY (owner deploys, then a screenshot) |
| Netlify function in production | NOT VERIFIED: production runs on Cloudflare and `/.netlify/functions/*` returned 404 on 4 Dec, so P3 is proven in tests only |
