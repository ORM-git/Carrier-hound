/**
 * The radar refresh's grouped read over a direct database connection (27 Dec 2026).
 *
 * `public.radar_location_groups()` is the cheap way to read the corpus: one statement that collapses ~731k active
 * jobs into ~101k location groups. The refresh reaches it through `supabase.rpc`, which is PostgREST, and
 * PostgREST connects as `authenticator` with `statement_timeout = 15s` (migration `20261105c_database_safety.sql`;
 * `docs/statement-timeouts.md` measured it at 15.8 s with a probe that returned `15s` as `service_role`). A grouped
 * read that needs longer than that comes back as 57014, and the refresh falls back to walking the corpus in keyed
 * pages over the user-facing route - the 15 to 16 minute rebuild.
 *
 * The 15 s ceiling is not ours to move: it is what stops one slow query from holding a connection the feed needs.
 * A maintenance read belongs on a connection of its own, so this builds one: a `psql` invocation against the
 * project's direct connection string, with a session-local statement timeout the read can be measured against, and
 * it returns the same group shape the RPC path produces so the payload builder does not care which path answered.
 *
 * Nothing here runs unless a connection string is configured. Without one the refresh behaves exactly as it did
 * before: the RPC, then the paged walk.
 */

/**
 * Session-local ceiling for this read. 300 s, not 120: the refresh run of 27 Dec 2026 (52069946777) was cancelled at
 * 57014 after ~120 s on 731,956 units, so 120 is the ceiling that is already cutting it, not the headroom above it.
 * Still well under the job's 35 minutes.
 */
export const DIRECT_READ_STATEMENT_TIMEOUT = "300s";

/**
 * One statement, one row: the function's rows as a JSON array, which is the only thing psql has to hand back.
 * `set statement_timeout` and the select travel in one `-c`, so the setting cannot outlive the connection.
 */
export const DIRECT_READ_SQL = `set statement_timeout = '${DIRECT_READ_STATEMENT_TIMEOUT}'; select coalesce(json_agg(g), '[]'::json)::text from public.radar_location_groups() g;`;

/** ~101k groups of four short strings and two counts. Large enough that a full corpus is never truncated. */
export const DIRECT_READ_MAX_BUFFER = 256 * 1024 * 1024;

/** Same names the repo's other direct-database tooling reads (`.github/workflows/plan-regression.yml`). */
export const DIRECT_READ_DSN_VARS = ["SUPABASE_DB_URL", "DATABASE_URL"] as const;

export interface RadarDirectGroup {
  location: string | null;
  country_code: string | null;
  remote_scope: string | null;
  remote_eligibility: string | null;
  total: number;
  verified: number;
}

export type DirectReadFailure = "no-db-url" | "psql-missing" | "psql-error" | "bad-json" | "not-array" | "empty";

export type DirectReadOutcome =
  | { groups: RadarDirectGroup[]; reason: "ok"; dsnVar: string }
  | { groups: null; reason: DirectReadFailure; dsnVar?: string; detail?: string };

/**
 * The injected process runner: `psql` in production, a stub in the test. Typed here so this module needs no
 * `node:child_process` import and stays safe to import from anywhere the app is built.
 */
export type PsqlExec = (
  file: string,
  args: string[],
  options: { maxBuffer: number; timeout: number },
) => Promise<{ stdout: string | Buffer; stderr?: string | Buffer }>;

/** The first configured connection string, and the name it came from, so the log says which one answered. */
export function pickDirectDsn(
  env: Record<string, string | undefined> = process.env,
): { name: string; value: string } | null {
  for (const name of DIRECT_READ_DSN_VARS) {
    const value = env?.[name];
    if (typeof value === "string" && value.trim().length > 0) return { name, value: value.trim() };
  }
  return null;
}

/**
 * A connection string or a password must never reach the job log. psql's own errors can quote the conninfo, so
 * anything shaped like one is replaced before the text is kept.
 */
export function redactDsn(text: string): string {
  return String(text ?? "")
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, "postgres://<redacted>")
    .replace(/password\s*=\s*\S+/gi, "password=<redacted>");
}

/**
 * The function's rows, as the builder wants them. Accepts `total_count`/`verified_count` as well as
 * `total`/`verified`: the applied function returns the first pair, the `RETURNS TABLE` names are the second, and
 * reading the wrong one summed zeros for a night on 12 Dec. Returns null when the payload is not an array or a row
 * has no usable counts - a wrong count is worse than a fallback.
 */
export function parseDirectGroups(stdout: string | Buffer): RadarDirectGroup[] | null {
  const text = String(stdout ?? "").trim();
  if (text.length === 0) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const rows: RadarDirectGroup[] = [];
  for (const g of parsed as any[]) {
    const total = Number(g?.total_count ?? g?.total);
    const verified = Number(g?.verified_count ?? g?.verified);
    if (!Number.isFinite(total) || !Number.isFinite(verified)) return null;
    rows.push({
      location: (g?.location ?? null) as string | null,
      country_code: (g?.country_code ?? null) as string | null,
      remote_scope: (g?.remote_scope ?? null) as string | null,
      remote_eligibility: (g?.remote_eligibility ?? null) as string | null,
      total,
      verified,
    });
  }
  return rows;
}

/** One log line per run, whatever happened, so the run's own log says which path answered and why not. */
export function directReadLine(outcome: DirectReadOutcome): string {
  if (outcome.reason === "ok") {
    return `direct read ok groups=${outcome.groups.length} dsn=${outcome.dsnVar}`;
  }
  const dsn = outcome.dsnVar ? ` dsn=${outcome.dsnVar}` : "";
  const detail = outcome.detail ? `: ${outcome.detail}` : "";
  return `direct read unavailable (reason=${outcome.reason}${dsn})${detail}`;
}

export async function readLocationGroupsDirect(
  exec: PsqlExec,
  env: Record<string, string | undefined> = process.env,
): Promise<DirectReadOutcome> {
  const dsn = pickDirectDsn(env);
  if (!dsn) return { groups: null, reason: "no-db-url" };

  let stdout: string;
  try {
    const result = await exec(
      "psql",
      ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", dsn.value, "-c", DIRECT_READ_SQL],
      { maxBuffer: DIRECT_READ_MAX_BUFFER, timeout: 300_000 },
    );
    stdout = String(result?.stdout ?? "");
  } catch (err: any) {
    if (String(err?.code ?? "") === "ENOENT") {
      return { groups: null, reason: "psql-missing", dsnVar: dsn.name };
    }
    const stderr = String(err?.stderr ?? err?.message ?? "");
    const first = redactDsn(stderr).split("\n").map((l) => l.trim()).filter(Boolean)[0] ?? "";
    return { groups: null, reason: "psql-error", dsnVar: dsn.name, detail: first.slice(0, 240) };
  }

  const groups = parseDirectGroups(stdout);
  if (groups === null) {
    return {
      groups: null,
      reason: "bad-json",
      dsnVar: dsn.name,
      detail: `output was not a group array: ${redactDsn(stdout).slice(0, 120)}`,
    };
  }
  if (groups.length === 0) return { groups: null, reason: "empty", dsnVar: dsn.name };
  return { groups, reason: "ok", dsnVar: dsn.name };
}
