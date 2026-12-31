/**
 * Shared Job Type / Work Model filter semantics for every jobs query path and the /jobs page:
 * OR within a selected dimension ("full-time, contract"), AND across dimensions (each clause is its own `.or()`).
 * Rows with NULL job_type never match an active Job Type filter (SQL three-valued logic), as before.
 */

import { negateClause } from "@/lib/jobs/clauseNegation";

/** Lowercased, trimmed, comma-separated selections without empties or "all". */
export function filterTokens(value?: string | null): string[] {
  return (value || "")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "all");
}

// Same characters as sanitizeSearchQuery: nothing that can break out of a PostgREST logic tree.
const clean = (s: string) => s.replace(/[%_(),"'`;\\$*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);

// [substring a selection contains, matched with ilike; exact stored aliases the old clauses also listed]
const JOB_TYPES: Array<[string, string[]]> = [
  ["full", ["full-time", "full_time"]],
  ["contract", ["contract", "contractor"]],
  ["part", ["part-time"]],
  ["intern", ["internship"]],
];

/** Substring each selected job type matches in job_type; unknown values match themselves. */
function jobTypeKeys(value?: string | null): Array<{ key: string; exact: string[] }> {
  const out: Array<{ key: string; exact: string[] }> = [];
  for (const token of filterTokens(value)) {
    const known = JOB_TYPES.find(([k]) => token.includes(k));
    const key = known ? known[0] : clean(token);
    if (key && !out.some((o) => o.key === key)) out.push({ key, exact: known ? known[1] : [] });
  }
  return out;
}

/** PostgREST `.or()` argument for the Job Type selection, or null when no filter applies. */
// Types whose stored value is canonical (ingest normalizes via employmentTypeMap; owner live counts 8 Dec, active: full-time 76,009; part-time 8,160; contract 5,913; internship 8,517; all clean lowercase).
// They filter by equality, which a partial index can serve; ilike '%part%' forced a Seq Scan over every active row.
const EQUALITY_ONLY_TYPES = new Set(["part", "full", "contract", "intern"]);

/**
 * The stored value for "this posting did not state a type".
 *
 * Owner, 19 Dec, via main, from the database: 450,022 of 744,919 active rows carry the literal 'job' in job_type - 60.4%
 * of the corpus, from every ATS adapter, because it is what they write when a posting states no employment type. A
 * Full-time filter that excludes those rows hides 450,022 roles that are overwhelmingly full-time, and the reader sees
 * an empty or thin feed for a filter the corpus can answer.
 *
 * So a Full-time selection admits the unstated rows. That makes the filter mean "typed full-time OR unstated", which is
 * a widening and is named as one here rather than discovered by the next reader:
 * - a genuinely part-time role stored as 'job' will NOT appear under a part-time filter, and WILL appear under a
 *   full-time one. That is the cost of the trade, and it is the smaller lie: a posting that states nothing is far more
 *   often full-time than part-time, and the reader can recover from a mis-typed row by reading it.
 * - no other selection admits them. Part-time, contract and internship still mean exactly what they say.
 */
export const UNSTATED_JOB_TYPE = "job";

/**
 * The complement of the work-model filter, for the relaxation ladder's rung.
 *
 * - It is an OR of negations, not the negation of an or-list: the strict filter applies `remote.eq.true` AND the
 *   work-model or-list as two separate clauses, so the rows the rung may add are those that fail either one.
 * - A NULL `remote` is admitted explicitly. `remote.not.eq.true` does not match a NULL, so without the
 *   `remote.is.null` arm those rows are in neither the strict set nor the rung - invisible. Unknowns rank above a
 *   known mismatch (owner, 24 Dec, via Claude).
 */
export function workModelExclusionClause(remoteOnly: boolean, workModel?: string | null): string | null {
  const parts: string[] = [];
  if (remoteOnly) parts.push("remote.not.eq.true", "remote.is.null");
  const strict = workModelOrClause(workModel);
  // The or-list's leaves read `remote` and `remote_scope`, and both are nullable (jobs.remote has a default but no NOT
  // NULL, jobs.remote_scope has neither). `remote.not.eq.true` is UNKNOWN on a NULL, so without the NULL arms a row
  // with no remote flag was in neither the strict work-model read nor this rung - served to nobody. The `is.null`
  // leaves inside the list keep their own complements: negateLeaf does not arm them, because arming one is a tautology.
  const negated = strict ? negateClause(strict, () => true) : null;
  if (negated) parts.push(negated);
  return parts.length > 0 ? parts.join(",") : null;
}

export function jobTypeOrClause(value?: string | null): string | null {
  const keys = jobTypeKeys(value);
  const parts = keys.flatMap(({ key, exact }) =>
    EQUALITY_ONLY_TYPES.has(key)
      ? exact.map((e) => `job_type.eq.${e}`)
      : [`job_type.ilike.%${key}%`, ...exact.map((e) => `job_type.eq.${e}`)]
  );
  // Full-time admits the rows that state no type (see UNSTATED_JOB_TYPE). Added only for the full-time selection, so
  // every other type keeps meaning exactly what it says.
  if (keys.some(({ key }) => key === "full")) parts.push(`job_type.eq.${UNSTATED_JOB_TYPE}`);
  return parts.length ? parts.join(",") : null;
}

/**
 * The equality values a Job Type selection resolves to, or null when it needs the `.or()` form.
 *
 * Why this exists (21 Dec): `jobTypeOrClause` builds `job_type.eq.a,job_type.eq.b,job_type.eq.c` for the four
 * canonical types, and PostgREST turns that into an OR of equalities. The planner then cannot use `job_type` as an
 * index condition - on the recommended feed it built a BitmapOr of three index arms, and with an ORDER BY it walked
 * 30,226 rows and 31,700 buffers for a 500-row page. The same rows as `job_type = ANY(ARRAY[...])` come from ONE
 * Index Scan with `job_type` AND `country_code` as index conditions: measured 184ms to 167ms warm, identical rows
 * (30,226 from the index, 4,222 removed by filter, both ways).
 *
 * Null means the selection contains a type that needs a substring match (`job_type.ilike.%...%`), where `.or()` is
 * still the only form. Callers must fall back to `jobTypeOrClause` on null rather than dropping the filter.
 */
export function jobTypeEqualityValues(value?: string | null): string[] | null {
  const keys = jobTypeKeys(value);
  if (!keys.length) return null;
  if (!keys.every(({ key }) => EQUALITY_ONLY_TYPES.has(key))) return null;
  const out: string[] = [];
  for (const { key, exact } of keys) {
    for (const e of exact) if (!out.includes(e)) out.push(e);
    // Same widening as jobTypeOrClause: a Full-time selection admits the rows that state no type.
    if (key === "full" && !out.includes(UNSTATED_JOB_TYPE)) out.push(UNSTATED_JOB_TYPE);
  }
  return out.length ? out : null;
}

/** Client-side mirror of jobTypeOrClause for a card's job type. */
export function matchesJobTypeFilter(type: string | null | undefined, value?: string | null): boolean {
  const keys = jobTypeKeys(value);
  if (!keys.length) return true;
  const t = (type || "").toLowerCase();
  // The client mirror of the clause above, including the widening: a Full-time selection admits a row that states no
  // type. Without this the server returns those rows and the page's own filter hides them again, which is the failure
  // mode where a filter looks broken in one direction only.
  if (t === UNSTATED_JOB_TYPE && keys.some(({ key }) => key === "full")) return true;
  return Boolean(t) && keys.some(({ key }) => t.includes(key));
}

// Same precedence as workModelLabel (workModel.ts): a Hybrid or On-site signal wins over the remote flag, so a job
// labelled Hybrid never appears under Remote, and a remote=false job labelled Hybrid never appears under On-site.
// Which column is authoritative for the work model (26 Dec 2026). These clauses read `jobs.remote_scope` on the row
// itself, and nothing in the filter path reads `job_locations` - so a job with no `job_locations` row (50,571 active at
// the last count, all of them with `jobs.location` non-empty and `remote_scope` set, so the gap is a backfill rather
// than a hole) is served normally rather than dropped.
//
// `remote_scope` wins on coverage; `job_locations.work_model` is the fresher correction, and the two barely differ:
// they disagree on 96 of 701,488 joined rows (0.0137%) - 94 where `jobs` says remote and the location row says onsite,
// 2 the other way - while `job_locations.last_seen_at` is the later stamp on 99.67% of rows, because a board visit
// stamps the location row every time and `jobs.last_seen_at` only when the job row changed.
//
// So: filter on the row, and do not "fix" this by joining `job_locations` - a fifteenth of the corpus has no row there,
// and nothing but application code holds the one-primary-per-job rule there (scripts/utils/jobLocationsWrite.ts), which
// is why a partial unique index on job_locations (job_id) WHERE is_primary is wanted. Production read 26 Dec 2026 11:57Z:
// 879,941 primary rows on 879,941 distinct jobs, 0 jobs with more than one. An earlier figure here (701,488 primary rows
// against 701,364 jobs) predated a backfill and no longer holds.
const NOT_HYBRID = "and(or(location.is.null,location.not.ilike.%hybrid%),or(remote_scope.is.null,remote_scope.neq.hybrid))";
const NOT_ONSITE_SCOPE = "or(remote_scope.is.null,and(remote_scope.neq.onsite,remote_scope.neq.on-site,remote_scope.neq.on_site))";
const NOT_REMOTE_SCOPE = "or(remote_scope.is.null,and(remote_scope.neq.remote,remote_scope.neq.worldwide,remote_scope.neq.any))";
const WORK_MODELS: Record<string, string> = {
  remote: `and(or(remote.eq.true,location.ilike.%remote%),${NOT_HYBRID},${NOT_ONSITE_SCOPE})`,
  hybrid: "location.ilike.%hybrid%,remote_scope.eq.hybrid",
  onsite: `and(or(remote.eq.false,location.ilike.%onsite%),${NOT_HYBRID},${NOT_REMOTE_SCOPE})`,
};
// Own keys only: `in` also accepts "constructor", and that put a function's source text in the clause.
const isWorkModel = (token: string) => Object.hasOwn(WORK_MODELS, token);
const workModelKeys = (value?: string | null) => filterTokens(value).filter(isWorkModel);

/** The first Work Model token that no clause exists for, or null. The search route refuses it (row 464). */
export function unknownWorkModelToken(value?: string | null): string | null {
  return filterTokens(value).find((t) => !isWorkModel(t)) ?? null;
}

/** The selection a page may send: whole when every token is known, else only the known ones, so an old link still opens. */
export function sendableWorkModel(value?: string | null): string {
  return unknownWorkModelToken(value) ? workModelKeys(value).join(",") : value || "";
}

/** PostgREST `.or()` argument for the Work Model selection (unknown values ignored), or null. */
export function workModelOrClause(value?: string | null): string | null {
  const parts = workModelKeys(value).map((t) => WORK_MODELS[t]);
  return parts.length ? parts.join(",") : null;
}

/** Client-side mirror of workModelOrClause. */
export function matchesWorkModelFilter(
  job: { remote?: boolean | null; location?: string | null; remoteScope?: string | null },
  value?: string | null
): boolean {
  const keys = workModelKeys(value);
  if (!keys.length) return true;
  const loc = (job.location || "").toLowerCase();
  const scope = (job.remoteScope || "").trim().toLowerCase();
  const hybrid = loc.includes("hybrid") || scope === "hybrid";
  const onsiteScope = scope === "onsite" || scope === "on-site" || scope === "on_site";
  return keys.some((t) =>
    t === "remote"
      ? (Boolean(job.remote) || loc.includes("remote")) && !hybrid && !onsiteScope
      : t === "hybrid"
      ? hybrid
      : (!job.remote || loc.includes("onsite")) && !hybrid && !["remote", "worldwide", "any"].includes(scope)
  );
}

/** Only a Remote-only selection may also apply the strict remoteOnly flag; Remote + Hybrid/Onsite must not. */
export function isRemoteOnlyWorkModel(value?: string | null): boolean {
  const keys = filterTokens(value);
  return keys.length > 0 && keys.every((t) => t === "remote");
}
