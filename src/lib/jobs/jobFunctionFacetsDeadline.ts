/**
 * How long the job-function facets read may take before the route answers on its own terms.
 *
 * It lives here rather than in the route file because a Next.js `route.ts` may only export the route's own
 * fields: `export const FACETS_DEADLINE_MS` in `src/app/api/jobs/job-functions/route.ts` failed the production
 * build on 22 Dec with "FACETS_DEADLINE_MS is not a valid Route export field". The route and its test both read
 * it from here, so the test still proves the value the route uses.
 *
 * Measured live 22 Dec, production: the RPC took 7.8-15.3s, and at 15.3s the platform answered 503 for it, which
 * is the ceiling and not ours. So the bound sits UNDER that ceiling rather than close to the reader's patience: a
 * read that beats 12s succeeds and fills the cache (the next reader in the colo is instant), and a read that would
 * have died at the ceiling instead answers `timeout` with Retry-After, which the sheet can act on.
 *
 * Deliberately not a few seconds. A bound shorter than the read itself would time out every cold read, so the cache
 * would never fill and the tree would never render for anyone - the defect this change exists to fix, wearing a
 * different hat. The real cost fix is the RPC's own scan, which is the DB lane's.
 */
export const FACETS_DEADLINE_MS = 12000;
