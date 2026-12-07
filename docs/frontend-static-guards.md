# Frontend static guards (rows: Concurrent features, PWA, Keyboard, focus-visible, Landmarks, Timezone-safe dates)

Status: tests and docs only. Nothing here changes what users see. Every row below stays PARTIAL; this file says what
is now guarded and what is not. The guard is `scripts/test-fe-static-guards.ts` (offline, in the suite runner). It
reads source text. It does not run a browser, so it proves nothing about real focus order, real screen-reader
output or install behavior.

## Concurrent features (`startTransition`, Suspense)

Usage found in `src` by the guard (it fails if this table and the code disagree):

| File | API | What it wraps |
| --- | --- | --- |
| `src/app/jobs/page.tsx` | startTransition | the jobs search state update, so typing stays responsive while the list re-renders |

`<Suspense>` boundaries exist in `src/app/admin/users/detail/page.tsx`, `src/app/job-detail/page.tsx`,
`src/app/jobs/page.tsx`, `src/app/layout.tsx`, `src/app/onboarding/page.tsx` and `src/app/settings/page.tsx`.
Not covered: other heavy list re-renders (saved jobs, tracker) do not use transitions. Adding one changes render
timing, so it needs a measured reason and is a separate decision.

## PWA (manifest and install)

Guarded: the manifest has name, short_name, start_url, scope, display, colors; start_url sits inside scope; display
is installable; each icon file exists and is a PNG of its declared size; a 192x192 and a 512x512 icon are declared;
the service worker precaches `/offline.html` (which exists) and mentions that API and Supabase are never cached; the
root layout links the manifest. Not covered: a custom install prompt (not built), Lighthouse PWA score, offline
behavior in a real browser, maskable icons (the icons declare purpose "any" only).

## Keyboard navigation

Guarded: no positive `tabIndex` anywhere. Ratchet: a `div` or `span` with `onClick` and a `role` but no keyboard
handler and no `tabIndex` is a keyboard gap. There are 6 today; the guard fails if the count rises. They are not
fixed here because fixing them edits interactive components. Not covered: the real tab path through the app, focus
traps in dialogs and menus (Radix primitives are assumed keyboard-safe, not re-verified). `scripts/audit-static-a11y.ts`
still covers alt text, labels and button names.

## Visible focus (`:focus-visible`)

Guarded: `globals.css` keeps a global `:focus-visible` rule for links, buttons, inputs and selects. Ratchet: a
`className` with `outline-none` and no `focus:` or `focus-visible:` ring, outline, border or shadow. There is 1 today
(the `FirstJobsWelcome` dialog container, which is a programmatic focus target, not a control). Not covered: contrast
of the rings, and per-component checks in a real browser.

## Semantic landmarks

Guarded: at least 15 files declare a `<main>`, the root layout does not add a second one, and the number of files
with more than one `<main>` in source does not rise above 2 (`src/components/worldwide/WorldwideClient.tsx` and
`src/app/page.tsx`; these are alternate branches of one render, not reviewed in a browser). Not covered: that each
rendered page has exactly one `<main>`, and the header, nav and footer landmark audit (the guard only counts them).

## Timezone-safe date display

Relative labels ("5h ago", "Yesterday") are computed from epoch milliseconds, so the same instant gives the same label
whatever offset its string uses. `src/lib/jobs/__tests__/formatPostedDateTimezone.test.ts` pins that, including across
a daylight-saving change.
Finding, not changed here: `formatPostedDate` (`src/lib/jobs/formatPostedDate.ts`) runs in the jobs API routes, on the
server, and for jobs older than 30 days returns a short date from `toLocaleDateString(undefined, ...)`. That date is
formatted in the server's locale and time zone, not the reader's, so it can differ from the reader's local date by
one day near midnight UTC. Fixing it changes the label users see, so it needs the owner's OK. `formatRelativeTime` in
`src/components/jobs/JobDetailView.tsx` and `src/components/LandingJobsTickerStrip.tsx` run in the browser and use
epoch math only. Second finding, also not changed: an unparseable date string (not empty, not null) makes
`formatPostedDate` return the text "Invalid Date" instead of "Recently", because the invalid date reaches
`toLocaleDateString`; the test pins today's value. See also `docs/timezone-audit.md`.
