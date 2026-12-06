# Security prelaunch checklist (SEC-TASK 6)

Each item names its source. Status was checked on **3 Dec 2026** against main `22051f9d`.
- **[owner]** marks a step only the owner can do: production SQL, env/secrets, Cloudflare, or a merge decision.
- Draft PRs from this pass:
  - #1098: SEC-1, route matrix;
  - #1099: SEC-3, secrets scan;
  - #1103: SEC-4, admin access tests;
  - #1107: SEC-5, guest-leak audit;
  - #1108: Task 7, shard coverage.
- SEC-2 made no fixes (see section 2).

## 1. Security pass 1 (#1047, open; #1048 is its DO NOT MERGE verification run)
- [ ] **[owner]** Review and merge #1047. Source: #1047 description, items 1–5.
- [ ] **[owner]** Before the #1047 merge, set `NEXT_PUBLIC_SUPABASE_URL` or `SUPABASE_URL` in the Cloudflare runtime env. Otherwise the Razorpay webhook returns 500. Source: #1047, "Check before merge", and item 3.
- [ ] **[owner, SQL]** Apply `20261105c` (anon `statement_timeout` 15s) before #1047 moves radar to the anon key. Source: #1047, "Check before merge".
- [ ] **[owner, SQL]** Apply `supabase/migrations/20261202b_backfill_progress_rls.sql` (not yet applied). It enables RLS and REVOKEs on `repair_645_backfill_progress`. Source: #1047, item 4.
- [ ] **[owner, SQL]** Optional: add a `SECURITY DEFINER` function, executable by anon, that returns the latest `ingest_runs.finished_at`. This would remove radar's last service-role read. Source: #1047, item 1.
- [ ] **[owner]** After #1047 merges, regenerate `schema.generated.sql`; the Schema Dump Freshness check is expected to fail until then. Source: #1047, "CI".
- [ ] Remaining CSP work: `script-src 'unsafe-inline'` needs nonces (dynamic rendering or an edge rewriter) or hashes (a post-build header step in the Cloudflare build: **[owner, Cloudflare]**). `style-src 'unsafe-inline'` remains for server `style=""`. Source: #1047, "Remainder"; `docs/security/csp.md`.
- [ ] Decide on `next`: 14.2.35 is the last 14.x, the advisories need >15.5.28, and `@cloudflare/next-on-pages` 1.13.16 supports at most 15.5.2. Source: #1047, item 5.
- [ ] `netlify/functions/billing-razorpay-webhook.ts` has the same hard-coded URL fallback, but it is in frozen #908. Leave it until #908 unfreezes. Source: #1047, "Remainder".

## 2. Route guards (SEC-1 #1098; SEC-2)
- [x] **No P1 route** (mutating, no auth, no rate limit). All 10 `/api/admin/**` routes return 403 to anonymous and non-admin callers. Source: `docs/security-route-matrix.md` (#1098).
- [x] SEC-2 made no fixes, because no route met all the fix criteria (mutating or serving paid data, clearly lacking auth or entitlement, and in no open PR). Source: the #1098 gap list.
- [ ] **[owner]** Confirm the 3 P2 routes are anonymous on purpose: `/api/auth/security-event`, `/api/events` and `/api/track`. All are telemetry and all are rate-limited. Source: #1098, P2 list.
- [ ] Rate-limit hardening (P3, 13 routes). The priority is the Netlify twins that lack the limit their Next versions have: `netlify:ticker`, `netlify:stats`, `netlify:account-delete`. Others: `jobs/pro`, `jobs/top10`, `billing/razorpay/subscription`, `account/signout-all`, `onboarding`. Source: #1098, P3 list.
- [ ] **[owner]** Decide whether the Netlify functions are still a live surface. `netlify.toml` still redirects to them, so they are audited as live. Source: `netlify.toml`; #1098.
- [ ] Several billing, account and jobs routes fall back to the hard-coded production Supabase URL when env is missing. #1047 makes the webhook fail closed instead; consider the same for the others. Source: `grep szakevhxhwpeskidvtfs src/app/api src/lib/account`; #1047 item 3 pattern.

## 3. Secrets (SEC-3 #1099)
- [x] **0 real findings** in the current tree. The 13 allowlisted hits are fake test values, each with a stated reason. Source: `docs/security-secrets.md` (#1099).
- [ ] **[owner]** Check the latest weekly **Gitleaks** run on `main`. That run scans the full git history; the tree scan does not. Source: `.github/workflows/security-scan.yml` (`secret-scan`, cron `0 4 * * 1`, `fetch-depth: 0`).
- [ ] **[owner]** Decide whether to narrow `.gitleaks.toml`. It currently allowlists all of `scripts/test-.*`, `scripts/lib/.*` and `security/.*` by path, plus every `rzp_test_` value, so a real key in those paths passes Gitleaks. #1099's per-file allowlist is narrower. Source: `.gitleaks.toml`; `docs/security-secrets.md`, "Limits".
- [ ] **[owner, env]** Before launch, rotate any key that was shared during development (Supabase service role, Razorpay, admin secret). Source: `docs/security/secrets-rotation-runbook.md`; `docs/security/key-management-and-vendor-terms.md`.

## 4. Admin access (SEC-4 #1103)
- [x] The middleware gate and every admin route handler reject anonymous callers, non-admins, unverified accounts and email-only admin accounts. The #1052 cookie fallback is pinned: a stale bearer plus a valid cookie passes, and a missing cookie is denied. Source: `tests/security/adminAccess.test.ts` (#1103), 39 tests, run locally.
- [ ] **[owner]** Add `tests/security/**/*.test.ts` to the root vitest `include`, so CI runs these tests. That is one line in `vitest.config.ts`, which is outside this lane. Source: #1103 description.

## 5. Guest data (SEC-5 #1107)
- [x] `jobs/search`, `jobs/recommended` and `stats` mask company, apply URL, description, skills, logos and salary for guests. Signed-in Free users see salary, per owner policy owner-2026-12-01-row49-row50. Source: `docs/security-guest-leak.md` (#1107).
- [ ] **[owner]** Decide whether **ticker** (`company` + `title` + `posted_at`) and **radar** (`topCompanies`) may show real company names to anonymous callers. Search masks those names as "Verified Employer", and title and date matching could de-mask some listings. Source: #1107 findings. Radar changes belong to #1047.

## 6. Dependencies and CI deadlines
- [ ] **[owner] Due 9 Dec:** run the live check for picomatch GHSA-fc5q-39xc-vjpf. Both production copies resolve to 4.0.7. Then take either Path A (refresh the lockfile, confirm `npm audit --omit=dev`, delete the baseline entry) or Path B (a re-review PR with live evidence), merged **before 10 Dec 23:59 UTC**. From 11 Dec, Dependency Audit Baseline fails on every PR to main. Source: #1084 (`docs/audit-baseline-picomatch-rereview.md`); #1058; `security/audit-baseline.json`.

## 7. Ingest coverage (Task 7 #1108)
- [ ] **[owner]** Export recent `ingest_runs` rows and run `python -m scripts.analysis.shard_coverage --runs <file> --now <ISO>` to confirm all 12 shards are present. Reading production is an owner step. Source: `docs/shard-coverage.md` (#1108).
- [ ] The `ingest.yml` input description says 438 boards, while the plan has 1,190 enabled boards. This is a doc mismatch in a workflow file, which this lane may not edit. Source: #1108 findings.
