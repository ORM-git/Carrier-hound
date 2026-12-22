# Gate Rules for Patches

**Status**: REQUIRED READING before a patch is cut
**Scope**: anyone cutting a patch against this repo, whether by hand or in a lane
**Why this file exists**: on 22 Dec 2026, three patches produced five red gate rows in one night. Every one of those rows was invisible in the lane's own harness and visible only in CI. That is not bad luck; it is a missing document. Read this first, run the checks below before you push, and a patch arrives green.

---

## 1. A route file exports only route fields

`src/app/api/**/route.ts` may export only the fields Next.js understands: the HTTP verbs (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`), `dynamic`, `revalidate`, `runtime`, `preferredRegion`, `maxDuration`, `dynamicParams`, `fetchCache`, `generateStaticParams`, and the other members of Next's route segment config. Anything else, including a `const` you share with a test, is a build-time type error at the gate.

```ts
// WRONG - the build rejects this
export const MY_ROUTE_FIELDS = ["jobs", "cursor"] as const;
export async function GET() { /* ... */ }
```

```ts
// RIGHT - the constant lives beside the route, not in it
// src/app/api/jobs/_lib/route-fields.ts
export const MY_ROUTE_FIELDS = ["jobs", "cursor"] as const;
```

Put shared constants in a module under `_lib/` (or wherever the feature keeps them) and import them from both the route and its test.

## 2. `react/no-unescaped-entities` is an error at the gate and a warning in the Cloudflare build

`.eslintrc.json` currently sets the rule to `warn`, and the Cloudflare Pages build reports it as a warning, so a local build and a deployed preview will both pass with a bare apostrophe in JSX.

CI runs `npm run lint`, which is `scripts/run-lint.cjs`: a per-file, per-rule ratchet against the committed `.eslint-baseline.json`, not a total-warning ceiling. That distinction decides the outcome. An existing warning costs nothing, and a branch pays only for the warnings it adds, so a single new `react/no-unescaped-entities` warning in a file that had none is enough to fail `Run Linter`. Do not read "the rule is only a warning" as "this is allowed": read the baseline.

```tsx
// WRONG - passes the Cloudflare build, fails the gate
<p>You're all set</p>

// RIGHT
<p>You&apos;re all set</p>
```

Treat every warning as an error before you push: run `npm run lint` and require a clean exit, not a clean-looking one.

## 3. A route that stores its answer in `caches.default` must declare it in the cache-posture catalog

`docs/cache-posture.md` is not prose, it is a guard's input. `scripts/test-cache-posture.ts` scans the source statically and cross-checks it against that catalog, and it runs inside `Script Test Suites`. A route that calls `caches.default.put` without a matching catalog entry fails the suite.

When you add or change cache behaviour, update `docs/cache-posture.md` in the same patch: the route path, the directive it sends, the key it uses, the TTL, and whether the entry is shared or per-caller. The catalog is also where a route's *absence* of caching is recorded, so a `no-store` answer belongs there too.

## 4. `toBeTruthy()` does not narrow; write the narrowing assertion

TypeScript does not narrow a type from a `expect(...).toBeTruthy()` call. Reading `.body` off the value afterwards is `TS18048: '...' is possibly 'undefined'`, and `Static, Type & Policy Checks` fails on it even though the test passes at runtime.

```ts
// WRONG - compiles as a warning-free test but fails tsc, and crashes on undefined at runtime
const crossing = pages.find(p => p.body.orderDepth === "past-ranked-pool");
expect(crossing, "the walk crosses the pool's depth").toBeTruthy();
expect(crossing.body.order).toBe("recency");

// RIGHT - a guard with a message: narrows, and says what was expected when it does not hold
const crossing = pages.find(p => p.body.orderDepth === "past-ranked-pool");
expect(crossing, "the walk crosses the pool's depth").toBeTruthy();
if (!crossing) throw new Error("expected one page in five to report orderDepth 'past-ranked-pool'");
expect(crossing.body.order).toBe("recency");
```

A non-null assertion (`crossing!`) silences the compiler and leaves the crash. Use the guard.

## 5. The vendor name may not appear in source

Two suites scan the jobs list and job detail source for prohibited brand and feature terms: `scripts/test-card-hover-match.ts` and `scripts/test-jobs-list-detail.ts` (the same term list is applied in `scripts/test-job-detail-redesign.ts`). The current list:

```
/jobright/i
/coaching/i
/\bagent\b/i
/interview (?:prep|coaching|copilot|autofill)/i
/autofill/i
/referral/i
/upsell/i
```

plus `monke-agent` in `test-card-hover-match.ts`.

These match comments as readily as code. A comment explaining that a tree mirrors the competitor's taxonomy fails the suite exactly as a rendered string would. Write "the taxonomy tree" or "the job-function tree". This is not only about shipped copy: the guard reads the file.

Before pushing a change to `src/app/jobs/page.tsx`, `src/app/jobs/**`, or any job-detail component, run both scripts:

```
npx tsx scripts/test-card-hover-match.ts
npx tsx scripts/test-jobs-list-detail.ts
```

## 6. Cut against the current release head, and carry only the files your change owns

Two separate failures, one rule.

- **Cut against the current head of the branch you are targeting**, fetched at cut time. A patch cut against a head that has moved drags stale copies of files the branch has already changed. On 22 Dec a patch reverted a type-narrowing guard that had landed hours earlier, and the gate went red on a defect that was already fixed.
- **Carry only the files your change owns.** One patch carried seven files from another branch. A reviewer cannot tell which files are the change and which are freight, and neither can the gate: the red rows land on the wrong change and the lane gets blamed for a defect it never wrote.

If you need a change from another branch, say so and let it land first. Do not smuggle it in a patch.

## 7. A partial index is only visible to the planner when its predicate is implied

An index whose `WHERE` clause is not implied by the query's own `WHERE` is not a slower index, it is an absent one: the planner cannot use it and nothing warns you. On 22 Dec the first index pair written for the job-function filter carried `status = 'active'` alongside `is_active`, copied from the neighbouring indexes. The function filters `is_active` only and the caller applies status outside it, so the predicate was not implied, and both indexes were unusable.

Before you write a partial index for a function, read what that function actually filters - not what its callers filter, and not what the index next to it carries:

```sql
-- what the function's own WHERE clause guarantees
select pg_get_functiondef('public.the_function(text[])'::regprocedure);
```

The same trap sits in the other direction: an index the planner cannot see does not show up as a slow plan in review, only as a query that still scans. If you cannot measure the plan before and after, say so in the patch rather than presenting the index as the fix.

A second trap from the same file: a function declared `SET search_path TO ''` does not inline, so the caller's `LIMIT` and `ORDER BY` never reach the query inside it and a 34-row answer is built by scanning the table. Schema-qualify the body and drop the `SET` clause.

## 8. A new or changed workflow file ships with its baseline entry, in the same commit

`scripts/check-config-drift.ts` runs in `Static, Type & Policy Checks` and compares `.github/workflows/**`, `next.config.mjs`, `netlify.toml`, `package.json` and the other pinned files against `scripts/config-drift-baseline.json`. A workflow file that is not in the baseline, or whose contents changed without its pin moving, fails the row.

The failure is not local to the change. The static row runs on every PR, so one unpinned workflow turns **every** branch red, including doc-only ones, and the red looks like each branch's own problem. On 22 Dec `6d082a40f` added `payments-pack-pr.yml` without the pin and nothing could merge until a separate PR regenerated the baseline.

Ship the pin with the change:

```
npx tsx scripts/check-config-drift.ts --update
git diff scripts/config-drift-baseline.json   # expect exactly the files you touched
```

Read that diff before committing. `--update` rewrites every pin, so if it moves a file you did not touch, something else is uncommitted in your tree and you are about to bless it.

A workflow has a second companion: a row on `docs/ci-pinned-artifacts.md`, which `scripts/test-pinned-artifacts-doc.ts` enforces in `Script Test Suites`. So a new workflow file lands with three things in one patch - the file, its config-drift pin, and its row naming what it pins. On 22 Dec `payments-pack-pr.yml` landed with none of the companions and took out two separate rows on every branch.

## 9. A guard that cannot fail on the bug it names is not a guard

A check earns its place by failing when the thing it names goes wrong. If it can pass for an unrelated reason, it is decoration with a green tick, and it is worse than no check because everyone downstream treats it as coverage.

The case: `route.test.ts` asserted that a request discovered no job row outside the relation filter by reading a shared log of queries. The file's `beforeEach` reset `state.queries` and not `state.reads`, so the assertion was really counting every earlier test's traffic. It failed inside the file and passed alone, and either way the answer it gave was about other tests. It could not have caught a real filter bypass.

Two questions to ask of every guard before you trust it:

1. **Does it fail when the bug is present?** Disable the change and run it. If it still passes, it is not testing the change. This is the same rule as red-first, applied to the guard itself.
2. **Can something other than the bug make it pass or fail?** Shared state, an accumulator that is never reset, a count that includes other tests' work, a baseline regenerated to match a wrong value. Any of those means the answer is about the harness, not the code.

A guard whose failure message names a cause the guard cannot observe is the same defect in prose: the degraded-banner copy asserted "could not be ranked in time" for a reader whose state the code had not checked.

**The example that belongs here**, because it is cleaner than the one above: a source guard asserted that the recommended route contained the literal call `applyLocationRows(applySkillExclusion(rows))`. The relaxation work moved that read onto `admitRows`, which applies `applyLocationRows(applySkillExclusion(rows), placeAlreadyRelaxed)` - the same decider to the same rows, one call deeper. The guard went red on a refactor, not on a bypass, and the tempting fix was to relax it until it passed. Instead the assertion follows the call, and it was proven both ways: deleting `applyLocationRows` from `admitRows` turns the cell red (1 failed, 15 passed); restoring it is green (16/16). A guard that fails on a refactor is still worth keeping, if you follow it rather than delete it.

## 10. A row count cannot tell "filtered and full" from "unfiltered and full"

Two people measured the same build honestly and disagreed: one read the section filter as fixed because it returned 0 rows, the other as broken because it returned 25. Both numbers were true and neither was evidence, because a page size caps the answer either way. A filter that works on a section with 300 jobs and a filter that is ignored both return 25.

**Compare the set, not the count.** Fetch the same URL with and without the filter and compare the ids:

```
GET /api/jobs/recommended?page=1&pageSize=25
GET /api/jobs/recommended?jobFunctionSection=Drug%20Discovery%20%26%20Development&page=1&pageSize=25
```

- Same ids, same order, full overlap: the filter is being ignored.
- Disjoint sets: the filter is doing something.
- 0 rows: check the filter VALUE before concluding anything. A section name that is a truncation of the real one ("Drug Discovery" for "Drug Discovery & Development") matches nothing, and 0 is the correct answer for a filter that names nothing.

Measured on 22 Dec 2026, same build, guest viewer: the preview returned disjoint sets (0 overlap of 25) while production returned the identical 25 ids in the same order for both URLs - production was silently ignoring the parameter, and only the id comparison could show it. The row counts on the two builds were 25 and 25.

The same applies to every filter, sort and pagination claim in this repo: state the set, or state that you only have a count.

## 11. A preview pass does not prove production for anything that depends on the environment

The preview and production are two deployments of the same code with two different sets of environment variables, keys and database roles. A sweep on the alias proves the code works **where the alias can reach**; production is not that place, and a green sweep says nothing about a path that needs a service key, a role, or a variable the preview carries and production does not.

On 22 Dec 2026 a section filter passed its preview sweep and shipped, and production still served section-only requests unfiltered - same commit lineage, both flags `true` in the production config, the route demonstrably running the new code (it honoured `location` and honoured category+section in the same build). The preview proved the filter works where the relation is reachable; production's section-only path was not that.

So, for any change whose path reads an environment variable, a key or a database role:

- Say which of those the path needs, by name, in the PR body.
- After the deploy, measure the same request on production and compare **sets**, not counts.
- If the two environments differ, compare their configuration by key **name and presence**, never by value - secrets read back empty, and a value comparison is how you blank them.

A sweep that cannot cover such a path is not a failed sweep. It is a sweep with a stated limit, and the limit belongs in the record next to the green.

---

## Before you push: the local gate

**Run the gate's own checks on the composed tree, not on the patch.** Every rule above is enforced by a script in this repo that runs in seconds, and running them before the push is the difference between CI confirming a change and CI discovering it. Eight defects landed on 22 Dec that a five-script pass would have caught in under three minutes, and one of them - an unused import - was reported as clean by a lane that had run the lint on its own tree rather than on the tree that merges.

The five, in one command each, all local:

```
node scripts/run-lint.cjs                                        # rule 2, and unused vars
npx tsx scripts/check-config-drift.ts                            # rule 8, baseline pin
npx tsx scripts/test-pinned-artifacts-doc.ts                     # rule 8, doc row
npx tsx scripts/test-cache-posture.ts                            # rule 3
npx tsx scripts/test-card-hover-match.ts && npx tsx scripts/test-jobs-list-detail.ts   # rule 5
```

Then the type checks and the suites your change touches, and do not call a patch ready on a subset:

```
npm run type-check                      # tsconfig.json; note it does NOT read scripts/
NODE_OPTIONS=--max-old-space-size=6144 npm run typecheck:scripts   # the wider config
npm run lint                            # scripts/run-lint.cjs, against .eslint-baseline.json
npx tsx scripts/test-card-hover-match.ts
npx tsx scripts/test-jobs-list-detail.ts
npx tsx scripts/test-cache-posture.ts   # only if you touched caching
npx vitest run <the suites your change touches>
```

`type-check` and `typecheck:scripts` need the repo's memory settings; a container with a low heap will OOM at the default, and that is a harness limit, not a passing build. Where you cannot run a check locally, say which one in the patch and let CI be the first to run it - but say it, so nobody reads silence as green.

## What the gate actually runs

`.github/workflows/ci.yml`, the rows that decide a patch:

| Job | What it proves |
| --- | --- |
| `Static, Type & Policy Checks` | typecheck, scripts typecheck baseline, lint, error-budget policy, sub-processor inventory, API versioning, release versioning, schema dump freshness, config drift, admin errors contract, suite-runner integrity, shard assignment integrity |
| `Python Scraper Suites` | the scraper suites |
| `Build & Budgets` | the production build and the performance budget |
| `Script Test Suites` (3 shards) | the `scripts/*.ts` guards, including brand purity and cache posture |
| `Unit Tests (vitest)` (2 shards) | the vitest suites |
| `Coverage Gate (merged from 2 shards)` | the coverage floor |

A patch is ready when every row on **its own head** is concluded green. A row that has not started is not green, and a lane's local suite is not the gate.
