# CareerMonke Navigation & Browser History Policy

This document establishes the canonical browser history policy (`push` vs `replace`) for all programmatic client-side navigations across `src/app/` and `src/components/`, and records the complete audit of every programmatic navigation site in the codebase.

---

## 1. Policy Rules

| Navigation Category | Required History Operation | Rationale |
| :--- | :--- | :--- |
| **User-initiated view transition** | `router.push(...)` or `<Link href="...">` | Moving to a new page/view where the user naturally expects Browser **Back** to return to the previous view (e.g., landing globe -> `/radar`, locked CTA -> `/login`, subview -> `/jobs`, dismissing modal -> `/`). |
| **In-page master-detail expansion** | `window.history.pushState(...)` + `popstate` | Selecting a job detail drawer (`?id=...`) pushes a reversible history state so Browser **Back** closes the detail pane and restores scroll position. |
| **State-only URL / filter synchronization** | `router.replace(..., { scroll: false })` or `window.history.replaceState(...)` | Syncing search text, filter facets, sort order, tabs, or filter resets updates the URL in-place without polluting Back/Forward history on every click or keystroke. |
| **Auth / permission / feature-flag guards** | `router.replace(...)` | Unauthenticated redirects to `/login?returnTo=...`, non-admin redirects from `/admin`, disabled feature-flag redirects, already-authenticated redirects off `/login` or `/signup`, and cross-tab sign-out sync must replace the invalid entry so Browser **Back** does not trap the user in a redirect loop. |
| **Transient callback & legacy redirect shims** | `router.replace(...)` (or `window.location.replace(...)`) | One-time OAuth/PKCE `/auth/callback` completion and legacy route shims (`/job-detail`, `/job-search/all`, `/jobs/detail`) must be removed from history after forwarding. |
| **Session teardown (sign-out)** | `router.replace("/")` (recommended) | Leaving an authenticated session replaces the current protected entry so Browser **Back** does not return to a stale authenticated route. *(Sites in open-PR-owned files are noted below for follow-up).* |
| **Explicit error recovery back control** | `router.back()` | Explicit "Go Back" UI actions in error states step back cleanly when triggered by the user. |

---

## 2. Complete Audit of `src/app/` and `src/components/`

Audit baseline: `origin/main` (`539c1c8b`). Sites corrected in this PR: **0** (all audited sites in non-open-PR files conform to the policy; five `router.push("/")` sign-out/account-deletion sites reside in files owned by open PRs and are documented as deferred follow-ups).

### 2A. `router.replace(` Sites (25 sites across 18 files)

