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
  - `src/components/shell/AppTopBar.tsx`, `src/components/LandingTopArtifact.tsx`,
    `src/components/CookieNotice.tsx` (guest-only routes: /login, /signup,
    /pricing, /privacy and /privacy-policy). Measured on build 2add0bc: a
    signed-out `/jobs` load prefetched those routes 9 times for about 45 KB,
    6 of them `/login`. In-app navigation keeps its prefetch.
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

> **29 Dec 2026:** `src/components/LandingTopArtifact.tsx` and `src/components/LandingFeaturesSection.tsx` were
> deleted. Nothing imported or rendered either of them; they were the last carriers of the old tailoring copy
> on the site. References to them below are historical - the measurements they record still stand, the files
> do not.
