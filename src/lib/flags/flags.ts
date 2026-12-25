/**
 * Feature flag registry (Backend sheet row 48).
 *
 * One list of every env-driven flag the code reads today, with the exact rule each
 * one uses and its default. Every default is "off", which is today's behavior.
 * Nothing here changes how any existing call site reads its flag: call sites keep
 * their own `process.env.NAME === "true"` checks (NEXT_PUBLIC_ names must stay literal
 * so the build can inline them). `isFlagEnabled` gives server code and tests one
 * place that applies the same rule, and `scripts/test-flags-registry.ts` fails if a
 * new `process.env.X === "true"` flag appears in src/ or netlify/ without an entry.
 *
 * Not a flag service: no per-user or percentage rollout, no runtime changes, no
 * dashboard. Changing a flag means changing the host environment and redeploying.
 */

/** "strict_true": only the exact string "true" turns it on (as the call sites do). */
/** "true_trimmed_ci": "true" after trim and lowercase (JOB_FUNCTION_TAXONOMY_STATIC). */
/** "truthy_words": true, 1, yes or on, case-insensitive after trim (AI_GLOBAL_DISABLE). */
/** "strict_one": only the exact string "1" (CM_EXCLUDED_SKILLS_RPC, CM_PREFERRED_SKILLS_RANKING). */
/** "one_or_true": exactly "1" or "true" (the AI streaming flags). */
/** "off_by_explicit_false": on unless the value is explicitly false-y. For behaviour that ships with the deploy. */
export type FlagRule = "strict_true" | "true_trimmed_ci" | "truthy_words" | "strict_one" | "one_or_true" | "off_by_explicit_false";

export interface FlagDefinition {
  envVar: string;
  rule: FlagRule;
  /**
   * Value when the variable is unset. The literal `false`, always. A flag that must ship ON is named in
   * SHIP_ON_FLAGS with its reason; it is never expressed by widening this type, because a type that was `false` for
   * a reason becomes a suggestion the moment it is `boolean`.
   */
  defaultEnabled: false;
  /** Where the flag is read. Public flags are inlined at build time. */
  scope: "server" | "public-build";
  description: string;
}

/**
 * The flags that ship ON, and the instruction behind each one.
 *
 * This is the only way a flag is on when the host says nothing. It is a named list rather than a widened type so a
 * reader can see which flags behave this way and why, and so adding another one is a visible act with a sentence
 * attached to it.
 */
export const SHIP_ON_FLAGS: readonly { envVar: string; reason: string }[] = [
  {
    envVar: "TIER_CONTINUATION_ENABLED",
    // Owner, 13 Dec, on two screenshots of a filtered feed that ended: "khatam nhi hona chyiye ... ek engineering
    // catagory ke jobs jab tak khatam nhi hota he tab tak dikhate raho filters halki halki loose karte hue". The feed
    // must not end; it relaxes one filter at a time instead, and says which one on every row it widens.
    reason: "The feed must never end: it relaxes one filter at a time instead, in the ladder order, marking every widened row (owner, 13 Dec).",
  },
  {
    envVar: "EXPERIENCE_BANDS_ENABLED",
    // Owner, 25 Dec: the corrected years behaviour is the default because the read pair it depends on is being
    // backfilled - 21 of the newest 25 rows stated no years, so a switch left off meant the Experience control
    // rendered, the client sent yearsBands, and both routes ignored it. `0`/`false`/`off`/`no` is the kill switch and
    // needs no deploy, which keeps it a flag rather than a constant.
    reason: "The corrected years-band behaviour is the default because the pair it reads is being backfilled; an explicit false/0/off/no turns it off without a code change (owner, 25 Dec).",
  },
  {
    envVar: "NEXT_PUBLIC_GUEST_DEMO_ENABLED",
    // Owner, 14 Dec: the demo goes live by deploying code, not by editing the Pages env map, because a PATCH there
    // round-trips sixteen secret_text entries that come back empty. Unset = on; "0" is the kill switch.
    reason: "The guest demo is on when nothing is set, so the flip is a reviewed deploy rather than a production config edit; NEXT_PUBLIC_GUEST_DEMO_ENABLED=0 turns it off without a code change (owner, 14 Dec).",
  },
];

