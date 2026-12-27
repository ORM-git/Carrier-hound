# The script suites nothing runs

26 Dec 2026. `scripts/suite-runner.ts` lists its suites explicitly - there is no glob - so a suite file that is not in
that list, and is not named by a workflow step or an npm script, runs nowhere. It is a test that cannot fail, and a
guard that cannot fire.

This file exists because of how patch A landed. The verdict guard shipped with `scripts/test-ingest-verdict-guard.ts`,
and that suite was not registered, so the one test that pins "a board read closes stored jobs only when its own
completeness verdict is complete" was not a CI gate at all. It was registered on 26 Dec 2026. The rest of the list is
here so the next hole is visible before it costs something.

## How this list is computed

Every `scripts/**/*.test.ts` and `scripts/test-*.ts`, minus every path in `suite-runner.ts`, minus every file named in
`.github/workflows/*.yml` or `package.json`. Recompute it with the same three sets rather than trusting this table:

```bash
npx tsx -e '
const fs=require("fs"),glob=require("glob");
const reg=new Set((fs.readFileSync("scripts/suite-runner.ts","utf8").match(/scripts\/[^"\x27]+\.ts/g)||[]));
const cand=new Set([...glob.sync("scripts/**/*.test.ts"),...glob.sync("scripts/test-*.ts")]);
const wf=glob.sync(".github/workflows/*.yml").map(f=>fs.readFileSync(f,"utf8")).join("")+fs.readFileSync("package.json","utf8");
console.log([...cand].filter(p=>!reg.has(p)&&!wf.includes(p.split("/").pop())).sort().join("\n"));'
```

## The three that are red on main today

Each of these fails on a clean checkout of `40acf6f8`. Nothing reports it, because nothing runs them.

| suite | what fails |
| --- | --- |
| `scripts/test-ingest-fetch-instant-guard.ts` | `FAIL the update call passes the fetch instant` - 15 passed, 1 failed. The row-46 guard the file exists to prove is not proven. |
| `scripts/test-data-correctness-prod.ts` | `ASSERTION FAILED: 'Technical Program Manager (TPM)' correctly maps to 'product'` - the title-to-category mapping disagrees with the fixture. |
| `scripts/test-landing-feature-cta.ts` | `AssertionError: exactly 2 demo CTAs (city-map demo removed by owner...)` - the landing page carries a CTA count the test does not expect. |

They are not registered here because registering a red suite reds CI on the same commit that registers it. Each needs
its own decision: fix the assertion, or fix the code it disagrees with, or delete the suite with a note saying why.

## Offline, passing, and unregistered

These run on a clean checkout with no credentials and no network, and they pass. They are the cheap wins: registering
one is a one-line change in `suite-runner.ts`, and `scripts/test-suite-shards.ts` re-proves the shard split.

| suite | proves |
| --- | --- |
| `scripts/test-a11y-fixes.ts` | the accessibility fixes it was written for |
| `scripts/test-account-delete.ts` | account deletion anonymisation |
| `scripts/test-ai-provider-failure.ts` | the AI provider failure path |
| `scripts/test-board-seen-all-tiers.ts` | the shield row for every board type (25 Dec) |
| `scripts/test-ingest-fire-guard.ts` | the fire guard misses neither a working run nor a stuck one (row 47) |
| `scripts/test-ingest-source-claims.ts` | source claim accounting |
| `scripts/test-job-pool-projection-covers-trigger.ts` | the drift guard for `public.job_pool` |
| `scripts/test-landing-testimonials-flow.ts` | the testimonials flow |
| `scripts/test-landing-testimonials-runner.ts` | the testimonials runner |
| `scripts/test-named-zone-dates.ts` | a date carrying a named zone normalises to the right instant (row 168) |
| `scripts/test-python-greenhouse-transition.ts` | the Python scraper's Greenhouse transition |
| `scripts/test-radar-gc-math.ts` | the radar GC arithmetic |
| `scripts/test-shard-carry.ts` | which shard a fire covers, chosen from what ran (25 Dec) |
| `scripts/test-weak-checks.ts` | the weak-check policy |
| `scripts/test-xss-sqli-uploads.ts` | the XSS, SQL/PostgREST injection and upload validators |

## Not registrable as they stand

These need something a CI runner does not have by default. Registering one means giving it that thing or a skip guard
that says so out loud, never a silent pass.

| suite | what it needs |
| --- | --- |
| `scripts/test-ashby-desc.ts` | live Ashby boards (network) |
| `scripts/test-greenhouse-desc.ts` | live Greenhouse boards (network) |
| `scripts/test-lever-desc.ts` | live Lever boards (network) |
| `scripts/test-reverify-candidates.ts` | network; the suite for `scripts/reverify-ats-candidates.ts` |
| `scripts/test-search-ratelimit.ts` | a running Search API (network) |
| `scripts/test-ai-resume-tailor.ts` | `GROQ_API_KEY`, `NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` |
| `scripts/test-ai-security.ts` | `GROQ_API_KEY` and Supabase credentials; refuses without them |
| `scripts/test-16a-rollback-concurrency.ts` | a local Postgres via `pg` (`PG_BIN`), which is not a dependency |
| `scripts/test-autorenew-plans-postgres.ts` | the same local Postgres via `pg` |

## What keeps this honest

- A suite that is registered but whose file was deleted is caught by `scripts/suite-runner.ts` at import time; a suite
  whose file exists and is registered nowhere is caught by nothing. That is the asymmetry this file covers.
- `scripts/test-suite-shards.ts` proves the split covers the registered list exactly once and that the predicted spread
  stays inside its bound. It cannot see a suite that was never registered.
- When you register a suite, run `npx tsx scripts/test-suite-shards.ts` in the same commit: adding a suite moves the
  predicted spread, and that guard is the one that notices.
