/**
 * The Radar snapshot rebuild, as a function rather than a script body, so the failure paths can be tested.
 *
 * Two ways to read the grouped counts:
 *  - PostgREST rpc('radar_location_groups'), the ordinary path, which the route and CI use.
 *  - the Supabase Management API query endpoint, used when the RPC would sit too close to the authenticator role's
 *    15s statement_timeout. Measured 2026-12-11: the aggregate takes 12.5-14.7s through PostgREST, which is luck
 *    rather than margin. The Management API has no such limit, so the ingest writer prefers it when a PAT is present.
 *
 * The invariant both paths share: a rebuild that could not read the groups writes nothing. A stale snapshot with an
 * old captured_at is usable; a half-computed one with a fresh timestamp is a lie.
 */
import { buildRadarPayloadFromGroups, type RadarGroup } from './radarAggregate';

export interface RadarRefreshResult {
  ok: boolean;
  reason?: string;
  wrote: boolean;
  totalActive: number;
  cities: number;
  capturedAt: Date;
}

export interface RadarRefreshDeps {
  /** Reads the grouped counts. Must throw rather than return a partial result. */
  readGroups: () => Promise<RadarGroup[]>;
  /** Latest ingest run's finished_at, or null. Best effort. */
  readDataAsOf?: () => Promise<string | null>;
  /** Writes the snapshot. Returns false when the row was refused. */
  write: (payload: any, capturedAt: Date) => Promise<boolean>;
  now?: () => Date;
}

export async function runRadarRefresh(deps: RadarRefreshDeps): Promise<RadarRefreshResult> {
  // Read time, not write time. Taken before the read so a slow rebuild reports its real age.
  const capturedAt = (deps.now ?? (() => new Date()))();
  const base = { totalActive: 0, cities: 0, capturedAt, wrote: false };

  let groups: RadarGroup[];
  try {
    groups = await deps.readGroups();
  } catch (err: any) {
    // Nothing is written. The previous row and its captured_at stay exactly as they were.
    return { ...base, ok: false, reason: err?.message || String(err) };
  }

  if (!Array.isArray(groups) || groups.length === 0) {
    return { ...base, ok: false, reason: 'the grouped read returned no rows' };
  }

  let dataAsOf: string | null = null;
  if (deps.readDataAsOf) {
    try {
      dataAsOf = await deps.readDataAsOf();
    } catch {
      dataAsOf = null;
    }
  }

  const payload = buildRadarPayloadFromGroups(groups, { capturedAt, dataAsOf });
  if (!(payload.header.totalActive > 0)) {
    return { ...base, ok: false, reason: 'the aggregate was empty' };
  }

  const wrote = await deps.write(payload, capturedAt);
  return {
    ok: wrote,
    reason: wrote ? undefined : 'the snapshot row was refused',
    wrote,
    totalActive: payload.header.totalActive,
    cities: payload.cities.length,
    capturedAt,
  };
}

/**
 * Reads the grouped counts through the Supabase Management API. Throws on any non-200, including 401, so a bad or
 * expired token can never be mistaken for an empty aggregate.
 */
export async function fetchRadarGroupsViaManagementApi(opts: {
  token: string;
  projectRef: string;
  fetchImpl?: typeof fetch;
}): Promise<RadarGroup[]> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(`https://api.supabase.com/v1/projects/${opts.projectRef}/database/query`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query: 'select public.radar_location_groups() as groups' }),
  });

  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Management API ${res.status}: ${text.slice(0, 200)}`);
  }

  let rows: any;
  try {
    rows = JSON.parse(text);
  } catch {
    throw new Error('Management API returned a body that is not JSON');
  }
  const groups = Array.isArray(rows) ? rows[0]?.groups : undefined;
  if (!Array.isArray(groups)) {
    throw new Error('Management API did not return the grouped array');
  }
  return groups as RadarGroup[];
}

/** The project ref from the Supabase URL, for callers that only have the URL. */
export function projectRefFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  const m = /^https?:\/\/([a-z0-9]+)\.supabase\.co/i.exec(url.trim());
  return m ? m[1] : null;
}

export type RadarReadPath = 'management-api' | 'postgrest';

/**
 * Which read path the rebuild takes, or why it must not run.
 *
 * The PostgREST path measures 12.5-14.7s against the authenticator role's 15s statement_timeout. That is luck, not
 * margin, so a production run must not quietly fall back to it: a job that fails loudly is better than one that
 * intermittently writes a snapshot and sometimes does not. Locally the fallback is fine; in CI it needs a deliberate
 * RADAR_ALLOW_POSTGREST=1 to be taken.
 */
export function chooseRadarReadPath(
  env: Record<string, string | undefined>
): { path: RadarReadPath } | { error: string } {
  const hasToken = Boolean(env.SUPABASE_ACCESS_TOKEN && env.SUPABASE_ACCESS_TOKEN.trim());
  if (hasToken) return { path: 'management-api' };
  const inCI = env.GITHUB_ACTIONS === 'true' || env.CI === 'true';
  if (inCI && env.RADAR_ALLOW_POSTGREST !== '1') {
    return {
      error:
        'refusing the PostgREST read path in CI: the grouped aggregate measures 12.5-14.7s against the authenticator ' +
        "role's 15s statement_timeout, so this run would be a coin flip. Set SUPABASE_ACCESS_TOKEN (the sbp_ personal " +
        'access token) so the rebuild uses the Management API, or set RADAR_ALLOW_POSTGREST=1 to accept the risk on purpose.',
    };
  }
  return { path: 'postgrest' };
}
