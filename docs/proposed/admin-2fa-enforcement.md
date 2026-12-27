# Admin 2FA enforcement: design (PROPOSED, not implemented)

Status: design only. No code, no flag, no behaviour change. `docs/admin-mfa.md` and its guard test still
describe the current posture correctly: nothing in the repo reads an assurance level, and the issues row
stays MISSING until something does.

This note answers the four questions that have to be settled before anyone writes the guard: how a second
factor is enrolled, what recovery looks like when the phone is lost, whether the allow-list or the account
holds the enrolment, and what a deploy does to an admin who has not enrolled. It deliberately does not pick
the enrolment deadline; that is the owner's call and is the last section.

## What exists today, and where the check would go

- Admin identity: `isVerifiedAdminUser` (`src/lib/admin/allowList.server.ts:54`) needs the address in the allow-list,
  a confirmed email, and a Google identity. Sign-in is Google-only.
- Every admin API route calls `verifyAdminSession` (`src/lib/admin/auth.ts:141`), which validates the bearer
  token or the same-origin session cookie with `adminClient.auth.getUser(candidate)` and then applies the
  identity rules. `src/middleware.ts` applies the same rules to page requests; the admin layout is a client
  component and asks `/api/admin/me` for the verdict, because the allow-list is server-only.
- The assurance level is in the access token itself: Supabase issues `aal1` after a first factor and `aal2`
  after a verified second factor. `getUser` validates the token but returns the user, not the claims, so the
  check is one decode of the same token the function has already validated, read next to the identity check.
  One function, one place, no new request to Supabase.
- The second factor today is whatever the owner's Google account enforces. The repo cannot see it, and it is
  the stronger factor of the two: a Google account can hold a passkey or a security key, which resists
  phishing in a way a six-digit code does not.

## Where the enrolment lives: the account, never the allow-list

The allow-list holds addresses and nothing else, on purpose: it is the one file the boundary test protects,
and it is a static list, not a table. Putting a factor secret or an enrolment flag there would mean a secret
in the repo.

So the split is:

- **The requirement follows the allow-list.** Any address on the list must present `aal2` to act as an admin.
  Adding an address to the list therefore adds a person who must enrol; removing one removes the requirement
  with them.
- **The enrolment follows the auth account.** Supabase stores factors per auth user (`auth.mfa_factors`), the
  code is verified by Supabase, and the `aal2` claim is issued by Supabase. Nothing in this repo stores or
  sees a secret.
- **The audit trail records the decision, not the secret.** A verification that succeeded or was refused is
  worth an audit row; the factor itself never appears in one.

## Enrolment

Two candidate shapes, and the difference matters for lock-out risk:

**A. In-app enrolment (recommended).** A signed-in admin who is on the allow-list can reach one page,
`/admin/mfa`, which calls `supabase.auth.mfa.enroll({ factorType: 'totp' })`, shows the QR and the secret
once, and requires a code from the authenticator app before the factor is confirmed. The page is the only
admin surface a non-`aal2` admin can reach (see the first-deploy section). Cost: one page, one API call, no
schema change. The secret never leaves the browser tab and Supabase.

**B. Out-of-band enrolment.** The factor is enrolled through the Supabase dashboard by whoever holds project
access. Nothing is built, but the admin has to be walked through it, and the person enrolling is not
necessarily the person who will use it. Worse for a single-admin site: it moves the step into a place with no
audit trail in this repo.

A is better because the enrolment is the admin's own action, on their own account, recorded in our audit log
when the factor is confirmed.

## Recovery when the phone is lost

The failure this design exists to prevent is locking the only admin out of a live site, so recovery is not an
appendix. There is no support desk and nobody to call: every step below is something the owner does himself, on
a laptop, and the first list is what he sets up before the phone is ever lost.

### What to have in place at enrolment (this is what makes 11pm a 60-second problem)

1. **Enrol the factor in an authenticator that syncs to a second device** - a password manager's TOTP field, or
   an authenticator with cloud sync - not a phone-only app. A phone-only factor turns a lost phone into a
   lock-out that needs the project keys to fix.
2. **Enrol a second factor**: a second entry for the same site in that synced authenticator, or the same
   account on the laptop. This is the only recovery layer that needs no privileged access.
3. **Put the Supabase account's recovery codes and the GitHub account's recovery codes in that same synced
   vault**, not on the phone. Both of those accounts can themselves sit behind a TOTP on the same phone, and
   then a dead phone blocks the recovery path too.
4. **Know where the two control panels are**: the Supabase project dashboard, and the Cloudflare Pages project
   for careermonke.com (project `carrier-hound`). The build and the functions deploy from Cloudflare Pages, not
   Netlify. `netlify.toml` and `netlify/` are still in the repo, but they do not serve the live site - a stale
   config file, not the deploy. Confirm that from the terminal you already have before you rely on it:

   ```
   curl -sI https://careermonke.com/api/version | grep -iE '^(server|cf-ray|x-nf-request-id)'
   curl -s -o /dev/null -w '%{http_code}\n' https://careermonke.com/.netlify/functions/ai
   ```

   `server: cloudflare` with a `cf-ray` is Cloudflare Pages; an `x-nf-request-id` would be Netlify. The second
   line answers 404, which is what confirms the Netlify functions are not serving this site either.

### The literal steps, in the order to try them

