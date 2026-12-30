# Capturing a real component without a session

Written after two UI cards in one night could not be captured: the code lane's box had no working `node_modules`, and this
repo's `/jobs` cannot be signed in locally - there is no local session, and a local build should not be pointed at the
production Supabase project to manufacture one.

The technique below renders the **real components, with the props the page passes them, in the app's own Tailwind**, and
measures layout instead of eyeballing it. It does not render the full page: no nav rail, no session, a fixture feed. Say
that on the card, in the comment that carries the captures, so nobody reads them as more than they are.

## The recipe

1. **A scratch route under `src/app/<name>/page.tsx`.** The name must not start with `_` - the App Router treats
   underscore folders as private and returns 404 for them, which looks exactly like a broken build.
2. **`.env.local`** with `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` set to anything (the client throws
   at import time without them). Nothing is called: the requests are aborted below.
3. **Run dev with `CF_PAGES=1`.** `next.config.mjs` sets `output: "export"` unless that (or `NEXT_ON_PAGES`/`VERCEL`) is
   set, and `output: "export"` refuses middleware, which 404s every route.
4. **Mount the component with the real props**, in a client component, with a fixture list below it when the claim is
   "nothing below moved".
5. **Puppeteer, with request interception.** `puppeteer-core` is already a dependency and `/usr/bin/google-chrome` is
   present. Abort `/api/*` and the dummy Supabase host: without that the dev server stops to compile route handlers, the
   next navigation gets `ERR_CONNECTION_REFUSED`, and it reads as a crash rather than a compile.
6. **One bash call for the whole run.** A dev server started in one call is killed when that call returns. Start it,
   poll `/your-route` until 200, run the script, let the call end.
7. **Measure, do not just look.** For "the placement does not push the feed", read
   `document.querySelector('#results-anchor').getBoundingClientRect().top` with the surface closed and with it open and
   put both numbers on the card. For a text line, read `fontSize`, `color`, the box and whether it is inside the viewport.
8. **Deliver the images without costing a CI run.** Push them to a branch of your own with **no PR** - `ci.yml` runs on
   `push: [main]` and `pull_request` only - and reference them in the comment by
   `https://raw.githubusercontent.com/ORM-git/Carrier-hound/<sha>/<path>.png`. Committing them to the card's own branch
   moves the head, which re-runs the whole suite and invalidates the verdict you were about to ask for.

## First, confirm it is the component the route mounts

A harness proves a component renders. It says nothing about whether that component is the one the page uses at the width
you are capturing, and the names do not tell you: `MobileFilterSheet` sounds like the phone sheet and is not - `/jobs`
renders `PhoneVideoFilters` when `mobileFiltersOpen && isPhone` (`page.tsx:5311`), so a line added to `MobileFilterSheet`
and captured in a harness looked right and was invisible on every phone.

Before capturing, grep the page for the conditional and read the branch it takes at that width:

```
rg -n "MobileFilterSheet|PhoneVideoFilters" src/app/jobs/page.tsx
```

Capture the component the branch actually mounts, and say in the card which branch you read. If the route's own
component cannot be mounted without a session, the honest evidence is the diff plus a capture on the live build after
deploy - not a harness picture of a sibling component.

## A watermark cannot close an in-flight straggler

Worth writing next to the slice harness, because it looks like the same fix and is not. When a test module keeps a
recorder (`puts`, a stats object) that every cell shares, a `since = recorder.length` watermark in `beforeEach` excludes
anything that had **already landed** when the cell started. It cannot exclude a write that was **still in flight**: that
one arrives mid-cell, under its own key, and a cell asserting "exactly one write" counts it.

Measured on CI: two pool writes in one cell, one carrying `excludedSkills=["TypeScript"]:c3b719ea` and one carrying
`::31c877f1::0:1:plain` - different keys, so a different request finishing late, not a duplicate.

The answer is not a wider watermark. **An assertion on a module-level recorder should name the key it owns** and count
only that: the question is "did *this* request write", which is per-key, and a duplicate under the same key is still a
defect worth failing on.

## What it does not prove

The popover in place on the real page, with the real nav and a real feed, at the real scroll position. When that matters,
the check is on the deployed build, signed in, after merge - and the card should say so rather than imply the local
capture covered it.
