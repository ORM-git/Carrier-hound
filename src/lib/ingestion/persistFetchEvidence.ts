/**
 * Row 78 persistence slice (unwired): write one FetchEvidence row through the
 * record_job_fetch_evidence RPC (owner SQL 20261201d_job_fetch_evidence.sql, held).
 * Persistence must never break ingestion: nothing here throws; every failure
 * returns { ok: false, error } for the caller to log.
 *
 * Wiring points when a later PR adopts it: scripts/ingest.ts after each board fetch
 * (pipeline "ts") and scripts/scraper/run_ingestion.py (pipeline "python"), which
 * build the same fetch-evidence-v1 object this module forwards verbatim.
 */
import type { FetchEvidence } from "./fetchEvidence";

export type PersistResult = { ok: true; id: string | null } | { ok: false; error: string };

export interface EvidenceRpcClient {
  rpc: (name: string, args: { p: FetchEvidence }) => PromiseLike<{ data?: unknown; error?: unknown }>;
}

export async function persistFetchEvidence(client: EvidenceRpcClient, evidence: FetchEvidence): Promise<PersistResult> {
  try {
    const { data, error } = await client.rpc("record_job_fetch_evidence", { p: evidence });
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
