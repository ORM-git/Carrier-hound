/**
 * Technical readiness of the numeric required-years predicate: can the service identity query
 * jobs.min_experience_years / max_experience_years right now. Bounded read-only probe in the style of
 * /api/health/ready: a head select that returns no rows and no content, a timeout that also aborts the
 * underlying request when the client supports it, and anything other than an explicit success response
 * (an object whose error is null) is false: errors, timeouts, throws, a missing response or a missing client.
 * No cache: each answer belongs to the client that was just probed, so one project or identity can never lend
 * its success to another. It says nothing about data coverage: jobs that state no years are kept by the
 * predicate, so an empty column is technically ready and simply narrows nothing.
 */
export interface YearsProbeBuilder extends PromiseLike<unknown> {
  abortSignal?: (signal: AbortSignal) => YearsProbeBuilder;
}
export interface YearsProbeClient {
  from(table: string): {
    select(columns: string, opts?: { head?: boolean }): { limit(n: number): YearsProbeBuilder };
  };
}

export const YEARS_PROBE_TIMEOUT_MS = 2500;

export async function probeRequiredYearsColumns(
  client: YearsProbeClient | null | undefined,
  opts: { timeoutMs?: number } = {}
): Promise<boolean> {
  if (!client) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  try {
    let builder = client.from("jobs").select("min_experience_years,max_experience_years", { head: true }).limit(1);
    if (ctrl && typeof builder.abortSignal === "function") builder = builder.abortSignal(ctrl.signal);
    const attempt = Promise.resolve(builder).then(
      (r) => typeof r === "object" && r !== null && (r as { error?: unknown }).error === null,
      () => false
    );
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => { ctrl?.abort(); resolve(false); }, opts.timeoutMs ?? YEARS_PROBE_TIMEOUT_MS);
    });
    return await Promise.race([attempt, timeout]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** One head select: an explicit success (error null) means the columns exist for this identity; anything else is false. */
async function probeHeadSelect(
  client: YearsProbeClient,
  table: string,
  columns: string,
  opts: { timeoutMs?: number }
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  try {
    let builder = client.from(table).select(columns, { head: true }).limit(1);
    if (ctrl && typeof builder.abortSignal === "function") builder = builder.abortSignal(ctrl.signal);
    const attempt = Promise.resolve(builder).then(
      (r) => typeof r === "object" && r !== null && (r as { error?: unknown }).error === null,
      () => false
    );
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => { ctrl?.abort(); resolve(false); }, opts.timeoutMs ?? YEARS_PROBE_TIMEOUT_MS);
    });
    return await Promise.race([attempt, timeout]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Same bounded read-only probe for the industry axis (migration 20261214a_company_industry.sql): the four
 * user_preferences columns the Industry filter saves, and companies.industry, the column its RPC matches on.
 *
 * Both have to answer, because both halves are needed for the control to be honest. A save needs the preference
 * columns; a served request needs the sector column behind jobs_matching_industry_filter, which the migration
 * creates in the same transaction as the columns. Measured live on 14 Dec: production carried
 * CM_INDUSTRY_FILTER_RPC=1 with that migration unapplied, so the drawer drew a checkbox whose save was dropped
 * (the write logs and returns, it does not throw) and whose param answered 503 on both feed routes. The flag alone
 * is what drew a control that looked like it did something and did nothing; this probe is what stops it.
 *
 * It says nothing about data coverage: companies.industry can be queryable and all NULL until the classifier
 * backfill runs, and an Include list then matches nothing (the control's own copy says so).
 */
export async function probeIndustryColumns(
  client: YearsProbeClient | null | undefined,
  opts: { timeoutMs?: number } = {}
): Promise<boolean> {
  if (!client) return false;
  const [preferences, companies] = await Promise.all([
    probeHeadSelect(client, "user_preferences", "preferred_industries,excluded_industries,preferred_company_types,excluded_company_types", opts),
    probeHeadSelect(client, "companies", "industry", opts),
  ]);
  return preferences && companies;
}

/**
 * Same bounded read-only probe for jobs.work_authorization_requirements (migration 20261204e). Used by the
 * capabilities route and by the feed routes' degrade-to-no-op guard for the clearance/citizen exclusions.
 */
export async function probeWorkAuthRequirementsColumn(
  client: YearsProbeClient | null | undefined,
  opts: { timeoutMs?: number } = {}
): Promise<boolean> {
  if (!client) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  try {
    let builder = client.from("jobs").select("work_authorization_requirements", { head: true }).limit(1);
    if (ctrl && typeof builder.abortSignal === "function") builder = builder.abortSignal(ctrl.signal);
    const attempt = Promise.resolve(builder).then(
      (r) => typeof r === "object" && r !== null && (r as { error?: unknown }).error === null,
      () => false
    );
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => { ctrl?.abort(); resolve(false); }, opts.timeoutMs ?? YEARS_PROBE_TIMEOUT_MS);
    });
    return await Promise.race([attempt, timeout]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
