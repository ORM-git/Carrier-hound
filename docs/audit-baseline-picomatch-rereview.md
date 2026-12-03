# picomatch GHSA-fc5q-39xc-vjpf: baseline exception re-review (due 2026-12-10)

Docs only. Written 2026-12-03 against `main` 6ccbb34c, offline (repository files only; no registry or advisory
lookup was made). No workflow, config or baseline file is changed by this note.

## 1. What #1058 changed

PR #1058 (merge commit `0eb3c6a32c6e030ee1d5bf2d0586b3f7cd152b3c`, merged 2026-12-03 02:03 UTC) edited one file,
`security/audit-baseline.json`, in the `GHSA-fc5q-39xc-vjpf` entry (picomatch, high, npm source 1247710,
"ReDoS through single-branch repeated extglobs"):

| Field | Before | After |
| --- | --- | --- |
| `reviewed_on` | 2026-11-18 | 2026-12-03 |
| `expires_on` | 2026-12-02 | **2026-12-10** |
| `reason` | first review: build-time only, no patched release | re-review: npm latest still 4.0.7 (published 24 Aug 2026), advisory range `<=4.0.7`, build-time only path, a 7-day extension to re-check upstream |

`path` is unchanged: `@sentry/nextjs > @rollup/plugin-commonjs > picomatch@4.0.7` and
`@sentry/nextjs > @rollup/plugin-commonjs > @rollup/pluginutils > picomatch@4.0.7`.
The facts about the npm registry in that reason were stated in #1058. This note did not re-verify them.

## 2. What the expiry does

`scripts/check-security-audit.cjs` (run by `.github/workflows/security-scan.yml`, job "Dependency Audit Baseline",
on every PR to `main`, on the Monday 04:00 UTC schedule and on manual dispatch) parses each `expires_on` as
`<date>T23:59:59Z`. Once that moment has passed it exits 1 **before running npm audit**, whether or not picomatch is
still vulnerable.

* The exception stops working after **2026-12-10 23:59:59 UTC** (2026-12-11 05:29:59 IST).
* From then on the Dependency Audit Baseline check fails on every PR to `main`, and on the scheduled run of Monday
  2026-12-14, until the entry is renewed or removed.

## 3. Is a patched picomatch available? (lockfile-only judgement)

From `package-lock.json` (lockfileVersion 3):

| Lockfile entry | Version | Scope |
| --- | --- | --- |
| `node_modules/@rollup/plugin-commonjs/node_modules/picomatch` | 4.0.7 | production (`@sentry/nextjs` 11.10.0 > `@rollup/plugin-commonjs` 28.0.1, which asks for `^4.0.2`) |
| `node_modules/@rollup/pluginutils/node_modules/picomatch` | 4.0.7 | production (`@rollup/pluginutils` 5.4.0, which asks for `^4.0.2`) |
| `node_modules/tinyglobby/node_modules/picomatch` | 4.0.7 | dev only (`npm audit --omit=dev` does not see it) |
| `node_modules/picomatch` | 2.3.2 | dev only |

`package.json` `overrides` has no picomatch entry.

**Answer: unknown, needs live check.** The lockfile records only what was resolved when it was last written:
picomatch 4.0.7, which is inside the advisory range `<=4.0.7`. It cannot show whether a newer, patched release exists
on the registry now. What the lockfile does show: both production parents accept `^4.0.2`, so a patched **4.x**
release could be picked up by a lockfile refresh alone, with no override and no parent bump. A fix that exists only as
5.x would need a parent upgrade or an override.

## 4. Steps the owner / merge lane must take before 2026-12-10 23:59 UTC

Do steps 1 and 2 by **2026-12-09**, so a PR can pass CI and merge in time.

1. **Live check (owner-run, needs network):**
   * `npm view picomatch version` and `npm view picomatch versions --json`: is there a release newer than 4.0.7?
   * Open https://github.com/advisories/GHSA-fc5q-39xc-vjpf: what are the "Patched versions" now?
2. **Path A: a patched 4.x exists.**
   * On a branch: `npm update picomatch`. If the nested copies do not move, regenerate the lockfile entries for
     `@rollup/plugin-commonjs` / `@rollup/pluginutils`. No override is needed, because `^4.0.2` allows it.
   * Confirm `npm ls picomatch` shows the patched version under both `@rollup/*` paths.
   * Confirm `npm audit --omit=dev --json` no longer lists `GHSA-fc5q-39xc-vjpf` / source 1247710.
   * In the same PR, delete the `GHSA-fc5q-39xc-vjpf` entry from `security/audit-baseline.json`.
   * Run `node scripts/check-security-audit.cjs` and `npx tsx scripts/test-security-audit-baseline.ts` locally,
     then let Security / CI pass on the PR. Merge before the expiry.
3. **Path A': only a 5.x fix, or a Sentry / rollup release that drops the old picomatch.** This is a dependency
   upgrade, not a quick fix. Use Path B to keep CI green while that upgrade is reviewed separately.
4. **Path B: still no patched release.**
   * Open a re-review PR, as #1058 did, editing only that entry: new `reviewed_on`, a new short `expires_on`, and a
     `reason` that cites the live-check evidence (the latest version and its publish date, the advisory's patched
     range) and confirms the path is still build-time only (`@sentry/nextjs` build plugins, globs from our own
     config).
   * The merge lane must land it before 2026-12-10 23:59:59 UTC. Otherwise every PR's Dependency Audit Baseline job
     goes red from 2026-12-11.
5. **If the expiry is missed:** the fix is the same Path A or B PR. Its own Security run will pass once the entry is
   valid again. PRs that went red in between need their failed jobs re-run after the merge.

## 5. Not covered here

* No registry, advisory or `npm audit` call was made. Every statement about what is published comes from #1058's text
  or is marked unknown.
* Dev-only picomatch copies (2.3.2 and the 4.0.7 under `tinyglobby`) are outside `npm audit --omit=dev` and so outside
  this exception.