| File | Line | Trigger / Context | Current Method | Policy Method | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `src/app/admin/layout.tsx` | 31 | Non-admin guard SSR fallback redirect to `/` | `router.replace("/")` | `replace` | Compliant |
| `src/app/admin/layout.tsx` | 45 | Admin auth check error SSR fallback redirect to `/` | `router.replace("/")` | `replace` | Compliant |
| `src/app/auth/accept-terms/page.tsx` | 4 | Google-signup Terms gate: leaving the gate for `/login` (no session, or a failed record) | `router.replace("/login")`, `router.replace(`/login?next=...`)` | `replace` | Compliant - the gate's own exit after acceptance is a document replace (`hardNavigate`) since 18 Dec 2026, because a soft navigation there can be left pending by a stalled network |
| `src/app/auth/callback/page.tsx` | 39 | Transient OAuth/PKCE callback finishing into `destination` | `router.replace(destination)` | `replace` | Compliant |
| `src/app/demo/page.tsx` | 19 | Retired guest demo entry redirects to `/jobs` (owner, 15 Dec); a guest's `/jobs` becomes `/login?returnTo=/jobs` in middleware | `router.replace("/jobs")` | `replace` | Compliant |
| `src/app/dashboard/page.tsx` | 218 | Unauthenticated mount guard on `/dashboard` | `router.replace("/login?returnTo=/dashboard")` | `replace` | Compliant |
| `src/app/job-detail/page.tsx` | 12 | Legacy route redirect shim (`/job-detail` -> `/jobs`) | ``router.replace(`/jobs${search}`)`` | `replace` | Compliant |
| `src/app/job-search/all/page.tsx` | 13 | Legacy route redirect shim (`/job-search/all` -> `/jobs`) | `router.replace(target)` | `replace` | Compliant |
| `src/app/jobs/[id]/interview-pack/InterviewPackClient.tsx` | 38 | Disabled feature-flag mount guard to `/dashboard` | `router.replace("/dashboard")` | `replace` | Compliant |
| `src/app/jobs/[id]/interview-pack/InterviewPackClient.tsx` | 45 | Unauthenticated mount guard to `/login` | ``router.replace(`/login?returnTo=/jobs/${jobId}/interview-pack`)`` | `replace` | Compliant |
| `src/app/jobs/[id]/skill-what-if/SkillWhatIfClient.tsx` | 38 | Disabled feature-flag mount guard to `/dashboard` | `router.replace("/dashboard")` | `replace` | Compliant |
| `src/app/jobs/[id]/skill-what-if/SkillWhatIfClient.tsx` | 45 | Unauthenticated mount guard to `/login` | ``router.replace(`/login?returnTo=/jobs/${jobId}/skill-what-if`)`` | `replace` | Compliant |
| `src/app/jobs/page.tsx` | 598 | Filter/search/tab/sort URL query param sync (`useEffect`) | `router.replace(newUrl, { scroll: false })` | `replace` | Compliant |
| `src/app/jobs/page.tsx` | 1312 | Reset all filters clearing query params in place | `router.replace(newUrl, { scroll: false })` | `replace` | Compliant |
| `src/app/login/page.tsx` | 124 | Already-authenticated auto-redirect off `/login` | `hardNavigate(target)` | `replace (document)` | Compliant - a terminal exit: the reader has signed in and can only wait, so it replaces the document rather than a route a stalled network can leave pending (18 Dec 2026) |
| `src/app/login/page.tsx` | 129 | Successful email/password sign-in hands off to the shared `/auth/callback` routing | `router.replace(`/auth/callback?returnTo=...`)` | `replace` | Compliant |
| `src/app/signup/page.tsx` | 126 | Signup that returns an immediate session hands off to `/auth/callback` | `router.replace(`/auth/callback?returnTo=...`)` | `replace` | Compliant |
| `src/app/auth/reset-password/page.tsx` | 51 | One-time password-reset screen replaced after the new password is saved | `router.replace("/auth/callback?returnTo=%2Fjobs")` | `replace` | Compliant |
| `src/app/onboarding/page.tsx` | 174 | Unauthenticated mount guard on `/onboarding`, in a new document (26 Dec) | `hardNavigate(signInHref)` | `location.replace` | Compliant |
| `src/app/onboarding/page.tsx` | 178 | Completed-account auto-redirect off `/onboarding` to `next` once the resume is ready (22 Dec resume gate) | `router.replace(next)` | `replace` | Compliant |
| `src/app/onboarding/page.tsx` | 189 | Completed-account auto-redirect off `/onboarding` to `next` when the resume is already on record (22 Dec resume gate) | `router.replace(next)` | `replace` | Compliant |
| `src/app/profile/page.tsx` | 73 | Unauthenticated mount guard on `/profile` | `router.replace("/login?returnTo=/profile")` | `replace` | Compliant |
| `src/app/radar/page.tsx` | 49 | Unauthenticated mount guard on `/radar` | `router.replace("/login?returnTo=/radar")` | `replace` | Compliant |
| `src/app/resume/page.tsx` | 130 | Unauthenticated mount guard on `/resume` | `router.replace("/login?returnTo=/resume")` | `replace` | Compliant |
| `src/app/resume/manual/page.tsx` | 13 | Unauthenticated mount guard on `/resume/manual` | `router.replace("/login?returnTo=/resume/manual")` | `replace` | Compliant |
| `src/app/settings/page.tsx` | 64 | Unauthenticated mount guard on `/settings` | `router.replace("/login?returnTo=/settings")` | `replace` | Compliant |
| `src/app/signup/page.tsx` | 90 | Single onboarding-aware, already-authenticated auto-redirect off `/signup` | `router.replace(target)` | `replace` | Compliant |
| `src/components/tracker/TrackerPageInner.tsx` | 161 | Unauthenticated mount guard on `/tracker` | `router.replace(`/login?returnTo=${returnPath}`)` | `replace` | Compliant |
| `src/components/tracker/TrackerPageInner.tsx` | 76 | Owner, 17 Dec 2026: a paywall is replaced by the pricing page, so a reader we know is Free is sent there with the tracker as `next=` | `router.replace(`/pricing?next=${...}`)` | `replace` | Compliant (Back must not return to the page that just decided the reader does not belong on it; the destination rides in `next=`) |

