# picomatch GHSA-fc5q-39xc-vjpf: remove the baseline exception (deadline 10 Dec 2026 23:59 UTC)

## Live lookups (4 Dec 2026, read-only, only these two sources)

| Source | Result |
|---|---|
| `https://registry.npmjs.org/picomatch` (`npm view picomatch dist-tags versions time.modified`) | `latest` = **4.0.7**. The newest versions are 4.0.5, 4.0.6, 4.0.7; there is no 4.0.8 and no 5.x (`npm view picomatch@5` gives E404). Last modified 2026-08-24. |
| `https://api.github.com/advisories/GHSA-fc5q-39xc-vjpf` (the advisory behind https://github.com/advisories/GHSA-fc5q-39xc-vjpf) | severity **high**, CVSS 7.5, vulnerable range `<= 4.0.7`, first patched version **none**, **`withdrawn_at` 2026-11-18T15:38:56Z** |

## What this means

- **No patched picomatch exists.** Path A (a lockfile refresh to a patched 4.x) is impossible, so the lockfile is not touched.
- **The advisory is withdrawn**, so npm audit no longer reports it. On main `bc60f5d1`, `npm audit --omit=dev --json` lists:
  - glob: moderate
  - minimatch: moderate
  - next: critical
  - postcss: high

  The source 1247710 (picomatch) is not among them.
- **The baseline entry already matches nothing.** On main, the checker reports `Matched 14 advisory ID(s) against 15 baseline entry/entries`. That 15th entry is picomatch.
- **Deleting the entry ends the expiry risk.** From 10 Dec 23:59:59 UTC, `scripts/check-security-audit.cjs` exits 1 on any expired entry before it runs npm audit. With the entry gone, that cannot happen.

Nothing is baselined or extended. Only the entry is removed.

## Owner commands (any clone of this branch; npm audit calls the npm registry)

```bash
npm audit --omit=dev --json | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const v=JSON.parse(s).vulnerabilities;console.log('picomatch' in v ? 'FAIL picomatch reported' : 'PASS picomatch not reported')})"
node scripts/check-security-audit.cjs
npx tsx scripts/test-security-audit-baseline.ts
```

Expected:
1. `PASS picomatch not reported`
2. `Matched 14 advisory ID(s) against 14 baseline entry/entries`, `Zero new unbaselined high or critical vulnerabilities detected.`, exit 0
3. `ALL 5 SECURITY AUDIT BASELINE TEST SUITES PASSED`

All three gave exactly this locally on 4 Dec.

**Merge by:** 10 Dec 2026 23:59 UTC. After that moment, every PR's Dependency Audit Baseline job fails while the old entry is still on main.

## If GitHub restores the advisory later

npm audit would then report picomatch as a new unbaselined HIGH, and the Dependency Audit Baseline check would fail. Under the owner rule it must not be baselined again. The options at that point:
- wait for a patched picomatch;
- upgrade `@sentry/nextjs` once a release drops `@rollup/plugin-commonjs`'s picomatch 4.x;
- stop running Sentry's build plugin.

Each of those is an owner decision.
