# Admin MFA posture (Backend sheet row: MFA / 2FA)

Status: the mechanism exists and is **OFF**. `ADMIN_REQUIRE_AAL2` defaults to unset, and while it is
unset no request behaves differently from before. The Backend sheet row stays MISSING until the owner
enrols a factor, sets the flag and the recovery codes, and verifies it on production - turning it on is
his decision, not this repo's.

What exists in code (`src/lib/admin/mfa.ts`, called from `verifyAdminSession`):

- **Assurance level.** Supabase writes `aal` into the access token. With the flag on, an admin session
  below `aal2` is refused. The check runs *after* `isVerifiedAdminUser`, so the allow-list, the
  confirmed email and the Google identity requirement are unchanged and a second factor never replaces
  them.
- **Recovery codes.** Single-use, time-boxed, stored only as SHA-256 hashes
  (`ADMIN_MFA_RECOVERY_CODE_HASHES`), with the whole set bounded by `ADMIN_MFA_RECOVERY_EXPIRES_AT`.
  A code substitutes for the factor for one request and claims its single use in the shared rate-limit
  store, so it cannot be replayed on another instance. No migration is needed.
- **Failure modes, deliberately:** no codes configured while the flag is on refuses the recovery path
  (fails closed on the factor); an unset or past expiry refuses every code; a shared-store outage
  refuses rather than allows, because a store outage must never make a single-use code reusable.
- **Readiness gate (`MIN_RECOVERY_CODES = 3`).** The flag only *enforces* when at least three unexpired
  recovery codes are configured. With fewer, or with an expired or unset expiry, the factor is **not
  enforced** and the state is announced: an `error`-level log line with the reason and the fix, and the
  admin panel shows a banner read from `/api/admin/me` (`mfa.enforced`, `mfa.reason`,
  `mfa.recoveryCodesConfigured`). The direction is deliberate - enforcing with an unusable recovery path is one
  lost phone away from a lockout whose only exit is editing Cloudflare Pages environment variables, and a
  security flag that quietly does nothing because it was misconfigured is worse than one that is off.

  **Setting the flag is not the same as being protected.** With the flag on and an under-provisioned or
  expired recovery path, `secondFactorSatisfied` returns `ok: true, reason: "not_enforced:<why>"` and admin
  requests are admitted with no second factor. That is the deliberate trade against locking the only admin
  out, and it is loud in three places (error log, `/api/admin/me`, panel banner) - but read this sentence
  before assuming the flag on means the factor is on.

  **`recoveryCodesConfigured` counts configured-and-unexpired hashes, not redeemable ones.** A code is spent
  through the shared-store claim and the env var cannot shrink at runtime, so a deployment that has burned
  two of its three codes still reports three. Counting what is actually left needs one claim check per hash
  on every admin request, which is a separate design decision and is tracked as a follow-up.

## What the code does today (repo evidence)

- Admin identity is decided server-side by `isVerifiedAdminUser` (`src/lib/admin/allowList.server.ts:54`). It needs
  all three: the email is in the admin list, the email is confirmed (`email_confirmed_at` or
  `confirmed_at`, never `user_metadata`), and the account has a Google identity.
- Every admin API route under `src/app/api/admin` calls `verifyAdminSession` (`src/lib/admin/auth.ts`).
  `src/middleware.ts` calls `isVerifiedAdminUser` directly; the admin layout (`src/app/admin/layout.tsx`) is a
  client component and gets the verdict from `/api/admin/me`, so the allow-list stays server-only.
- `verifyAdminSession` applies a progressive IP lockout after failed admin verifications and logs failures
  through `src/lib/security/authMonitor.ts`.
- Because admin sign-in is Google-only, the second factor in practice is whatever the owner's Google
  account enforces (Google 2-Step Verification). The repo cannot see or prove that setting.
- Only `src/lib/admin/mfa.ts` reads a Supabase assurance level (`aal`); `src/lib/admin/auth.ts` is the only
  caller. The guard test checks that no other file mentions one, so this doc cannot drift quietly.
- The middleware admin gate (`isAdminRouteOrApi` in `src/middleware.ts`) enforces the allow-list and a
  confirmed email, and **does not evaluate the second factor**. With the flag on, an `/admin` page shell
  can therefore render while every API behind it refuses. That is the right direction to fail, and it also
  means a test that loads `/admin` and sees a heading proves nothing about the factor.

## What would be needed for real enforcement (not done, owner decision)

1. Owner turns on Google 2-Step Verification for the admin Google account (an account setting).
   This alone gives most of the protection because admin login is Google-only.
2. Optional extra layer: enable Supabase Auth MFA (TOTP) for the project and require assurance level `aal2`
   inside `verifyAdminSession`. Enabling MFA is a Supabase project setting (dashboard) and enrolling the
   admin is a manual step. Adding the `aal2` check changes admin access behavior, so it needs an explicit
   owner decision and its own PR with a lock-out recovery plan (what happens if the factor is lost).
3. Update this doc and `scripts/test-admin-mfa-posture.ts` in the same PR as any enforcement.

## What stays unproven

- Whether Google 2-Step Verification is on for the admin account. Not visible from the repo.
- Whether Supabase MFA is enabled in the project. Not visible from the repo.
- No enforcement exists in code, so the sheet row stays MISSING.

## Owner steps (for the keeper's Doc)

1. Confirm 2-Step Verification (prefer a security key or passkey) on the admin Google account, and on the
   GitHub, hosting, Supabase and Razorpay owner accounts (`docs/maintainer-handoff.md` already asks for MFA
   on individual accounts).
2. Decide whether to add Supabase TOTP MFA with an `aal2` check for admin routes. If yes, approve a
   separate PR and set up a recovery path first.
3. After step 1 or 2 is confirmed, say so, and the row can be re-assessed.