| `src/components/billing/RedirectToPricing.tsx` | 31 | Owner, 29 Dec 2026: the shared Pro exit for `/resume` and `/resume/manual` - a definitive Free answer is sent to the pricing page with the route as `next=`, and an unknown plan serves the page (fail open) | `router.replace(`/pricing?next=${...}`)` | `replace` | Compliant (Back must not return to a page that just decided the reader does not belong on it; one component so the two resume routes cannot diverge) || `src/components/UserMenu.tsx` | 91 | Same-tab sign-out exit away from authenticated view | `hardNavigate("/")` | `replace (document)` | Compliant - terminal exit, 18 Dec 2026 |
| `src/components/shell/LoggedInAppShell.tsx` | 47 | Cross-tab sign-out `storage` listener on protected views | `router.replace("/login")` | `replace` | Compliant |

### 2B. `router.push(` and `router.back(` Sites (22 sites across 11 files)

| File | Line | Trigger / Context | Current Method | Policy Method | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `src/app/jobs/page.tsx` | 1384 | Unauthenticated click on Save Job -> `/signup` | ``router.push(`/signup?next=${encodeURIComponent("/jobs")}`)`` | `push` | Compliant |
| `src/app/jobs/page.tsx` | 1521 | Unauthenticated click on locked action -> `/login` | ``router.push(`/login?returnTo=${encodeURIComponent(currentPath)}`)`` | `push` | Compliant |
| `src/app/login/page.tsx` | 64 | Escape key dismisses `/login` modal route to `/` | `router.push("/")` | `push` | Compliant |
| `src/app/login/page.tsx` | 172 | Backdrop click dismisses `/login` modal route to `/` | `router.push("/")` | `push` | Compliant |
| `src/app/onboarding/page.tsx` | 226 | `handleSkipResume` proceeds to `next` (user may go back) | `router.push(next)` | `push` | Compliant |
| `src/app/onboarding/page.tsx` | 318 | Resume uploaded -> proceeds to `next` (user may go back) | `router.push(next)` | `push` | Compliant |
| `src/app/settings/page.tsx` | 199 | Post-account-deletion sign-out redirect to `/` | `router.push("/")` | `replace` (rec.) | Deferred (open PRs `#533`, `#301`, `#237`) |
| `src/app/settings/page.tsx` | 264 | Settings card Sign Out button redirect to `/` | `router.push("/")` | `replace` (rec.) | Deferred (open PRs `#533`, `#301`, `#237`) |
| `src/app/signup/page.tsx` | 65 | Escape key dismisses `/signup` modal route to `/` | `router.push("/")` | `push` | Compliant |
| `src/app/signup/page.tsx` | 166 | Backdrop click dismisses `/signup` modal route to `/` | `router.push("/")` | `push` | Compliant |
| `src/components/CategorySelectModal.tsx` | 19 | Continue click after category selection -> `/early-access` | `router.push("/early-access")` | `push` | Compliant |
| `src/components/GuideHeader.tsx` | 110 | Top header Sign Out handler redirect to `/` | `router.push("/")` | `replace` (rec.) | Deferred (open PR `#573`) |
| `src/components/JobRadarGlobe.tsx` | 550 | Unauthenticated click on locked radar job -> `/login` | ``router.push(`/login?returnTo=${encodeURIComponent(currentPath)}`)`` | `push` | Compliant |
| `src/components/interview-pack/InterviewPackView.tsx` | 121 | Error state "Go Back" button | `router.back()` | `back` | Compliant |
| `src/components/interview-pack/InterviewPackView.tsx` | 193 | Header back arrow to `/jobs` / selected job | `router.push(...)` | `push` | Compliant |
| `src/components/interview-pack/InterviewPackView.tsx` | 258 | Rail "Back to jobs" action to `/jobs` / selected job | `router.push(...)` | `push` | Compliant |
| `src/components/shell/AppTopBar.tsx` | 71 | Mobile drawer Sign Out handler redirect to `/` | `router.push("/")` | `replace` (rec.) | Deferred (open PR `#573`) |
| `src/components/shell/AppTopBar.tsx` | 266 | Avatar dropdown Sign Out button redirect to `/` | `router.push("/")` | `replace` (rec.) | Deferred (open PR `#573`) |
| `src/components/skill-what-if/SkillWhatIfView.tsx` | 185 | Header back arrow to `/jobs` / selected job | `router.push(...)` | `push` | Compliant |
| `src/components/ui/wireframe-dotted-globe.tsx` | 149 | Mouse click on hero globe -> `/radar` | `router.push("/radar")` | `push` | Compliant |
| `src/components/ui/wireframe-dotted-globe.tsx` | 188 | Touch tap on hero globe -> `/radar` | `router.push("/radar")` | `push` | Compliant |
| `src/components/ui/wireframe-dotted-globe.tsx` | 365 | "Tap for 3D Radar" button -> `/radar` | `router.push("/radar")` | `push` | Compliant |