const SHIP_ON = new Set(SHIP_ON_FLAGS.map((f) => f.envVar));

/** True when this flag is ON while the host environment says nothing about it. */
export function shipsOn(envVar: string): boolean {
  return SHIP_ON.has(envVar);
}

export const FLAGS: readonly FlagDefinition[] = [
  { envVar: "CM_COUNTRY_EQUALITY_ONLY", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Country search matches the picked country codes plus the reserved XX remote-anywhere sentinel, and nothing else: rows with a null country_code match no country search, and no location text is compared. Turn on only after the country_code backfill has written XX for bare-remote rows and a real code for country-qualified remote. OFF = the historical OR clause, unchanged." },
  { envVar: "DEMO_RATE_LIMIT_REDIS_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "The demo mint counts its rate limit in Redis (one atomic INCR+TTL EVAL) instead of the shared Supabase RPC, which costs about a second on every guest mint (measured 21 Dec 2026: the mint's rl stage 746-1,014ms warm while the rate-limit statement itself runs in 3.45ms). OFF = the shared RPC, unchanged. Turning it on trades a global limit for a per-isolate one while Redis is down, so the flip is the owner's call." },
  { envVar: "RADAR_MISS_BUILD_COOLDOWN_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/radar with no stored aggregate row: one isolate starts at most one full rebuild a minute, other requests get the 503 warming answer at once. OFF = every request starts its own rebuild (today)." },
  { envVar: "NEXT_PUBLIC_CM_GLOBE_DESIGN", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "Radar: /radar mounts the ported Job Globe design in place of the existing globe. OFF = the existing globe, unchanged. Build-time, so flipping it is a host environment change plus a redeploy." },
  { envVar: "NEXT_PUBLIC_AUTORENEW_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "Auto-renew checkout. Uses Razorpay recurring subscriptions and auto-renew lifecycle webhook handling when active." },
  { envVar: "NEXT_PUBLIC_BILLING_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "Payments. Stays off until the owner activates billing." },
  { envVar: "NEXT_PUBLIC_ONBOARDING_FLOW_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "Enables new mobile-first onboarding flow for new users." },
  { envVar: "NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "Rows 12/43: a feed card replaced by a newer detail score revision records the stale revision (scoreRevisionStaleFrom). No screen change." },
  { envVar: "NEXT_PUBLIC_PANEL_SERVER_SCORE_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "#1144 decision: the dashboard WhyMatchPanel shows the server matchScore (as the card and detail do), else the fit score. Same layout and labels." },
  { envVar: "NEXT_PUBLIC_ONBOARDING_STEP2_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    description: "Enables onboarding step 2 profile enrichment (LinkedIn URL and resume upload)." },
  { envVar: "NEXT_PUBLIC_GUEST_DEMO_ENABLED", rule: "off_by_explicit_false", defaultEnabled: false, scope: "public-build",
    description: "Guest demo funnel. Ships ON (owner, 14 Dec: the flip is a code change, not a production config edit - a Pages env PATCH would round-trip 16 secret_text entries that come back empty). With nothing set: the landing CTA opens /demo, and /api/jobs/demo/session and /api/jobs/demo serve the twelve scoped rows the tour shows, unmasked, for fifteen minutes. Set it to 0/false/off/no for a kill switch with no code change: both demo routes answer 404 {error:\"not_found\"} and the CTA goes back to /signup?next=%2Fjobs. One resolution (src/lib/demo/demoFunnelFlag.ts) is read by the landing at build time and by the routes per request, so the CTA can never advertise a demo the API refuses." },
  { envVar: "ALLOW_LOCALHOST_CORS", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Allows localhost origins in the Netlify functions CORS list outside development." },
  { envVar: "PUBLIC_EDGE_CACHE_DISABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Kill switch for the 120s shared edge cache of the public ticker and anonymous stats payloads. true: skip cache reads and writes (every call hits Supabase)." },
  { envVar: "CORPUS_COUNT_CACHE_DISABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Kill switch for the 60s shared cache of the active-jobs corpus count (/api/stats, /api/jobs/top10). true: every read is a miss and every write a no-op, so both routes count on every request exactly as before 21 Dec." },
  { envVar: "NETLIFY_TWIN_RATE_LIMIT_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Route audit #1098 P3: the Next ticker/stats/account-delete rate limits on their Netlify twins. OFF: no limiter call." },
  { envVar: "AI_GLOBAL_DISABLE", rule: "truthy_words", defaultEnabled: false, scope: "server",
    description: "Emergency kill switch for AI routes." },
  { envVar: "__CAREERMONKE_LEGACY_CAP_FAIL_OPEN", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Restores the earlier fail-open behavior in the early-access mailer cap." },
  { envVar: "__CAREERMONKE_LEGACY_DIGEST_SEND_EMPTY", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Restores the earlier behavior of sending an empty digest." },
  { envVar: "SEARCH_STABLE_PAGINATION_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "#1147: stable search sessions (with FEED_SESSION_SECRET) and strict-ISO cursor keys on /api/jobs/search. No UI change." },
  { envVar: "__CAREERMONKE_LEGACY_EARLY_ACCESS", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Restores the earlier early-access behavior." },
  { envVar: "__CAREERMONKE_LEGACY_JOBS_SERVICE", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Restores the earlier jobs service behavior." },
  { envVar: "__CAREERMONKE_LEGACY_RATE_LIMIT", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Restores the earlier rate limit behavior on search and track." },
  { envVar: "NEW_TODAY_FIRST_SEEN_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Row 39: /api/stats adds newToday counted from jobs.first_seen_at (IST day), or an honest not_available state. jobsToday is unchanged. No UI reads it." },
  { envVar: "OCCUPATION_CLASSIFIER_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Rows 24/15: title-only occupation code (taxonomy slugs) in ingestion output (if 20261204f is applied) and in /api/jobs/search rows + occupationFacets. No UI reads it." },
  { envVar: "WORK_AUTH_REQUIREMENTS_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Row 29: stated sponsorship/citizenship/clearance/work-authorisation on the Pro job detail response, and in ingestion if 20261204e is applied. Never used by filters or ranking; no UI reads it." },
  { envVar: "STATS_SHARED_CACHE_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/stats: the anonymous body (jobsToday, updatedAt, newToday) and the verified signed-in aggregate body are cached 45 s in Upstash so repeat visits skip the Supabase counts. Neither body has per-user data. Needs Upstash credentials; without them nothing is cached. OFF = counts run per request, as before." },
  { envVar: "SEARCH_SKIP_VERIFIED_FIRST_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/jobs/search: first pages (and their date-only cursors) of match-sort requests with an unindexed filter (job type, work model, location text, company, source, experience) skip the slow verified-first query and run in date order, then put verified rows first inside the returned window. Same as the existing timeout fallback, without the ~15 s wait. A verified row older than the window is no longer pulled to the top. OFF = verified-first query with the timeout fallback, as before." },
  { envVar: "SEARCH_ID_FIRST_PAGE_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/jobs/search: the plain list query runs in two passes - pass 1 runs the identical filtered/ordered query selecting only id (index-only scan), pass 2 fetches the page's rows by id with the full column list and re-sorts them into the id order. Rows, order, cursor, hasNextPage and count are unchanged. For sparse filter shapes (e.g. country IN + job type + work model over ~489k rows) that would otherwise heap-fetch every candidate and hit the 15 s statement timeout. Never applies to multi-word keyword queries, the excluded-skills/industry RPC paths, stable-pagination session pages, or the eligibility-windowed branch. OFF = single 26-column query, as before." },
  { envVar: "SIGNED_IN_SHARED_CACHE_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Task 10 (#1152): signed-in Free/Pro share cached user-independent search rows per tier; matchScore and every per-user field are recomputed after the read. Needs RANKING_POOL_VERSION and Upstash." },
  { envVar: "LOCK_LOCATION_SALARY_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Owner decision 5 Dec: /api/jobs/search and /api/jobs/recommended withhold location and salary (location \"\", salary \"\", salary_display/salary_original null, comp_masked true) from guests and Free; Pro keeps real values (comp_masked false). OFF = payloads unchanged. Guest shared cache entries are keyed by this state." },
  { envVar: "JOB_FUNCTION_FILTER_V2_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/jobs/search category param: comma-separated multi-select, each token resolved to canonical category values plus title hints (short hints whole-word, so hr no longer matches Three). Adds consulting, strategy-management, electrical-engineering, hardware-embedded, executive-admin, client-success by title phrase. OFF = old single-slug branches." },
  { envVar: "SEARCH_ESTIMATED_COUNT_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/jobs/search: every filtered request takes the PostgREST estimated count instead of an exact count. Below the PostgREST max-rows threshold the count stays exact; above it the total becomes the planner estimate. Page contents are unchanged. OFF = exact count for every filtered request, as before." },
  { envVar: "RECOMMENDED_FILTERED_DB_PAGING", rule: "strict_one", defaultEnabled: false, scope: "server",
    description: "/api/jobs/recommended: with explicit filters the feed is filtered, ordered and paged in the database instead of the ranked pool; with no filters the feed continues past the ranked pool (~265) with DB-paged newest-first rows excluding shown ids. Bypasses guest/shared caches while on (watch DB load). Needs a live check past row 1000 before enabling. OFF = old pool behavior." },
  { envVar: "EXPERIENCE_BANDS_ENABLED", rule: "off_by_explicit_false", defaultEnabled: false, scope: "server",
    description: "/api/jobs/search and /api/jobs/recommended yearsBands param (0-1,1-3,3-5,5-8,8+, multi-select): the row must STATE years and its stated range must overlap a selected band - a job that states no years belongs to no band, which is what the client already does. Needs the service key and the experience columns. Ships ON since 25 Dec 2026 through SHIP_ON_FLAGS, not through this field: the variable was set nowhere and the filter had never run for a reader. An explicit false/0/off/no turns it off and the param is ignored." },
  { envVar: "SALARY_MIN_NORMALIZED_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Min-salary filter in /api/jobs/search and /api/jobs/recommended compares USD-per-year against each row's own currency and period (static FX table). OFF = raw salary_min >= value, as before." },
  { envVar: "BOARD_SELF_HEAL_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Scheduled ingestion: per-board retry with backoff on transient errors, auto-quarantine after N consecutive failed runs, periodic re-probe. State is in ingest_runs.per_source_counts.coverage.board_health. One failing board never stops another." },
  { envVar: "ENABLE_SERVER_TRACING", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Enables manual server and edge distributed tracing spans via Sentry SDK." },
  { envVar: "SUPPLEMENTAL_JOB_FIELDS_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Row 84: adds sourced benefits/why-join/recruiter/easy-apply fields to the Pro job detail response (no UI reads them)." },
  { envVar: "SEARCH_SPONSORSHIP_FILTER_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Task 11: lets /api/jobs/search?excludeSponsorshipNo=true drop jobs whose posting states no visa sponsorship (unstated kept). Needs migration 20261204e (#1150) first." },
  // Read through getRuntimeEnv (Cloudflare env first, then process.env). Registered 5 Dec; call sites unchanged.
  { envVar: "AI_STREAMING_ENABLED", rule: "one_or_true", defaultEnabled: false, scope: "server",
    description: "/api/ai/stream answers 404 unless this is \"1\" or \"true\"." },
  { envVar: "AI_UPSTREAM_STREAMING_ENABLED", rule: "one_or_true", defaultEnabled: false, scope: "server",
    description: "/api/ai/stream asks the provider for a streamed completion and assembles it server-side before sanitizing." },
  { envVar: "SHARED_RANKING_CACHE_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Row 73: shared ranked-list cache on /api/jobs/recommended for signed-in users; needs RANKING_POOL_VERSION and is skipped while either continuation flag is on." },
  // Owner, 13 Dec: the feed relaxes filters one at a time instead of ending, on both job routes. Ships on: an unset
  // or unrecognised value is ON, and only an explicit false turns it off, so the behaviour does not depend on a host
  // env var nobody can read from the worker. Order and labels live in src/lib/jobs/relaxationLadder.ts.
  { envVar: "TIER_CONTINUATION_ENABLED", rule: "off_by_explicit_false", defaultEnabled: false, scope: "server",
    description: "/api/jobs/recommended and /api/jobs/search relax one filter at a time when the strict pool runs short, in the ladder order (salary, date, work model, job type, level, location, category, country), and mark every widened row. OFF (explicit false) = the feed ends at the strict pool, as before." },
  { envVar: "CONTINUATION_POOL_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "/api/jobs/recommended builds a continuation pool when no cached ids exist." },
  { envVar: "RECOMMENDED_PLAIN_POOL_HEDGE", rule: "strict_one", defaultEnabled: false, scope: "server",
    description: "/api/jobs/recommended: after 900ms of an unresolved strict pool on an uncached anonymous first page, start the same plain read the timeout fallback would run. Strict retains priority and the hedge is aborted if strict answers. OFF = try plain only after strict times out. Enable only after a load check." },
  { envVar: "CM_EXCLUDED_SKILLS_RPC", rule: "strict_one", defaultEnabled: false, scope: "server",
    description: "Owner readiness flag: saved excluded skills are filtered via the RPC on search/recommended. Set only after the RPC is applied and cost-checked." },
  { envVar: "JOB_FUNCTION_PILL_FILTER_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    // Surfaced by the constant resolution in this PR, like the two below it: read as
    // `getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, env)` through a constant in jobFunctionFilterV3.ts, so nothing in
    // the script could see it and it was never registered. Its reader is `value === "true"`, which is strict_true.
    description: "/api/jobs/job-functions serves the pill level of the job-function taxonomy, and the feed applies it. OFF = the pill path is not served (404) and the pill filter is ignored." },
  { envVar: "JOB_FUNCTION_TAXONOMY_STATIC", rule: "true_trimmed_ci", defaultEnabled: false, scope: "server",
    // Found by the constant resolution below in this PR: the route reads it as
    // `getRuntimeEnv(JOB_FUNCTION_TAXONOMY_STATIC, env)` through a local constant, so nothing in the script could see
    // it and it was never registered. Its own reader trims and lowercases before comparing to "true", which is why it
    // has a rule of its own rather than strict_true: "TRUE" turns this one on and would not turn strict_true on.
    description: "/api/jobs/job-functions serves the static taxonomy instead of the database read. OFF = the database path." },
  { envVar: "NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", rule: "strict_true", defaultEnabled: false, scope: "public-build",
    // Also surfaced by the constant resolution: read as `process.env[key]` with the name in a local constant.
    description: "Owner gate: saved title/company/date constraints are applied to the personalised feed. Until it is on, the client sends none of them and they are stored and shown as not applied." },
  { envVar: "CM_EXCLUDED_SKILLS_KEYS", rule: "strict_one", defaultEnabled: false, scope: "server",
    // 25 Dec 2026: the search route filters the rows it already fetched and never calls the RPC, so gating its keys on
    // CM_EXCLUDED_SKILLS_RPC made a shipped filter inert while protecting nothing. Its own variable, same rule. Read
    // through the EXCLUDED_SKILLS_KEYS_FLAG constant in src/lib/preferences/advancedFilters.ts, which is why the
    // registry script resolves constant-named reads (see scripts/test-flags-registry.ts).
    description: "Search route: saved excluded skills are applied to the rows already fetched, in memory, with no RPC. OFF = the saved exclusion is silently ignored (no filter, no error card)." },
  { envVar: "CM_PREFERRED_SKILLS_RANKING", rule: "strict_one", defaultEnabled: false, scope: "server",
    description: "Owner decision: saved preferred skills feed ranking (also needs the saved-constraints gate and service key). Global, not per account." },
  { envVar: "PREFERENCE_EXCLUSIONS_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Owner 9 Dec: Preference-sheet exclusions (clearance, citizen-only, IC/manager, staffing agencies) apply as SQL filters on search/recommended. Unknown/unclear rows stay visible." },
  { envVar: "INGEST_AI_ENRICHMENT_ENABLED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Scheduled ingestion: rows the rules left without a category (empty, or the neutral 'other') get one model answer from the Groq key pool, gated on a verbatim quote from the posting. Rows the rules settled are never sent. The row cap, wall-clock budget and key quota all end the pass and leave the rest on rules, and the run summary states the rules-only count. OFF = ingest uses rules only." },
  // Platform kill switches. Default OFF = today's behavior. These five are also the flags an admin can flip at
  // runtime from /admin/flags (public.admin_flag_overrides); see src/lib/flags/flagOverrides.ts.
  { envVar: "PLATFORM_JOBS_API_PAUSED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Public jobs API paused: /api/jobs/search and /api/jobs/recommended answer 503 with a maintenance message. Admin-set at runtime; OFF = normal service." },
  { envVar: "PLATFORM_SIGNUPS_PAUSED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "New signups paused: /api/auth/signup refuses new accounts with 503. Existing accounts keep signing in. Admin-set at runtime; OFF = signups open." },
  { envVar: "PLATFORM_ONBOARDING_PAUSED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Onboarding paused: /api/onboarding refuses submissions with 503 so a half-finished onboarding is retried later. Admin-set at runtime; OFF = onboarding open." },
  { envVar: "PLATFORM_INGEST_PAUSED", rule: "strict_true", defaultEnabled: false, scope: "server",
    description: "Ingestion paused: scripts/ingest.ts exits at the start without fetching. A run already in progress is not stopped. Admin-set at runtime; OFF = ingest runs." },
];

export function getFlagDefinition(envVar: string): FlagDefinition | undefined {
  return FLAGS.find((f) => f.envVar === envVar);
}

/**
 * Applies the registered rule to the given env. Unknown names throw, so a typo
 * cannot silently read as "off". Defaults to reading process.env if omitted.
 */
export function isFlagEnabled(
  envVar: string,
  env: Record<string, string | undefined> = process.env
): boolean {
  const def = getFlagDefinition(envVar);
  if (!def) throw new Error(`Unknown feature flag: ${envVar}`);
  const raw = env[envVar];
  // Unset: the registry default, unless this flag is named in SHIP_ON_FLAGS.
  if (typeof raw !== "string") return def.defaultEnabled || shipsOn(envVar);
  if (def.rule === "strict_true") return raw === "true";
  if (def.rule === "true_trimmed_ci") return raw.trim().toLowerCase() === "true";
  if (def.rule === "strict_one") return raw === "1";
  if (def.rule === "off_by_explicit_false") return !["false", "0", "off", "no"].includes(raw.trim().toLowerCase());
  if (def.rule === "one_or_true") return raw === "1" || raw === "true";
  const v = raw.trim().toLowerCase();
  return v === "true" || v === "1" || v === "yes" || v === "on";
}

/**
 * Returns a complete evaluated boolean snapshot of all registered feature flags.
 */
export function getFeatureFlagsSnapshot(
  env: Record<string, string | undefined> = process.env
): Record<string, boolean> {
  const snapshot: Record<string, boolean> = {};
  for (const flag of FLAGS) {
    snapshot[flag.envVar] = isFlagEnabled(flag.envVar, env);
  }
  return snapshot;
}

/**
 * Lists registered feature flag definitions filtered by scope.
 */
export function getFlagsByScope(scope: "server" | "public-build"): FlagDefinition[] {
  return FLAGS.filter((f) => f.scope === scope);
}

/**
 * Validates whether an environment variable name is a known feature flag.
 */
export function isKnownFeatureFlag(envVar: string): boolean {
  return Boolean(getFlagDefinition(envVar));
}
