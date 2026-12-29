# Paid `/jobs` gate policy: fail open, and make the failure loud

**Status:** policy recorded, not yet implemented. There is no runtime change behind this document yet.

**Why it lives here.** The policy was written on a pull request that carried no files, which made it an artifact
nobody could merge and nobody would find again. It is written down here instead, so the decision survives the card
being closed.

## The decision

Fail open, and make the failure loud.

The owner's standing instruction is to keep the feed available when a dependency fails. A timeout or a failed read
does not establish that a reader has failed to complete setup. Blocking the hottest route would turn a Supabase
incident into a feed outage for paying readers, and could also interrupt the Free demo.

Fail-open means an incomplete account can get through during a fault. That exception has to be visible to operators,
or the policy quietly becomes "no gate at all" the first time something breaks at 2am.

## The two conditions that make it honest

Fail-open is only defensible with both of these. Without them it is not a policy, it is an outage nobody noticed.

1. **Alert on every occurrence.** Every fail-open path raises an operational alert. A silent fail-open is
   indistinguishable from a gate that does not work.
2. **Distinguish "read failed" from "not paid".** A failed read serves the page; a definitive "this account has not
   paid" still gates. The two must never collapse into one code path, because the whole exception rests on the
   difference between not knowing and knowing.

## Acceptance, as the code lane wrote it

- Enforce confirmed paid gaps server-side. Missing live preferences with roles goes to preferences first. Missing
  usable resume goes to upload. A confirmed resume alone cannot stand in for preferences.
- A failed entitlement, preferences or resume read, missing service configuration, or middleware deadline serves the
  page. Never cache a failed read as a verified pass.
- Report each fail-open path with the failing check and reason in operational telemetry. Distinguish timeouts,
  configuration failures and database errors. Do not log session tokens, resume content or raw URLs. Reporting
  failure cannot block the page.
- Preserve the five-job demo. Avoid duplicate reads on `/jobs`. Test known gaps, unknown states, stale cookies,
  timeouts, reporting and the Free path.

## What this document does not cover

Checkout return and onboarding - confirmed purchases and promo grants opening the preferences step, and the role and
preference requirement before resume upload - are a separate change, tracked on its own card.

## Provenance

The decision, the reasoning and the acceptance list above are the code lane's, taken verbatim from the pull request
that first recorded them, which was closed unmerged because it contained no files. The two conditions under "make it
honest" are the main agent's framing of the same requirement.

## What a real preview environment would need - not built

**Status: not built. This is a definition of work nobody has agreed to do, not a plan that exists.**

Written by the code lane in its own words, when it declined to walk four flows it could not run rather than claim a
verification it had not done.

1. A target that actually executes server code and middleware - a Cloudflare preview deploy of the branch, or
   `next start` on a box with more than one core. The Netlify static export cannot host them, and a branch with a
   server layout does not even build there.
2. Env: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, plus Razorpay
   **test mode** key id, key secret and webhook secret.
3. A test Supabase project carrying `profiles`, `user_preferences`, `onboarding_resume_profiles` and `profiles.plan`,
   seeded with three accounts: unpaid with no preferences and no resume; paid with no preferences and no resume; and
   promo-granted, where the plan is set by a grant rather than by a payment row.
4. Somewhere for the resume upload to land, since the step-2 walk needs a real readable resume.