### 2C. `window.history.*` Sites (4 sites across 2 files)

| File | Line | Trigger / Context | Current Method | Policy Method | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `src/app/jobs/page.tsx` | 1461 | `handleSelectJob` opens detail pane (`?id=...`) with `popstate` sync | `window.history.pushState(...)` | `pushState` | Compliant |
| `src/app/jobs/page.tsx` | 1486 | `handleBackToList` clears `?id`/`?jobId` while restoring scroll position without duplicating `/jobs` in history | `window.history.replaceState(...)` | `replaceState` | Compliant |
| `src/components/JobRadarGlobe.tsx` | 358 | Syncing 4 light radar filters (`country`, `cat`, `remote`, `internship`) to URL | `window.history.replaceState(null, "", newUrl)` | `replaceState` | Compliant |
| `src/components/JobRadarGlobe.tsx` | 372 | `handleResetAllFilters` resetting URL to `/radar` | `window.history.replaceState(null, "", "/radar")` | `replaceState` | Compliant |

| `src/app/start/page.tsx` | 125 | No session on the sign-in branch -> `/login?returnTo=<the reader's own next>` | `router.replace(`/login?returnTo=${...}`)` | `replace` | Compliant (carries the destination) |
| `src/app/start/page.tsx` | 137 | The status read failed and the destination is Jobs -> the feed, whose own gate decides, because the chooser is not shown on the Jobs path (owner, 18 Dec 2026) | `router.replace(returnTo)` | `replace` | Compliant (carries the destination) |
| `src/app/start/page.tsx` | 146 | Interrupted deletion -> the settings state that explains it | `router.replace("/settings?tab=privacy&state=deletion_pending")` | `replace` | Compliant |
| `src/app/start/page.tsx` | 152 | Signup already finished -> the feed | `router.replace("/jobs")` | `replace` | Compliant |
| `src/app/start/page.tsx` | 218 | Signup started and already paid -> onboarding, carrying the reader's own destination | `router.replace(withOnboardingStep(returnTo))` | `replace` | Compliant (destination composed by `src/lib/navigation/nextChain.ts`, pinned below) |
| `src/app/start/page.tsx` | 230 | Signup started, not yet paid, just signed up -> the category step, carrying the feed, or payment and onboarding for another destination (row 178) | `router.replace(freshSignupHref(returnTo))` | `replace` | Compliant (destination composed by `src/lib/navigation/nextChain.ts`, pinned below) |
| `src/app/start/page.tsx` | 206 | Signed-in reader whose funnel is settled and whose destination is Jobs -> the feed, without the sign-up / view-demo chooser (owner, 18 Dec 2026) | `router.replace(returnTo)` | `replace` | Compliant (carries the destination) |

On 19 Dec 2026 the two funnel navigations above stopped composing their destination inline. Each hop used to wrap the
previous one by hand, so a destination that already carried the step was wrapped again and the chain grew a level per
pass (owner, live walk on a brand-new account:
`/pricing?next=%2Fonboarding%3Fnext%3D%252Fonboarding%253Fnext%3D%25252Fjobs`). They now call
`withOnboardingStep` and `signupFunnelHref` from `src/lib/navigation/nextChain.ts`, which compose the same chain once.
The two call sites are still reviewed as two navigation sites - the scanner follows the pass-through `go()` helper - but
a helper call is where a destination could hide, so the helper file is pinned as well:

### 2C. Navigation helpers the allowlist delegates to

