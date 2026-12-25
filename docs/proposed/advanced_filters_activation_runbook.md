# Advanced filters: owner activation runbook (STAGING, NOT APPLIED)

Everything here is OFF by default. Nothing below is authorized yet. The owner runs each step by hand and records it.

## SQL staging
- `docs/proposed/executable/20261126b_advanced_preferences_slice1.sql` and `20261126c_advanced_skill_filter_rpc.sql` are staging copies. They are NOT in `supabase/migrations`, so no tool that applies that folder can run them.
- The `*.READONLY.sql` files next to them are the read-only pre-checks. Run those first.
- The owner reviews the executable SQL, applies it by hand, and records when and how.

## Activation order (each step needs the owner's explicit go)
1. Apply 20261126b, then 20261126c. Check privileges (service_role only for the RPC) and run a preview EXPLAIN on real data.
2. Turn the skills exclusion on with **two** settings, and know which one actually gates it:
   - `CM_EXCLUDED_SKILLS_KEYS=1` - the switch that decides whether saved excluded skills are filtered on `/api/jobs/search`. That route filters the rows it has already fetched, in memory, and never calls `jobs_without_excluded_skills`, so its keys have their own variable. While it is unset the saved exclusion is silently ignored: no filter and no error card.
   - `SUPABASE_SERVICE_ROLE_KEY` - the service key. The search route's gate is `hasServiceKey && CM_EXCLUDED_SKILLS_KEYS`, so with the variable on and the key missing the filter is still inert.

   Both, after step 1 passes. `CM_EXCLUDED_SKILLS_RPC` does **not** gate the search route's exclusion at all: it is the owner readiness flag for the `jobs_without_excluded_skills` RPC, which is a different path - no serving route calls that RPC today, the search route filters in memory (`grep jobs_without_excluded_skills src/app/api`). Setting it changes nothing for the in-memory filter, and leaving it unset does not turn the filter off. Both variables use the same rule (only the exact string `1`) and both are registered in `src/lib/flags/flags.ts`. `PREFERENCE_EXCLUSIONS_ENABLED` is a different flag, for the four preference exclusions (cleared/citizen-only jobs, IC vs manager titles, staffing agencies, work authorization), and it does not gate skills.
3. MANDATORY before turning CM_PREFERRED_SKILLS_RANKING or the saved-constraints gate ON: bump MATCH_SCORE_VERSION in the same release, so every browser drops its old cached scores. Then verify a real refetch: load the feed after deploy and confirm cards show freshly computed scores, not cached ones. Showing stale numbers is not an accepted option.
4. Only then flip the flag. Check GET /api/jobs/capabilities reports the expected values.
5. Rollback: set the flags OFF. Bump the version again if scores were shown while ON.

## What the drawer actually sends for years (25 Dec 2026)

The Experience control sends two params: `experience` (for example `3-5 Years`) **and** the bands derived from it, `yearsBands=3-5` - `src/lib/jobs/service.ts` derives the second from the first before the request goes out. The server reads only `yearsBands`; `experience` reaches no clause on either route. So if the drawer is ever changed to send `experience` alone, the years filter silently stops filtering and nothing errors - the same failure class as a band token being dropped on the way to the query.

## When a filter's column pair is repointed (25 Dec 2026)

The years filter reads `jobs.experience_years_min` / `experience_years_max`, not `min_experience_years` / `max_experience_years` - the older pair is NULL on every active row. Repointing a clause to a new pair leaves three kinds of thing behind, and all three of them keep passing on their own:

- a **test fixture** that states its values on the old columns: every row then reads as "states nothing", and the null arm - which keeps unstated rows on purpose - admits all of them, so a filter that should exclude looks like it does nothing;
- a **SQL allow-list** that names the old columns (the capture path's `feed_filter_sql`): a filter on the new pair raises `filter_column` and the filter is refused outright, not degraded;
- a **client mirror** that reads the old names, so the two layers disagree about which rows state years.

So after a repoint, grep the old names across `src/`, `scripts/` and any capture SQL, and treat every hit as either a fix or a line recording why it stays. A fixture that still describes the old columns keeps passing, which is why none of these announce themselves.

## After applying a patch from another lane (25 Dec 2026)

`git am` succeeding proves the patch applied; it does not prove the file matches the patch. Extract the patch's own `+` lines and diff them against the committed file, and do it before pushing. Three times in one evening a patch applied cleanly, carried the right patch-id and the right `From` line, and left one line in the file at its older version - a null guard, a fixture field, a select entry. The push reported success every time, and the branch was one line short of what was reviewed.
