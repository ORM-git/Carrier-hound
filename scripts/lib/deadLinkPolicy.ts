/**
 * Row 173: what to do about a job row whose destination page is gone.
 *
 * The row's finding: 7 of 120 sampled active htmllist rows pointed at a page that no longer exists (5 x 404,
 * 1 x 403, 1 connection error), and those rows are carried as active, described as if the job were live.
 * Its close condition has two halves, and they are not the same decision:
 *   - a 404/410 is genuine link rot: the page is confirmed gone at that URL, so the row should be expired
 *     rather than kept in front of a reader who would hit a dead end;
 *   - a 401/403/429 or a bot challenge is a site refusing US, not a missing page. Expiring on it would delete
 *     a live job because a board got suspicious of our crawler, which is the worse mistake, so it is kept and
 *     retried later.
 *
 * Everything else - 5xx, timeouts, transport errors, other 4xx, an unsafe URL, a redirect loop - is evidence
 * about the request, not about the page, so the row is kept. Expiring removes a job a reader could have
 * applied to, and a wrongly expired row is invisible afterwards; the only class this pass may delete on is the
 * one that is confirmed gone.
 *
 * This module is the decision alone: no network, no database, no clock. The pass that runs it is
 * scripts/expire-dead-links.ts, and it is a dry run unless it is told otherwise.
 */
import type { Category } from "./apply-link-checker";

export type LinkAction = "expire" | "keep" | "blocked";

export interface LinkDecision {
  action: LinkAction;
  /** Why, in the words the report prints. */
  reason: string;
}

/**
 * The category-to-action table. Exhaustive over Category by construction: the `never` in the default branch
 * means a new category in the checker will not compile until it is given a decision here, so a class can never
 * be silently treated as "keep" or, worse, as "expire".
 */
export function decideLinkAction(category: Category): LinkDecision {
  switch (category) {
    case "missing":
      return { action: "expire", reason: "404/410: the page is confirmed gone at this URL" };
    case "blocked_or_challenge":
      return {
        action: "blocked",
        reason: "401/403/429 or a bot challenge: the site is refusing us, not confirming the page is gone",
      };
    case "reachable":
      return { action: "keep", reason: "2xx: transport reachable" };
    case "client_error":
      return { action: "keep", reason: "other 4xx: not proof that the page is gone" };
    case "unsafe_url":
      return { action: "keep", reason: "refused by our own URL safety policy, says nothing about the page" };
    case "redirect_failed":
      return { action: "keep", reason: "redirect loop or limit: the request failed, not the page" };
    case "server_error":
      return { action: "keep", reason: "5xx: the site's problem, retried next pass" };
    case "unexpected_status":
      return { action: "keep", reason: "1xx/3xx without a usable Location: indeterminate" };
    case "timeout":
      return { action: "keep", reason: "timed out: says nothing about the page" };
    case "transport_error":
      return { action: "keep", reason: "DNS/connection/TLS error: says nothing about the page" };
    default: {
      const unreachable: never = category;
      return { action: "keep", reason: `unclassified (${String(unreachable)})` };
    }
  }
}

/** One row of the report, before anything is written. */
export interface PlannedExpiry {
  id: string;
  company: string;
  title: string;
  apply_url: string;
  category: Category;
  action: LinkAction;
  reason: string;
}

export interface ExpiryPlan {
  expire: PlannedExpiry[];
  blocked: PlannedExpiry[];
  keep: PlannedExpiry[];
  /** Rows whose category this pass has no decision for: reported, never acted on. */
  unclassified: PlannedExpiry[];
}

export function planExpiries(
  results: ReadonlyArray<{ id: string; company: string; title: string; apply_url?: string; originalUrl?: string; category: Category }>
): ExpiryPlan {
  const plan: ExpiryPlan = { expire: [], blocked: [], keep: [], unclassified: [] };
  for (const r of results) {
    const decision = decideLinkAction(r.category);
    const row: PlannedExpiry = {
      id: r.id,
      company: r.company,
      title: r.title,
      apply_url: r.apply_url ?? r.originalUrl ?? "",
      category: r.category,
      action: decision.action,
      reason: decision.reason,
    };
    if (decision.reason.startsWith("unclassified")) plan.unclassified.push(row);
    else if (decision.action === "expire") plan.expire.push(row);
    else if (decision.action === "blocked") plan.blocked.push(row);
    else plan.keep.push(row);
  }
  return plan;
}

