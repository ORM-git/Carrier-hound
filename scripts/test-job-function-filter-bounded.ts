/**
 * The bounded job-function relation, and this is what says so.
 *
 * Why it exists: `jobs_matching_job_function_filter` returned `SETOF public.jobs` with `SELECT j.*`, no ORDER BY and no
 * LIMIT, and `SET search_path TO ''` keeps Postgres from inlining it - so the route's ORDER BY and LIMIT/RANGE were
 * evaluated on the function's whole output. Measured live on build 9b4f5c9af45c (26 Dec 2026):
 *
 *   jobFunctionPill=Backend Engineer   page 1   2.970s wall, db 2,540ms
 *   jobFunctionPill=Backend Engineer   page 2   3.994s wall, db 3,651ms
 *   jobFunctionSection=Backend Engineering      0.660s wall, db   304ms   (direct-predicate path)
 *
 * 8.4x for the same 26 rows. The failure this file guards is the page silently becoming unbounded again - by the
 * migration losing its LIMIT, by the route stopping passing the page, or by the keyset being dropped so every page
 * after the first repeats the first. None of those breaks a single-row read, which is why a cell has to say it.
 *
 * Offline only: no database, no network.
 * Run: npx tsx scripts/test-job-function-filter-bounded.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { keysetAfterFilter } from "../src/lib/pagination/cursor";
import { shouldSkipVerifiedFirst } from "../src/lib/jobs/skipVerifiedFirst";

const here = path.dirname(fileURLToPath(import.meta.url));
let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail === undefined ? "" : `\n    ${typeof detail === "string" ? detail : JSON.stringify(detail)}`}`);
}

const migrationPath = path.join(here, "..", "supabase", "migrations", "20261226a_job_function_filter_rpc_bounded.sql");
const sql = fs.readFileSync(migrationPath, "utf8");
const route = fs.readFileSync(path.join(here, "..", "src", "app", "api", "jobs", "search", "route.ts"), "utf8");

// ---------------------------------------------------------------------------------------------------------------
// The SQL: the old signature is dropped (a CREATE OR REPLACE cannot change an argument list), the page is bounded,
// and the order is the feed's own.
// ---------------------------------------------------------------------------------------------------------------

check(
  "the old three-argument signature is dropped before the new one is created",
  /DROP FUNCTION IF EXISTS public\.jobs_matching_job_function_filter\(text\[\], text\[\], text\[\]\);/.test(sql),
  "without the drop, CREATE OR REPLACE would add an overload and a three-argument call would become ambiguous"
);

check(
  "the new signature takes the page and the keyset anchor",
  /p_limit\s+integer/.test(sql) && /p_offset\s+integer/.test(sql) && /p_after_set\s+boolean/.test(sql) &&
    /p_after_posted_at\s+timestamptz/.test(sql) && /p_after_id\s+uuid/.test(sql),
  "the page arguments are missing from the function signature"
);

check(
  "every new argument has a default, so the old three-argument call still resolves",
  (sql.match(/DEFAULT/g) ?? []).length >= 5,
  "a new argument without a default breaks an old deployment calling with three arguments"
);

check(
  "the function orders the feed's own order",
  /ORDER BY j\.posted_at DESC NULLS LAST, j\.id DESC/.test(sql),
  "the ORDER BY must match the route's order or page 2 does not continue page 1"
);

check(
  "and it stops at the page",
  /LIMIT COALESCE\(p_limit, 2147483647\)/.test(sql) && /OFFSET GREATEST\(COALESCE\(p_offset, 0\), 0\)/.test(sql),
  "without the LIMIT inside the function the route's limit is applied to the whole materialised set"
);

// The keyset is the date-order branch of keysetAfterFilter and nothing else. The three conditions below are that
// branch in SQL: a null anchor admits only the null-posted_at rows after it; a non-null anchor admits nulls (they sort
// last), earlier timestamps, and the same timestamp with a smaller id.
check(
  "the keyset carries the null-anchor arm",
  /WHEN p_after_posted_at IS NULL\s+THEN j\.posted_at IS NULL AND j\.id < p_after_id/.test(sql),
  "the null-anchor arm is what stops a null posted_at page from repeating itself"
);
check(
  "the keyset carries the non-null arm, nulls included",
  /ELSE j\.posted_at IS NULL\s+OR j\.posted_at < p_after_posted_at\s+OR \(j\.posted_at = p_after_posted_at AND j\.id < p_after_id\)/.test(sql),
  "the non-null arm must admit nulls, earlier timestamps, and the same timestamp with a smaller id"
);
check(
  "and it is only applied when an anchor was passed",
  /NOT p_after_set/.test(sql),
  "without the p_after_set guard the first page would be filtered against a null anchor"
);

check(
  "the service role keeps its grant and nobody else gets one",
  /REVOKE ALL ON FUNCTION public\.jobs_matching_job_function_filter\(text\[\], text\[\], text\[\], integer, integer, boolean, timestamptz, uuid\) FROM PUBLIC, anon, authenticated;/.test(sql) &&
    /GRANT EXECUTE ON FUNCTION public\.jobs_matching_job_function_filter\(text\[\], text\[\], text\[\], integer, integer, boolean, timestamptz, uuid\) TO service_role;/.test(sql),
  "the bounded function reads unmasked job rows and must stay service-role only"
);

// The route's keyset rule is the source of truth this SQL mirrors. Pin the branch the SQL implements, so a change to
// the date-order predicate in cursor.ts is visible here rather than three weeks later as a repeated page.
check(
  "the date-order keyset the SQL mirrors is still the one cursor.ts produces",
  keysetAfterFilter({ posted_at: "2026-12-24T09:24:58.698Z", id: "6bc55896-ba4b-45a8-bb31-4a265af10ee0" }) ===
    "posted_at.lt.2026-12-24T09:24:58.698Z,and(posted_at.eq.2026-12-24T09:24:58.698Z,id.lt.6bc55896-ba4b-45a8-bb31-4a265af10ee0),posted_at.is.null",
  keysetAfterFilter({ posted_at: "2026-12-24T09:24:58.698Z", id: "6bc55896-ba4b-45a8-bb31-4a265af10ee0" })
);

// ---------------------------------------------------------------------------------------------------------------
// The route: the page goes to the function, the outer paging stands down, and the verified order keeps the old call.
// ---------------------------------------------------------------------------------------------------------------

// The relation may carry the page only when the order is the date order - either already, or because the skip decides it
// HERE (26 Dec 2026). It used to read `!matchLeadsWithVerified()` alone, and that is false until `verifiedOrderDropped`
// is set further down the same builder, after the RPC arguments are built: so on the first call the relation always
// looked unbounded and a pill-only pick took the three-argument call. Measured on builds ff464b487a6b and 7e172d2dd90f,
// six reads, every one `reads 1 page-1-keyset`; a pick that made a second call came back `relation-bounded` because the
// flag had been set by then.
check(
  "the relation is bounded in the date order, or when the skip drops that order",
  /const boundedRelation = Boolean\(jobFunctionRelation\) && \(!matchLeadsWithVerified\(\) \|\| skipVerifiedOrder\);/.test(route),
  "the verified-first keyset stays in the route; the relation may carry the page only when the order is date order, now or by the skip's decision"
);

check(
  "and the skip's decision is asked before the relation decides, not after",
  route.indexOf("const skipVerifiedOrder = shouldSkipVerifiedFirst({") > 0 &&
    route.indexOf("const skipVerifiedOrder = shouldSkipVerifiedFirst({") < route.indexOf("const boundedRelation = Boolean(jobFunctionRelation)"),
  "a decision taken after the RPC arguments were built cannot change them, which is how the bound stayed unreachable"
);

check(
  "the bounded call passes the page",
  /p_limit: winLimit/.test(route) && /p_offset: anchorOffset/.test(route) && /p_after_set: Boolean\(winCursor\)/.test(route),
  "the function cannot bound the page it was not told about"
);

check(
  "and passes the anchor's two halves",
  /p_after_posted_at: winCursor\?\.posted_at \?\? null/.test(route) && /p_after_id: winCursor \? String\(winCursor\.id\) : null/.test(route),
  "a page after an anchor needs both halves of the keyset"
);

check(
  "the page values are computed before the RPC is built, not at the tail",
  route.indexOf("const winLimit = activeLimit ?? fetchLimit;") < route.indexOf("p_limit: winLimit"),
  "the tail's declarations cannot be read by a call made above them"
);

check(
  "the bounded call itself carries no count",
  /countMode && !boundedRelation \? \{ count: countMode \} : undefined/.test(route),
  "PostgREST counts the function's OUTPUT, which is now the page, so a count here would answer 26"
);

// The exact total is NOT read for the bounded relation (26 Dec, hours after it shipped). The count function measured
// 22.8ms on a plan, and in production it exceeds 9s on a pill or a section and 20s with no filter, because the filter
// arguments are parameters: `p_category IS NULL` cannot be folded at plan time, so the planner walks the whole active
// set applying a per-row filter. A count cannot stop early the way a page can. The function stays in the database,
// unused; these cells keep it unused, because the way this comes back is somebody reading a 22.8ms number.
check(
  "the bounded relation reads no exact count",
  !/JOB_FUNCTION_FILTER_COUNT_RPC/.test(route),
  "every first-page pill request would pay a query that runs until statement_timeout cancels it"
);

check(
  "and the call site says why, with the production numbers",
  /exceeds 20s and is cancelled by statement_timeout/.test(route) &&
    /pill='Backend Engineer' exceeds 9s/.test(route) &&
    /Do not turn this back on without fixing it first/.test(route),
  "the measurement and the reason have to sit where the call would be made, or it gets turned back on"
);

check(
  "and the total falls back to the estimate the route already had",
  /if \(isFirst && queryResult\.count !== undefined\) \{\s*estimatedCountVal = queryResult\.count;/.test(route) &&
    !/estimatedCountVal = countedTotal/.test(route),
  "dropping the count read without the estimate would leave the page with no total at all"
);

check(
  "the count function is still declared, so nobody has to re-derive whether it exists",
  /CREATE OR REPLACE FUNCTION public\.jobs_matching_job_function_filter_count\(/.test(sql),
  "the function stays in the database, unused - removing it is a separate decision"
);

// Both functions filter status = 'active', and it is not left to the caller. jobs_active_posted_at_id_idx is PARTIAL
// on (is_active AND status = 'active'), so without the predicate in the function the ordered read cannot use it:
// measured in production 26 Dec, 2,530ms without it against 181ms with it, for the same 26 rows.
const rowFn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter("));
const rowFnBody = rowFn.slice(0, rowFn.indexOf("$function$;"));
const countFn = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.jobs_matching_job_function_filter_count("));
const countFnBody = countFn.slice(0, countFn.indexOf("$function$;"));

check(
  "the row function filters status = active itself, not the caller",
  /AND j\.status = 'active'/.test(rowFnBody),
  "jobs_active_posted_at_id_idx is partial on status = 'active'; a caller-side filter cannot reach the index"
);

check(
  "and the count function filters the same rows, or the total would disagree with the page",
  /AND j\.status = 'active'/.test(countFnBody),
  "a total counted over a different predicate than the page is a wrong number, not a slow one"
);

check(
  "the count function returns one number, not a row set",
  /RETURNS bigint/.test(countFnBody + countFn.slice(countFn.indexOf("$function$;"), countFn.indexOf("$function$;") + 400)) || /RETURNS bigint/.test(countFn),
  "a SETOF count would cost what the row function costs"
);

check(
  "and it is service-role only, like the row function",
  /REVOKE ALL ON FUNCTION public\.jobs_matching_job_function_filter_count\(text\[\], text\[\], text\[\]\) FROM PUBLIC, anon, authenticated;/.test(sql) &&
    /GRANT EXECUTE ON FUNCTION public\.jobs_matching_job_function_filter_count\(text\[\], text\[\], text\[\]\) TO service_role;/.test(sql),
  "the count reads unmasked job rows too"
);

// The verified order cannot survive a bound (26 Dec 2026). The verified-first keyset is a three-branch rule in
// cursor.ts with no SQL form, so bounding the read and keeping the order are the same decision - and taking it through
// SEARCH_SKIP_VERIFIED_FIRST_ENABLED would make the bound vanish the day that flag is turned off. Measured on build
// 7b62d9dbf38e: a pill-only pick at the default sort answered 503 with db;dur=0;desc="reads 1 page-1-keyset" three
// attempts of three.
check(
  "a job-function pick drops the verified order by construction, not by flag",
  // Re-pointed 2 Jan 2027 (row 421). The drop is now decided once, by dropRelationOrder, and that decision carries two
  // properties this check exists for: the job-function relation drives it, and a cursor that already carries a verified
  // anchor suppresses it. Every assignment must be guarded by that decision and none may be gated on the skip flag.
  /const dropRelationOrder = jobFunctionRelation && !verifiedAnchor && matchLeadsWithVerified\(\);/.test(route) &&
    /if \(dropRelationOrder[^\n]*\) verifiedOrderDropped = true;/.test(route) &&
    !/SEARCH_SKIP_VERIFIED_FIRST_ENABLED[\s\S]{0,160}?verifiedOrderDropped = true/.test(route),
  "a bound that rides on a flag stops working when the flag flips, and the reader gets the unbounded call back"
);

check(
  "and the verified lift survives the order change",
  /if \(verifiedOrderDropped\) \{[\s\S]{0,300}?sort\(\(x: any, y: any\) => Number\(Boolean\(y\.verified\)\) - Number\(Boolean\(x\.verified\)\)\)/.test(route),
  "dropping the order must not drop the reader's verified-first presentation: the rows are re-sorted inside the window"
);

check(
  "and the outer ORDER BY / LIMIT / RANGE stands down for the bounded relation",
  /if \(boundedRelation\) \{[\s\S]{0,400}?relation-bounded/.test(route),
  "the function already ordered and limited; a second ORDER BY over its page is work nothing reads"
);

// ---------------------------------------------------------------------------------------------------------------
// The gate the bound hangs on (26 Dec 2026).
// ---------------------------------------------------------------------------------------------------------------
// boundedRelation is Boolean(jobFunctionRelation) && !matchLeadsWithVerified(); matchLeadsWithVerified() is false only
// when verifiedOrderDropped is true, and that needs shouldSkipVerifiedFirst - which requires hasUnindexedFilter. The
// job-function predicate was not in that set, so a pill-only pick at the default sort kept the verified order and fell
// to the three-argument call: measured on build 7b62d9dbf38e, 503 with db;dur=0;desc="reads 1 page-1-keyset" three
// attempts out of three, while the same pick with sortBy=date (db 1,134ms) and with jobType=full-time (db 1,690ms)
// came back relation-bounded and 200. The predicate is in the set or the bound is decoration.
const hasUnindexedStart = route.indexOf("const hasUnindexedFilter = Boolean(");
const hasUnindexedEnd = route.indexOf("\n    );", hasUnindexedStart);
const hasUnindexedBlock =
  hasUnindexedStart >= 0 && hasUnindexedEnd > hasUnindexedStart ? route.slice(hasUnindexedStart, hasUnindexedEnd) : "";

check(
  "a job-function pick counts as an unindexed filter, so the verified order steps aside for it",
  /jobFunctionRelation/.test(hasUnindexedBlock),
  "without it a pill-only pick keeps the verified-first order, whose keyset has no SQL form, and the route falls back to the unbounded call"
);

check(
  "and the skip that drops that order still fires on the filter flag alone",
  shouldSkipVerifiedFirst({
    flagOn: true, sortBy: "match", isMultiWord: false, hasUnindexedFilter: true, excludedSkills: false,
    industryActive: false, stableSessionActive: false, cursor: null, page: 1, hasCursorParam: false,
  }) === true,
  "shouldSkipVerifiedFirst is the only thing that sets verifiedOrderDropped; if it stops firing, the bounded relation is unreachable again"
);

console.log(`${checks - failures}/${checks} checks passed`);
if (failures > 0) process.exit(1);
