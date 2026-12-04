# Admin access tests collected by CI (from PR #1103)

`src/lib/__tests__/security/adminAccessMatrix.test.ts` is a copy of #1103's `tests/security/adminAccess.test.ts`. The root `vitest.config.ts` collects only `src/**` and `workers/**`, so CI runs this copy and never runs #1103's file.

Differences from #1103's file:
- the header comment;
- `API_ROOT` is re-pointed from `../../src/app/api/admin` to `../../../app/api/admin`.

Every mock and assertion is unchanged.

**Which file to keep:** once both PRs are merged, keep this file and delete `tests/security/` (both #1103 files). The two never conflict (different paths), but keeping both runs the same 39 tests twice, and #1103's copy only by hand.

## Checks

| Claim | Status |
|---|---|
| 39 tests are collected by the root config and pass | VERIFIED LOCALLY (`npx vitest run src/lib/__tests__/security/adminAccessMatrix.test.ts`: 39 passed). VERIFIED IN CI is pending this PR's "Build, Lint & Test Suite" run. |
| Mutation: disabling the guard in `src/app/api/admin/users/detail/route.ts` (`if (false && !auth.isAdmin)`) makes 3 tests fail: the users/detail route case and the two #1052 deny cases | VERIFIED LOCALLY (3 failed, 36 passed). Reverted; not committed. |

Owner re-run of the mutation check:

```bash
sed -i 's/  if (!auth.isAdmin) {/  if (false \&\& !auth.isAdmin) {/' src/app/api/admin/users/detail/route.ts
npx vitest run src/lib/__tests__/security/adminAccessMatrix.test.ts   # expect: Tests 3 failed | 36 passed (39)
git checkout -- src/app/api/admin/users/detail/route.ts
```

## Other test files CI does not collect (listed, not moved)

CI collects:
- vitest: `src/**`, `workers/**`;
- pytest: `scripts/scraper/`;
- the scripts listed in `scripts/suite-runner.ts`.

No workflow references the files below, so they do not run in CI:

| File | Notes |
|---|---|
| `tests/payments/razorpayCharacterization.test.ts` | own config `tests/payments/vitest.config.ts`; payments lane, untouched |
| `tests/payments/razorpayFlow.test.ts` | same |
| `tests/security/adminAccess.test.ts` and `tests/security/vitest.config.ts` | only in open PR #1103, covered by this PR's copy |

`tests/landing-ssampe-parity.ts` is not a vitest file; `scripts/suite-runner.ts` runs it (offline). `tests/setup.ts` and `tests/fixtures/**` are support files.
