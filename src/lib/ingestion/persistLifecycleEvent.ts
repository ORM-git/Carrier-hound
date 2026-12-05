/**
 * Row 35 wiring writer: append one LifecycleEvent through the
 * record_job_lifecycle_event RPC (owner SQL 20261201f_job_lifecycle_events.sql, held).
 * Same rule as the row 78 evidence writer: persistence must never break ingestion -
 * nothing here throws; every failure returns { ok: false, error } for the caller to log.
 */
import type { LifecycleEvent } from "./lifecycleEvents";

export type PersistLifecycleResult = { ok: true; id: string | null } | { ok: false; error: string };

export interface LifecycleRpcClient {
  rpc: (name: string, args: { p: LifecycleEvent }) => PromiseLike<{ data?: unknown; error?: unknown }>;
}

export async function persistLifecycleEvent(client: LifecycleRpcClient, event: LifecycleEvent): Promise<PersistLifecycleResult> {
  try {
    const { data, error } = await client.rpc("record_job_lifecycle_event", { p: event });
    if (error) {
      const message =
        typeof error === "object" && error !== null && "message" in error
          ? String((error as { message: unknown }).message)
          : String(error);
      return { ok: false, error: message };
    }
    return { ok: true, id: typeof data === "string" ? data : null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}