**Step 1 - a code from the laptop (about 30 seconds).** Open the synced authenticator on the laptop, find the
CareerMonke admin entry, type the six digits into `/admin/mfa`. If the factor was enrolled in a synced
authenticator, that is the whole recovery.

**Step 2 - delete the factor in the Supabase dashboard (about 5 minutes, laptop only).**
1. Open `https://supabase.com/dashboard` and sign in with the account that owns the project (email and
   password; if that account also asks for a code from the dead phone, use its recovery code from the vault).
2. Select the CareerMonke project.
3. Authentication -> Users, and find the admin address.
4. Open that user, scroll to Multi-Factor Authentication, and delete the TOTP factor.
5. Reload `/admin/mfa` and enrol the new phone, confirming with a code from it.
6. Write the time and the reason into the admin audit log by hand: this deletion happens outside the app, so
   the app has no row for it. The Supabase auth log has one.

The same key that does this can read every user row in the project, which is why it is step 2 and not step 1.

**Step 3 - the break-glass environment flag (about 3 minutes, needs deploy access, no second factor at all).**
1. Cloudflare Pages -> the `carrier-hound` project -> Settings -> Environment variables -> Production.
2. Set `ADMIN_REQUIRE_AAL2` to `false`, or delete it.
3. Deployments -> Retry deployment, or push to main, which builds production. The variable is read when a
   deployment is built, so it does not take effect until a new one finishes.
4. Admin access comes back at `aal1`. Fix the factor with step 2, then set the flag back to `true` and
   redeploy.

This is the only path that needs no second factor of any kind, which is exactly why it is the last resort and
why the flag ships OFF. It is also why the flag is an environment value and not a panel switch: while it is
off the guard protects nobody, and turning it off costs deploy access rather than a stolen session.

**Step 4 - a second admin address, when Supabase and Cloudflare are both behind the dead phone (about 10 minutes,
needs repo access only).** If those accounts have their own TOTP on the phone, steps 2 and 3 are blocked too.
The allow-list is a static file in the repo, so: add a second address the owner can reach from the laptop (a
second Google account), deploy it, sign in with Google at that address, land in enrolment-only mode, and enrol
a factor from the laptop's authenticator. That account is then a full admin. Remove the address afterwards in
its own PR, so the allow-list does not quietly grow.

### What must never be a recovery path

A runtime admin switch in the panel, an email-only reset, a "disable 2FA" button, or anything a person holding
a stolen admin session could complete on their own.

### After any recovery

One audit row saying which of the four paths was used, and why. Without it a later review cannot tell a
recovery from an intrusion.

## First deploy: what happens to an admin who has not enrolled

Three options, and only one of them is safe on a single-admin site:

**A. Hard requirement from the first request.** Every admin route and page answers 403 until `aal2`. On a
single-admin site this is the lock-out scenario, deployed by accident, at whatever hour the merge lands. No.

**B. Enrolment-only mode (recommended).** With the flag on, an admin who is authenticated but not `aal2` can
reach exactly one surface: `/admin/mfa`, plus the API call that confirms the factor. Every other admin route
and page answers 403 with a body that says "second factor required" and a link to that page. The panel is
closed to a half-authenticated admin, and the only thing they can do is fix it. This is fail-closed for data
and open only for the path that closes the gap.

**C. Grace window with a deadline.** Full admin access continues until a date, with a banner and an audit row
on every admin action taken without `aal2`, then B starts. Useful if the deadline is far enough out that
nobody is surprised; dangerous if the person who must enrol is the person who is away that week.

B is the default. C only makes sense on top of B, as the thing that decides when B starts, and that date is
the owner's to set. Whatever is chosen, the flag ships OFF, so merging the guard changes nothing until the
owner turns it on, and the first turn-on is the moment to watch.

## What the change would touch

- `src/lib/admin/auth.ts`: read the `aal` claim of the token that already passed `getUser`, and refuse when
  the flag is on and the claim is not `aal2`. Every admin API route inherits it, because they all call this.
- `src/middleware.ts` and `src/app/admin/layout.tsx`: the page-side equivalents, so a page does not render
  before its API calls fail.
- One page, `/admin/mfa`, reachable in the not-yet-enrolled state and nowhere else.
- `docs/admin-mfa.md` and `scripts/test-admin-mfa-posture.ts` in the same PR: the guard test currently
  asserts that nothing reads `aal`, so it has to be updated deliberately, not deleted.
- An audit action for "admin action refused: second factor required" and one for "second factor confirmed".

## Open decisions, and whose they are

1. **Enforce at all?** Sign-in is Google-only, so the real question is whether a Supabase TOTP layer on top of
   a Google account is worth the lock-out risk. It protects against a compromised Google account, and it adds
   a second thing that can be lost. That is the owner's call, not mine.
2. **The enrolment deadline**, if the answer to 1 is yes: the date after which B applies. His to set.
3. **Whether a second factor is mandatory at enrolment.** I would require it, because it is the only recovery
   layer that needs no privileged access.
4. **Who may run the service-role factor reset**, and where that is recorded. Also his.

## What this note does not do

It does not change code, add a flag, or touch the admin gate. It does not claim the current posture is
insecure: the gate is email plus confirmed email plus Google, which is a real gate. It does not decide the
deadline, and it does not assume the answer to question 1 is yes.
