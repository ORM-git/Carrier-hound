import { deriveSeenMembership, type FetchedKey, type ResolvedJob } from "./seenMembership";
import { persistSeenBatches, persistSeenSummary, type SeenAccounting, type SeenRpcClient, type SeenSummaryClient } from "./persistSeenBatch";

export interface SeenHookInput {
  /** Must be explicitly true. Default off: no ids are read and no RPC is called. */
  enabled: boolean;
  evidenceSource: string;
  fetchId: string | null;
  fetchComplete: boolean;
  at: string;
  fetched: readonly FetchedKey[];
  resolved: readonly ResolvedJob[];
  cap: number;
  maxRetries?: number;
}
export type SeenHookResult =
  | { ran: false; reason: "disabled" }
  | { ran: true; membership: ReturnType<typeof deriveSeenMembership>; accounting: SeenAccounting; summary: { ok: true; seenSetComplete: boolean } | { ok: false } };

/** Never throws. Seen-set completeness additionally requires that nothing fetched is unattributed. */
export async function runSeenHook(client: SeenRpcClient & SeenSummaryClient, i: SeenHookInput): Promise<SeenHookResult> {
  if (i.enabled !== true) return { ran: false, reason: "disabled" };
  const membership = deriveSeenMembership(i.evidenceSource, i.fetched, i.resolved);
  const accounting = await persistSeenBatches(client, {
    fetchId: i.fetchId, fetchComplete: i.fetchComplete, at: i.at, jobIds: membership.jobIds,
    unattributed: membership.unattributed, cap: i.cap, maxRetries: i.maxRetries,
  });
  // Persist the accounting once, even when incomplete, so a reader never has to infer completeness.
  const summary = await persistSeenSummary(client, accounting);
  return { ran: true, membership, accounting, summary };
}

/** Explicit opt-in only: exactly "1". Anything else, including unset, is off. */
export function seenHookEnabled(env: Record<string, string | undefined>): boolean {
  return env.INGEST_SEEN_HOOK === "1";
}
