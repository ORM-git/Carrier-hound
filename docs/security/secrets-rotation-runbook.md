# Secrets Rotation Runbook

Every secret, where it lives, and how to rotate it. Rotate immediately on
suspected exposure; otherwise review quarterly. Git history before 2026-10
contained real Groq and Supabase keys - anything from that era must be
treated as exposed.

| Secret | Stored in | Used by | How to rotate |
| --- | --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | GitHub Actions secrets, Cloudflare Pages env, Netlify env | Server-side DB writes, crons | Supabase dashboard > Project Settings > API > regenerate service role key; update all three stores. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Public bundle (safe) | Browser client | Rotates with the Supabase JWT signing secret (below). |
| Supabase JWT signing secret | Supabase dashboard | All issued tokens | Supabase dashboard > Auth settings. **PENDING since Oct 20** - rotating signs out every user; do it in a low-traffic window. |
| `GROQ_API_KEY` | GitHub Actions, Cloudflare, Netlify env | AI routes, matching cron | console.groq.com > API Keys > create new, deploy, revoke old. Old keys are in pre-Oct-20 git history - confirm they are revoked. |
| `CRON_SECRET` | GitHub Actions + Cloudflare/Netlify env | Cron endpoint auth | Generate a new random 32+ char value; never ship the `.env.example` placeholder in production (verify it is not the placeholder). |
| `UNSUBSCRIBE_SECRET` | Cloudflare/Netlify env (+ GitHub Actions if crons sign links) | One-click unsubscribe HMAC | **PENDING initial setup** - generate random 32+ char value, set in Pages/Netlify env. Code fails closed when missing. |
| `COMPANY_GROUP_ID_SECRET` | Cloudflare Pages + Netlify env (same value, all environments) | HMAC key for `companyGroupId` in non-Pro job-search responses | **REQUIRED before deploying the B6 change** - generate a random 32+ char value; do not reuse `SUPABASE_SERVICE_ROLE_KEY` or any other secret. Guest searches that contain a company id return 503 when it is missing. Rotating changes every group key (clients only lose per-company capping continuity within a page load). |
| `APPS_SCRIPT_MAIL_URL` / `APPS_SCRIPT_MAIL_SECRET` | GitHub Actions secrets | Digest + transactional mail via Apps Script | Rotate the shared secret in the Apps Script project and GitHub secrets together. |
| `EARLY_ACCESS_NOTIFY_EMAIL` | GitHub Actions secrets | Recipient of the admin early-access approve notification | Not a secret value; update in GitHub secrets if the recipient changes. |
| Razorpay key id/secret + webhook secret | Cloudflare/Netlify env | Billing (disabled pre-launch) | Razorpay dashboard > Settings > API Keys > regenerate; update webhook secret too. |
| `SENTRY_DSN` / auth token | Cloudflare/Netlify env, GitHub (release upload) | Error monitoring | Sentry > Settings > Projects > Client Keys; revoke old DSN. |
| Supabase DB password | Supabase | Direct psql access (manual checks) | Supabase dashboard > Database settings > reset password. |

After any rotation: redeploy Cloudflare Pages, re-run one scheduled cron
manually (`workflow_dispatch` dry run), and confirm no auth errors in
Sentry for 24h.

## Cloudflare Pages env changes: what the API actually allows

Added 2026-12-22, after an outage caused by a one-flag change. "Touch single keys only" is necessary and was not sufficient, because the Pages API does not let you touch a single key on one environment.

- A PATCH carrying only `deployment_configs.preview` is refused: `8000066 - You must set the fail_open property value equally for production and preview environments`. So the body has to carry **both** environments.
- `env_vars` merges **per key**: omission preserves a key, `null` deletes it, and an empty string blanks it. The environment's other keys are not touched.
- Secret values read back as `""` from every surface - the project, the deployment object, all of them. So a body built from a read includes every `secret_text` key with an empty value, and an empty value blanks it.

That combination is how a preview flag change blanked 16 production secrets (and 8 in preview) on 22 Dec: the body had to carry production to satisfy the parity check, production was copied from a read, and every secret in it went in **empty** - the merge preserved nothing because the body named every key with a blank value. The 9 Dec incident was the same shape with 17 secrets. The recovery PATCH that fixed it proves the merge rule from the other side: it named only the keys it set, and production went 57 to 58 keys with all 41 plain-text values intact.

The shape that is safe, proven 22 Dec by the recovery PATCH: **a body carrying only the keys you intend to set, with values taken from a source of truth.** Omission preserves a key, `null` deletes it, and an empty string blanks it - so a body built from a read of `env_vars` is the one shape that must never be sent.

Rules:

1. **A preview env change on this project is a production env change.** Do not begin one without every secret's value in hand.
2. **The dashboard, one key at a time, is the only safe interactive path.** It does per-key edits and never rewrites the whole object.
3. If the API must be used, the body carries both environments and **every** secret's value in both, in one pass, supplied by the owner. Never read them from the API: it cannot return them.
4. **Verify by probe, not by readback.** A readback shows `""` for a secret whether it holds a value or not. `GET /api/stats` answers `{"error":"Missing required environment variable: <NAME>","missingVariable":"<NAME>"}` and is the fastest way to see which one is missing; a working one returns counts. A secret that is set but blank answers `{"error":"Environment variable is present but empty: <NAME>","code":"ENV_EMPTY","emptyVariable":"<NAME>"}`. `GET /api/admin/secrets-check`, signed in as an admin, lists every required name under `empty`, `absent` or `ok`, never a value. It needs `SUPABASE_SERVICE_ROLE_KEY` to know the admin: when that key is the empty one it answers 403, and `/api/stats` names it.
5. An env change takes effect only on a new deployment. After the values are in, trigger a fresh production deploy (or a preview build) and re-run the probe.

Recovery, in order of what restores the site: `SUPABASE_SERVICE_ROLE_KEY` (every server-side read and write), `COMPANY_GROUP_ID_SECRET` (guest search 503s without it), `CRON_SECRET` (cron auth), `UNSUBSCRIBE_SECRET` (unsubscribe links fail closed), then the payment pair, then mail and AI.
