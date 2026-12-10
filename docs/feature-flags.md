# Feature flags (Backend sheet row: Feature Flags)

The flags are plain environment variables. `src/lib/flags/flags.ts` lists every one the code reads, the exact rule it
uses, and its default (all off, which is today's behavior). `scripts/test-flags-registry.ts` fails if a new
`process.env.NAME === "true"` flag appears in `src/` or `netlify/` without an entry, or if an entry is no longer used.

| Variable | Rule | Scope |
| --- | --- | --- |
| `NEXT_PUBLIC_BILLING_ENABLED` | exact `true` | public, inlined at build. Defaults to `true` for launch scope (prepaid one-time checkout active) |
| `NEXT_PUBLIC_AUTORENEW_ENABLED` | exact `true` | public, inlined at build. Defaults to `false` for launch scope (auto-renew mandates disabled) |
| `ALLOW_LOCALHOST_CORS` | exact `true` | server |
| `AI_GLOBAL_DISABLE` | `true`, `1`, `yes` or `on` | server, emergency kill switch for AI routes |
| `__CAREERMONKE_LEGACY_*` (six names, see the registry) | exact `true` | server, restores earlier behavior |

## How to change a flag

Set or remove the variable in the host environment (Cloudflare Pages or Netlify) and redeploy. `NEXT_PUBLIC_` flags are
read at build time, so they need a new build. Do not put a secret value in a flag.

## Adding a flag

1. Add an entry to `FLAGS` in `src/lib/flags/flags.ts` with a default of off.
2. Read it where needed. Public (`NEXT_PUBLIC_`) flags must keep the literal `process.env.NAME` form so the build can
   inline them. Server code may call `isFlagEnabled(name, env)`.
3. Run `npx tsx scripts/test-flags-registry.ts`.

## Runtime overrides (admin)

Five switches can be changed from `/admin/flags` without a redeploy, stored in `public.admin_flag_overrides`:

| Flag | Effect while on |
| --- | --- |
| `PLATFORM_JOBS_API_PAUSED` | `/api/jobs/search` and `/api/jobs/recommended` answer 503 with a maintenance message |
| `PLATFORM_SIGNUPS_PAUSED` | `/api/auth/signup` refuses new accounts (existing accounts keep signing in) |
| `PLATFORM_ONBOARDING_PAUSED` | `/api/onboarding` refuses submissions, so a half-finished onboarding is retried later |
| `PLATFORM_INGEST_PAUSED` | the scheduled ingest run exits at the start; a run already in progress is not stopped |
| `PUBLIC_EDGE_CACHE_DISABLED` | the public ticker and anonymous stats skip the shared edge cache |

How it works (`src/lib/flags/flagOverrides.ts`):

- The environment value is a one-way ceiling, and only flags on the code allowlist (`RUNTIME_FLAGS`) follow a row. A
  row for any other name is ignored, so a build-time or unreviewed flag can never be flipped from the panel.
- Environment `true` is a hard kill: no row can cancel it. With environment `false`, a row can pause or unpause the
  switch, and deleting the row returns it to the environment value (off).
- Reads are cached 30s per server instance with an 800ms ceiling, so a slow database never slows a job request.
- Every failure is fail-open: table missing, network error, timeout or a bad row means no override, and the switch
  behaves exactly as its environment value says (today's behavior).
- Writes are audit-first and fail-closed: the admin API writes the audit row first and refuses the change if that
  fails. Switching a platform switch on requires a reason. Turning it off or clearing it does not.
- The API refuses a row that could never take effect (value false while the environment sets the switch on), so the
  page never shows a state the routes do not act on.
- The migration is `20261210a_admin_flag_overrides.sql` and is not applied by the app; until it is, the page says so
  and every switch stays on its environment value.

A new flag becomes runtime-controllable only by adding it to `RUNTIME_FLAGS` and reading it through
`runtimeFlagOn(flag)` at its call site. `NEXT_PUBLIC_*` flags are inlined at build time and can never be overridden
here.

## What this is not

- No flag service: no per-user or percentage rollout, no scheduling, no gradual rollout. Everything is global.
- Most flags still need a redeploy. Only the five switches above are runtime-controllable, and each one is wired
  individually.
- `docs/edge-kv.md` describes a possible later runtime store (owner decision, not set up).
