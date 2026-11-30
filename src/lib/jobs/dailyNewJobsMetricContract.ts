/**
 * Row 39: offline metric contract for "new jobs today". Pure and UNWIRED: nothing in /api/stats, the
 * landing pill or ingestion imports this. Definitions: docs/proposed/row39_daily_new_jobs_metric.md.
 *
 * Window is explicit: [startInclusive, endExclusive) as absolute instants (pass UTC ISO strings ending in Z).
 * canonicalKey is an INPUT: this module does not implement canonical dedupe. A null key means "no canonical
 * rule", and such a row is never collapsed with another.
 */
export interface MetricWindow {
  startInclusive: string;
  endExclusive: string;
}

/** A listing seen in a source run. */
export interface FetchObservation {
  sourceId: string;
  sourceJobId: string;
  seenAt: string;
}

/** A public.jobs row as the metric sees it. createdAt is never written on update (insert-only). */
export interface JobRow {
  id: string;
  sourceId: string;
  sourceJobId: string;
  createdAt: string;
  isActive: boolean;
  status: string;
  canonicalKey: string | null;
}

export interface DailyNewJobsMetrics {
  /** Observations seen in the window, including repeats. */
  fetchObservations: number;
  /** Observations of a source identity whose row already existed (older row, or a repeat today). */
  updates: number;
  /** Current visible-listing model: active rows created in the window. */
  visibleListingsCreated: number;
  /** Active rows created in the window that are the first row ever for their canonical role. */
  retainedArrivals: number;
  /** Active rows created in the window whose role is already active on a different board. */
  crossBoardDuplicates: number;
  /** Active rows created in the window whose role existed before (expired, or same board under a new id). */
  reposts: number;
}

const ms = (iso: string) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`invalid instant: ${iso}`);
  return t;
};
const identity = (sourceId: string, sourceJobId: string) => `${sourceId}\u0000${sourceJobId}`;
const isLive = (r: JobRow) => r.isActive && r.status === "active";

export function computeDailyNewJobsMetrics(
  rows: JobRow[],
  observations: FetchObservation[],
  window: MetricWindow
): DailyNewJobsMetrics {
  const start = ms(window.startInclusive);
  const end = ms(window.endExclusive);
  if (!(start < end)) throw new Error("window must satisfy startInclusive < endExclusive");
  const inWindow = (iso: string) => ms(iso) >= start && ms(iso) < end;

  const byIdentity = new Map(rows.map((r) => [identity(r.sourceId, r.sourceJobId), r]));
  const created = new Set<string>();
  let fetchObservations = 0;
  let updates = 0;
  for (const o of [...observations].sort((a, b) => ms(a.seenAt) - ms(b.seenAt))) {
    if (!inWindow(o.seenAt)) continue;
    fetchObservations++;
    const key = identity(o.sourceId, o.sourceJobId);
    const row = byIdentity.get(key);
    if (!row) continue; // seen but not stored (filtered/rejected): neither update nor creation
    if (inWindow(row.createdAt) && !created.has(key)) created.add(key);
    else updates++;
  }

  const ordered = [...rows].sort((a, b) => ms(a.createdAt) - ms(b.createdAt) || a.id.localeCompare(b.id));
  let visibleListingsCreated = 0;
  let retainedArrivals = 0;
  let crossBoardDuplicates = 0;
  let reposts = 0;
  ordered.forEach((r, i) => {
    if (!inWindow(r.createdAt) || !isLive(r)) return;
    visibleListingsCreated++;
    const priors = r.canonicalKey === null ? [] : ordered.slice(0, i).filter((p) => p.canonicalKey === r.canonicalKey);
    if (priors.length === 0) retainedArrivals++;
    else if (priors.some((p) => isLive(p) && p.sourceId !== r.sourceId)) crossBoardDuplicates++;
    else reposts++;
  });

  return { fetchObservations, updates, visibleListingsCreated, retainedArrivals, crossBoardDuplicates, reposts };
}