| File | Function | Destination it produces, in order | Pinned by |
| :--- | :--- | :--- | :--- |
| `src/lib/navigation/nextChain.ts` | `withOnboardingStep(destination)` | `/onboarding?next=<destination>`, unless the destination already starts with `/onboarding` | `NAVIGATION_HELPER_POLICY` |
| `src/lib/navigation/nextChain.ts` | `withPricingStep(destination)` | `/pricing?next=<destination>`, unless the destination already starts with `/pricing` | `NAVIGATION_HELPER_POLICY` |
| `src/lib/navigation/nextChain.ts` | `signupFunnelHref(destination)` | payment outside, onboarding inside, then the destination - `withPricingStep(withOnboardingStep(destination))` | `NAVIGATION_HELPER_POLICY` |
| `src/lib/navigation/nextChain.ts` | `freshSignupHref(destination)` | the category step, then the feed for a Jobs destination or `signupFunnelHref` for any other; `/pricing` stays as it is | `NAVIGATION_HELPER_POLICY` |

The order is the part that matters: swapping the two calls in `signupFunnelHref` still compiles, still returns a
plausible URL, and sends a paying reader to onboarding before payment. A set of snippets would accept that swap, so each
function's body is checked as a sequence, and the idempotence guard (`pathOf(safe) === "/onboarding"`) has to come
before the wrap that adds the step. Adding a fourth return path to the funnel is now an edit to a file the policy
inspects, rather than a change no call site would show.

Three navigations left this file on 18 Dec 2026, and the count above went down with them rather than the guard being
loosened. The deadline's fallback and the loop guard's login door no longer navigate at all: the page renders a screen
with a Continue and a Sign in again, because a soft navigation on a stalled network does not fail and does not time
out - it leaves the reader on the page they were on (measured: no `$pageleave`, no `$pageview`, no new document for
seven minutes). The two Jobs branches that leave a client which is already misbehaving - the plan-read timeout and the
catch - now replace the document through `hardNavigate` (`src/lib/navigation/hardNavigate.ts`, lines 177 and 217
here), which is a `window.location.replace` and is recorded in 2D.

### 2D. Appendix: Direct `window.location.*` Navigations (Informational)

| File | Line | Trigger / Context | Current Method | Policy Alignment |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/admin/layout.tsx` | 29 | Non-admin guard hard redirect to `/` in browser | `window.location.replace("/")` | Compliant (`replace`) |
| `src/app/admin/layout.tsx` | 43 | Admin auth error fallback hard redirect to `/` | `window.location.replace("/")` | Compliant (`replace`) |
| `src/app/jobs/detail/page.tsx` | 8 | Legacy `/jobs/detail` route redirect shim -> `/jobs` | ``window.location.replace(`/jobs${...}`)`` | Compliant (`replace`) |
| `src/components/JobRadarGlobe.tsx` | 498 | 401 session check inside drawer Pro unlock -> `/login` | `window.location.assign(...)` | Compliant (`assign` / auth boundary) |
| `src/components/billing/ProUpgradeScreen.tsx` | 33 | Sign out on Pro upgrade wall -> `/` | `window.location.href = "/"` | Full reload to reset session state |
| `src/components/profile/MobileProfileSources.tsx` | 76 | LinkedIn save with no session redirects to `/login?returnTo=/profile` | `router.replace("/login?returnTo=/profile")` | `replace` | Compliant |
| `src/components/profile/MobileProfileSources.tsx` | 86 | Same redirect from the mobile sources sheet | `router.replace("/login?returnTo=/profile")` | `replace` | Compliant |
| `src/components/jobs/JobAiToolsPanel.tsx` | 99 | User clicks Tailor without resume -> `/resume` | `window.location.href = decision.destination \|\| "/resume"` | View transition |
| `src/lib/navigation/hardNavigate.ts` | 15 | The one place a stalled client leaves a screen: the /start deadline's screen (both buttons) and the two Jobs branches that run after a read failed or timed out | `window.location.replace(url)` | Compliant (`replace`, and the caller chooses the document) |

---

## 3. Automated Enforcement

`scripts/test-navigation-history.ts` (registered in `scripts/suite-runner.ts` and `scripts/lib/test-guard.cjs`) statically scans `src/app/` and `src/components/` for `router.replace(` calls. Any new or unapproved `router.replace(` not listed in the documented, individually justified allowlist fails the test so history-destroying regressions cannot be introduced silently.
