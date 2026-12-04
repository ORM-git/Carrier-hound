/**
 * Row 25: per-source capture of raw response bodies for snapshots (see src/lib/ingestion/rawSourceSnapshot.ts).
 *
 * politeFetchJson records a body only while a capture is active for the current async context, so
 * concurrently processed sources never mix bodies and ingestion without the flag is untouched.
 * Only the body, the response URL, the Content-Type value and the fetch time are kept; no headers,
 * cookies or request options.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import {
  writeRawSourceSnapshot,
  type RawSnapshotConfig,
  type RawSnapshotResult,
  type SnapshotRpcClient,
} from "../../src/lib/ingestion/rawSourceSnapshot";

export interface CapturedBody {
  url: string;
  contentType: string | null;
  fetchedAt: Date;
  body: Uint8Array;
}

interface CaptureState {
  items: CapturedBody[];
  max: number;
  dropped: number;
}

const store = new AsyncLocalStorage<CaptureState>();

export const rawCaptureActive = () => store.getStore() !== undefined;

export function captureRawBody(url: string, contentType: string | null, body: Uint8Array): void {
  const state = store.getStore();
  if (!state) return;
  if (state.items.length >= state.max) {
    state.dropped++;
    return;
  }
  state.items.push({ url, contentType, fetchedAt: new Date(), body });
}

export interface RawCapture {
  readonly captured: CapturedBody[];
  readonly dropped: number;
  run<T>(fn: () => Promise<T>): Promise<T>;
}

/** One capture per source; at most `max` bodies are kept (the rest are counted as dropped). */
export function createRawCapture(max = 25): RawCapture {
  const state: CaptureState = { items: [], max, dropped: 0 };
  return {
    get captured() { return state.items; },
    get dropped() { return state.dropped; },
    run: (fn) => store.run(state, fn),
  };
}

/** Same adapter (prototype-inherited), but fetchJobs runs inside the capture scope. */
export function withRawCapture<A extends { fetchJobs(source: any, ctx?: any): Promise<any> }>(adapter: A, capture: RawCapture): A {
  const wrapped = Object.create(adapter) as A;
  wrapped.fetchJobs = (source: any, ctx?: any) => capture.run(() => adapter.fetchJobs(source, ctx));
  return wrapped;
}

/** Runs fn with capture on and returns what it captured. */
export async function runWithRawCapture<T>(fn: () => Promise<T>, max = 25): Promise<{ result: T; captured: CapturedBody[]; dropped: number }> {
  const capture = createRawCapture(max);
  const result = await capture.run(fn);
  return { result, captured: capture.captured, dropped: capture.dropped };
}

export interface SnapshotTotals {
  written: number;
  duplicate: number;
  skipped: number;
  failed: number;
}

export const emptySnapshotTotals = (): SnapshotTotals => ({ written: 0, duplicate: 0, skipped: 0, failed: 0 });

/** Writes every captured body; never throws. Adds to `totals` and returns per-body results for the run log. */
export async function writeCapturedSnapshots(
  client: SnapshotRpcClient,
  sourceKey: string,
  capture: { captured: CapturedBody[]; dropped: number },
  cfg: RawSnapshotConfig,
  totals: SnapshotTotals,
  ingestionRunId: string | null = process.env.GITHUB_RUN_ID || null
): Promise<RawSnapshotResult[]> {
  const results: RawSnapshotResult[] = [];
  for (const c of capture.captured) {
    const r = await writeRawSourceSnapshot(
      client,
      { sourceKey, sourceUrl: c.url, contentType: c.contentType, fetchedAt: c.fetchedAt, body: c.body, ingestionRunId },
      cfg
    );
    results.push(r);
    if (r.status === "written") totals.written++;
    else if (r.status === "duplicate") totals.duplicate++;
    else if (r.status === "skipped") totals.skipped++;
    else totals.failed++;
  }
  totals.skipped += capture.dropped;
  return results;
}
