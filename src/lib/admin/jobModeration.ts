// Job moderation: hide and unhide a job from the public feeds.
//
// The read side is the `jobs_public` view, not the feed route: hiding has to drop the job out of every surface that
// reads the view (feed, search, radar, detail) and out of the sitemap, and doing it in one predicate is the only way
// to keep those surfaces from drifting apart. That predicate needs a column that does not exist in production yet, so
// every path here is INERT until the owner runs the migration: the probe answers "unavailable", nothing is written,
// and the panel renders a disabled state naming the missing statement instead of a button that would fail.
//
// Nothing in this module throws for a missing column. An admin tool that 500s because a migration has not landed is
// worse than one that says which statement it needs.

/** The columns the hide/unhide feature needs. Kept here so the probe, the update and the doc agree. */
export const MODERATION_COLUMNS = ["hidden", "hidden_at", "hidden_reason", "hidden_by"] as const;

/** How long a probe answer is trusted. Short enough that the panel lights up within minutes of the migration. */
export const PROBE_TTL_MS = 5 * 60 * 1000;

export const MAX_REASON_LENGTH = 280;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ModerationProbe {
  available: boolean;
  /** Why it is unavailable, phrased for an admin reading the panel. Null when available. */
  reason: string | null;
  checkedAt: number;
}

let cachedProbe: ModerationProbe | null = null;

/** Test seam: forget the cached probe answer. */
export function resetModerationProbe(): void {
  cachedProbe = null;
}

function isMissingColumn(err: any): boolean {
  const code = String(err?.code || "");
  const message = String(err?.message || "");
  return code === "42703" || /column .* does not exist/i.test(message) || /could not find the '.*' column/i.test(message);
}

/**
 * Does the job moderation migration exist yet? One cheap read against `jobs`, cached for PROBE_TTL_MS.
 *
 * Any error answers "unavailable": a probe that cannot confirm the column must never light up a button that writes
 * to it. The reason distinguishes the two cases so the panel can say "the migration has not been applied" rather
 * than "database error".
 */
export async function moderationAvailable(
  admin: any,
  opts: { now?: number; useCache?: boolean } = {}
): Promise<ModerationProbe> {
  const now = opts.now ?? Date.now();
  const useCache = opts.useCache !== false;
  if (useCache && cachedProbe && now - cachedProbe.checkedAt < PROBE_TTL_MS) return cachedProbe;

  let probe: ModerationProbe;
  try {
    const { error } = await admin.from("jobs").select("hidden").limit(1);
    if (!error) {
      probe = { available: true, reason: null, checkedAt: now };
    } else if (isMissingColumn(error)) {
      probe = {
        available: false,
        reason: "The jobs.hidden column does not exist yet: the job moderation migration has not been applied.",
        checkedAt: now,
      };
    } else {
      probe = { available: false, reason: `Job moderation could not be verified: ${error.message || "probe failed"}`, checkedAt: now };
    }
  } catch (err: any) {
    probe = { available: false, reason: `Job moderation could not be verified: ${err?.message || "probe failed"}`, checkedAt: now };
  }
  cachedProbe = probe;
  return probe;
}

export interface SetHiddenInput {
  id: string;
  hidden: boolean;
  reason?: string | null;
  /** The admin's user id, recorded on the row and in the audit log. */
  actor: string;
}

export interface SetHiddenResult {
  ok: boolean;
  status: number;
  error?: string;
  /** True when the write was refused because the migration has not been applied. */
  unavailable?: boolean;
  job?: { id: string; title: string | null; hidden: boolean; hidden_at: string | null; hidden_reason: string | null };
}

const SELECT_AFTER_WRITE = "id, title, hidden, hidden_at, hidden_reason";

/**
 * Hide or unhide one job. Refuses, with a 409 that names the migration, when the columns are not there.
 *
 * Unhiding clears the audit fields rather than leaving a stale reason on a live job: a reader who sees the row later
 * must not read "spam" against something that is published again.
 */
export type ValidatedHiddenInput =
  | { ok: true; id: string; hidden: boolean; reason: string }
  | { ok: false; status: number; error: string };

/**
 * Shape check, kept separate from the write so a route can refuse a malformed request before it audits anything: an
 * audit row saying "job.hide" must never exist for a request that was never going to be attempted.
 */
export function validateSetHiddenInput(input: SetHiddenInput): ValidatedHiddenInput {
  const id = String(input?.id || "").trim();
  if (!UUID_RE.test(id)) return { ok: false, status: 400, error: "A job id (uuid) is required." };
  if (typeof input?.hidden !== "boolean") return { ok: false, status: 400, error: "hidden must be true or false." };
  const reason = (input?.reason ?? "").toString().trim();
  if (input.hidden && !reason) return { ok: false, status: 400, error: "A reason is required to hide a job." };
  if (reason.length > MAX_REASON_LENGTH) {
    return { ok: false, status: 400, error: `The reason must be ${MAX_REASON_LENGTH} characters or fewer.` };
  }
  return { ok: true, id, hidden: input.hidden, reason };
}

export async function setJobHidden(admin: any, input: SetHiddenInput): Promise<SetHiddenResult> {
  const valid = validateSetHiddenInput(input);
  if (!valid.ok) return { ok: false, status: valid.status, error: valid.error };
  const { id, hidden, reason } = valid;

  const probe = await moderationAvailable(admin);
  if (!probe.available) {
    return { ok: false, status: 409, unavailable: true, error: probe.reason || "Job moderation is not available yet." };
  }

  // Two literal writes rather than one computed object: the mass-assignment guard treats a variable handed to
  // update() as a possible passthrough of caller-supplied fields, and a literal cannot be. It also makes the columns
  // this route can ever touch visible at the call site.
  const write = hidden
    ? admin
        .from("jobs")
        .update({ hidden: true, hidden_at: new Date().toISOString(), hidden_reason: reason, hidden_by: input.actor })
    : admin
        .from("jobs")
        .update({ hidden: false, hidden_at: null, hidden_reason: null, hidden_by: null });

  const { data, error } = await write.eq("id", id).select(SELECT_AFTER_WRITE).maybeSingle();
  if (error) return { ok: false, status: 500, error: error.message || "The job could not be updated." };
  if (!data) return { ok: false, status: 404, error: "No job with that id." };
  return { ok: true, status: 200, job: data };
}

export interface HiddenJobRow {
  id: string;
  title: string | null;
  company: string | null;
  hidden_at: string | null;
  hidden_reason: string | null;
  hidden_by: string | null;
}

export interface ListHiddenResult {
  available: boolean;
  reason: string | null;
  jobs: HiddenJobRow[];
}

/** The hidden jobs, newest first. Empty with a reason while the migration is missing. */
export async function listHiddenJobs(admin: any, opts: { limit?: number } = {}): Promise<ListHiddenResult> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 100);
  const probe = await moderationAvailable(admin);
  if (!probe.available) return { available: false, reason: probe.reason, jobs: [] };

  const { data, error } = await admin
    .from("jobs")
    .select("id, title, company, hidden_at, hidden_reason, hidden_by")
    .eq("hidden", true)
    .order("hidden_at", { ascending: false })
    .limit(limit);
  if (error) return { available: false, reason: error.message || "The hidden jobs could not be read.", jobs: [] };
  return { available: true, reason: null, jobs: (data || []) as HiddenJobRow[] };
}