/**
 * The guard on the write path: a pass that would expire more than `share` of what it read stops unless it is
 * told not to. A bad DNS day or a board that starts 403-ing its whole catalogue must not empty a source.
 */
/**
 * The two-arm guard (28 Dec 2026).
 *
 * The pass used to refuse to expire more than 5% of what it read, and that one number was asked to do two jobs: catch
 * a broken checker, and stop a mass delete. Against the freshest rows it did both (22 gone of 500 on 21 Dec). Against
 * the stalest rows, which the pass deliberately reads since 22 Dec, 5% can never be met - the cohort is chosen for
 * being dead - so the guard stopped the correction instead of the accident, and four consecutive fires expired
 * nothing.
 *
 * The two jobs are now measured on the two populations that answer them:
 *
 *   - the CONTROL arm reads a small random sample of recently-seen rows. Those are rows a board listed recently, so
 *     their dead rate is what a broken checker looks like, not what rot looks like. A control sample over 5% means
 *     the checker or the corpus is broken, and the whole run stops.
 *   - the STALE arm reads the oldest rows, and is bounded by a hard ceiling rather than by a share. Above the ceiling
 *     something changed in the world (a source died, a host rotated its URLs) and the run stops and says so.
 *
 * Neither arm is bypassable by a flag: the ceiling is what a run reports rather than what a run overrides.
 */
export const CONTROL_SHARE = 0.05;
export const STALE_SHARE_CAP = 0.4;

export type GuardArm = 'control' | 'cap' | 'nothing-read' | null;

export interface PassVerdict {
  allowed: boolean;
  controlShare: number;
  staleShare: number;
  /** Which arm stopped the run, or null when it passed. */
  stop: GuardArm;
  reason: string;
}

export function passVerdict(input: {
  controlExpire: number;
  controlRead: number;
  staleExpire: number;
  staleRead: number;
}): PassVerdict {
  const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
  const controlShare = input.controlRead > 0 ? input.controlExpire / input.controlRead : 0;
  const staleShare = input.staleRead > 0 ? input.staleExpire / input.staleRead : 0;
  if (input.controlRead <= 0) {
    return {
      allowed: false, controlShare, staleShare, stop: 'control',
      reason: 'no control sample was read: a broken checker cannot be told from a rotten tail, so nothing is expired',
    };
  }
  if (controlShare > CONTROL_SHARE) {
    return {
      allowed: false, controlShare, staleShare, stop: 'control',
      reason: `the control sample expired ${input.controlExpire} of ${input.controlRead} (${pct(controlShare)}), over the ${pct(CONTROL_SHARE)} share: the checker or the corpus is broken, so the whole run stops`,
    };
  }
  if (input.staleRead <= 0) {
    return { allowed: false, controlShare, staleShare, stop: 'nothing-read', reason: 'nothing was read on the stale arm' };
  }
  if (staleShare > STALE_SHARE_CAP) {
    return {
      allowed: false, controlShare, staleShare, stop: 'cap',
      reason: `the stale cohort expired ${input.staleExpire} of ${input.staleRead} (${pct(staleShare)}), over the ${pct(STALE_SHARE_CAP)} ceiling: something changed in the world, so the run stops and says so`,
    };
  }
  return {
    allowed: true, controlShare, staleShare, stop: null,
    reason: `control ${input.controlExpire} of ${input.controlRead} (${pct(controlShare)}) is inside the ${pct(CONTROL_SHARE)} share; stale ${input.staleExpire} of ${input.staleRead} (${pct(staleShare)}) is inside the ${pct(STALE_SHARE_CAP)} ceiling`,
  };
}

export function safetyVerdict(
  expireCount: number,
  readCount: number,
  share = 0.05
): { allowed: boolean; share: number; reason: string } {
  if (readCount <= 0) return { allowed: false, share: 0, reason: "nothing was read" };
  const actual = expireCount / readCount;
  return {
    allowed: actual <= share,
    share: actual,
    reason:
      actual <= share
        ? `${expireCount} of ${readCount} (${(actual * 100).toFixed(1)}%) is inside the ${(share * 100).toFixed(0)}% share`
        : `${expireCount} of ${readCount} (${(actual * 100).toFixed(1)}%) is over the ${(share * 100).toFixed(0)}% share`,
  };
}
