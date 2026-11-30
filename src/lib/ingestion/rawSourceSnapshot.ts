/**
 * Row 25 first slice: immutable raw source snapshots (migration 20261130a, NOT APPLIED).
 *
 * Writes the exact bytes a source returned through record_raw_source_snapshot (service role only).
 * Disabled unless RAW_SOURCE_SNAPSHOTS_ENABLED=true. Never throws: every outcome is a structured result,
 * so a snapshot problem can never stop ingestion or change the job write.
 *
 * Stored: source key, optional external job id / run id, sanitized source URL, content type, fetch time,
 * mapping_version, sha256, byte length and the body. Never stored: request headers, cookies, URL
 * userinfo or credential-looking query parameters.
 */
import { createHash } from "node:crypto";

/** Hard ceiling, identical to the CHECK in 20261130a. */
export const RAW_SNAPSHOT_HARD_MAX_BYTES = 1_048_576;

export interface RawSnapshotConfig {
  enabled: boolean;
  maxBytes: number;
  /** undefined = use the database default (proposed 30 days). */
  retentionDays?: number;
  mappingVersion: string;
}

export interface RawSnapshotInput {
  sourceKey: string;
  sourceUrl: string;
  contentType: string | null | undefined;
  fetchedAt: Date;
  body: Uint8Array;
  externalJobId?: string | null;
  ingestionRunId?: string | null;
}

export type RawSnapshotResult =
  | { status: "written" | "duplicate"; snapshotId: string; sha256: string; bytes: number }
  | { status: "skipped"; reason: "disabled" | "oversized" | "empty" | "invalid_input" | "table_missing"; sha256?: string; bytes?: number; detail?: string }
  | { status: "failed"; reason: "write_error"; sha256: string; bytes: number; detail: string };

const SECRET_PARAM = /key|token|secret|sig|auth|pass|session|cookie|credential|app_id/i;
const CONTENT_TYPE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+(\s*;\s*[a-z0-9_.-]+=[^;,\s]{1,60})*$/i;

const intEnv = (v: string | undefined) => (v && /^\d+$/.test(v.trim()) ? Number(v.trim()) : undefined);

export function rawSnapshotConfig(env: Record<string, string | undefined> = process.env): RawSnapshotConfig {
  const max = intEnv(env.RAW_SOURCE_SNAPSHOT_MAX_BYTES);
  const days = intEnv(env.RAW_SOURCE_SNAPSHOT_RETENTION_DAYS);
  const sha = (env.GITHUB_SHA || "").trim().slice(0, 12);
  return {
    enabled: env.RAW_SOURCE_SNAPSHOTS_ENABLED === "true",
    // the cap can only be lowered from the hard ceiling, never raised past it
    maxBytes: max && max >= 1 ? Math.min(max, RAW_SNAPSHOT_HARD_MAX_BYTES) : RAW_SNAPSHOT_HARD_MAX_BYTES,
    retentionDays: days && days >= 1 && days <= 180 ? days : undefined,
    mappingVersion: (env.RAW_SOURCE_SNAPSHOT_MAPPING_VERSION || `ts:${sha || "local"}`).slice(0, 64),
  };
}

/** http(s) only; drops userinfo, fragment and credential-looking query parameters. Null when unusable. */
export function sanitizeSourceUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  url.username = "";
  url.password = "";
  url.hash = "";
  for (const name of Array.from(url.searchParams.keys())) if (SECRET_PARAM.test(name)) url.searchParams.delete(name);
  const out = url.toString();
  return out.length <= 2048 ? out : null;
}

/** First media type of a Content-Type header; anything unparseable becomes application/octet-stream. */
export function sanitizeContentType(raw: string | null | undefined): string {
  const first = String(raw || "").split(",")[0].trim().toLowerCase();
  return first.length <= 200 && CONTENT_TYPE.test(first) ? first : "application/octet-stream";
}

export const sha256Hex = (body: Uint8Array) => createHash("sha256").update(body).digest("hex");

const toHexBytea = (body: Uint8Array) => `\\x${Buffer.from(body).toString("hex")}`;
const short = (v?: string | null) => (typeof v === "string" && v.trim() && v.trim().length <= 200 ? v.trim() : null);

/** Minimal client shape: supabase-js `rpc`. */
export interface SnapshotRpcClient {
  rpc(fn: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message?: string; code?: string } | null }>;
}

export async function writeRawSourceSnapshot(
  client: SnapshotRpcClient,
  input: RawSnapshotInput,
  cfg: RawSnapshotConfig = rawSnapshotConfig()
): Promise<RawSnapshotResult> {
  if (!cfg.enabled) return { status: "skipped", reason: "disabled" };
  const body = input.body;
  if (!(body instanceof Uint8Array) || body.byteLength === 0) return { status: "skipped", reason: "empty", bytes: 0 };
  const bytes = body.byteLength;
  const sha256 = sha256Hex(body);
  // skipped, never truncated: a partial payload is not evidence
  if (bytes > cfg.maxBytes) return { status: "skipped", reason: "oversized", bytes, sha256, detail: `cap ${cfg.maxBytes}` };

  const sourceKey = short(input.sourceKey);
  const sourceUrl = sanitizeSourceUrl(input.sourceUrl);
  if (!sourceKey || !sourceUrl || !(input.fetchedAt instanceof Date) || isNaN(input.fetchedAt.getTime())) {
    return { status: "skipped", reason: "invalid_input", bytes, sha256 };
  }

  const args: Record<string, unknown> = {
    p_source_key: sourceKey,
    p_source_url: sourceUrl,
    p_content_type: sanitizeContentType(input.contentType),
    p_fetched_at: input.fetchedAt.toISOString(),
    p_mapping_version: cfg.mappingVersion,
    p_payload: toHexBytea(body),
    p_external_job_id: short(input.externalJobId),
    p_ingestion_run_id: short(input.ingestionRunId),
  };
  if (cfg.retentionDays) args.p_retention_days = cfg.retentionDays;

  try {
    const { data, error } = await client.rpc("record_raw_source_snapshot", args);
    if (error) {
      const msg = String(error.message || error.code || "unknown error");
      if (/PGRST202|42883|42P01|could not find|does not exist/i.test(`${error.code || ""} ${msg}`)) {
        return { status: "skipped", reason: "table_missing", bytes, sha256, detail: "migration 20261130a not applied" };
      }
      return { status: "failed", reason: "write_error", bytes, sha256, detail: msg.slice(0, 200) };
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.snapshot_id) return { status: "failed", reason: "write_error", bytes, sha256, detail: "no snapshot row returned" };
    return { status: row.created ? "written" : "duplicate", snapshotId: String(row.snapshot_id), sha256, bytes };
  } catch (err: any) {
    return { status: "failed", reason: "write_error", bytes, sha256, detail: String(err?.message || err).slice(0, 200) };
  }
}
