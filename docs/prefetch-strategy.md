# Route prefetch & preload strategy (row 26)

Deliberate strategy (engineering decision, open to owner review):

- **Default Next `<Link>` viewport prefetch stays ON** for in-app navigation.
  This is the framework default and requires no code.
- **Curated opt-outs (`prefetch={false}`)** guard against prefetch storms on
  expensive routes — a dashboard listing dozens of job cards would otherwise
  fire one route/data prefetch per visible card link into the jobs API:
  - `src/app/dashboard/page.tsx` (job list links)
  - `src/components/GuideHeader.tsx` (primary nav: /jobs, /resume,
    /applications, /remote, /pricing)
  - `src/components/UserMenu.tsx`
  - `src/components/Footer.tsx` (landing-owned; many low-value public links)
- **Font preloading**: bundled Inter Latin WOFF2 in the root layout, with an explicit same-origin font preload (`crossOrigin="anonymous"`), imported local CSS, and the same font variable/fallback metrics. Home also preloads its two Jakarta subsets. No build-time Google font fetch.
- **Preconnect**: browser-fetch third-party origins are preconnected in the
  root layout head. The current list is exactly one origin — unavatar.io
  (company-logo avatars on public pages). Every other third-party origin in
  the codebase is either server-to-server (Supabase, Razorpay, Google APIs)
  or an outbound `<a href>` (social, job boards), where preconnect does
  nothing.

`scripts/test-prefetch-strategy.ts` (CI) pins this strategy: no new
`prefetch={false}` outside the curated allowlist, every curated client-fetch
origin preconnected, local Inter CSS, class, valid WOFF2 and preload stay wired (including negative controls for missing hints).

## 12 Dec: the app shell's links stop prefetching on sight

Measured on the live build (49b25d9c), `/jobs` signed out: the page prefetched **eight** RSC routes in its first
two seconds - five `/login?returnTo=...` from the icon rail, plus `/privacy`, `/pricing` and `/signup` from the top
bar and footer - at roughly 4.7 KiB each, while the feed request itself did not start until 5.76 s and the first job
card did not paint until 8.28 s. The prefetches compete for the same connections the feed needs.

`src/components/shell/AppIconRail.tsx` and `src/components/shell/AppTopBar.tsx` are now in the opt-out allowlist
above for that reason: their links set `prefetch={false}`. Navigation itself is unchanged - the route is fetched on
click, as it already was for every link the allowlist covered before this.
