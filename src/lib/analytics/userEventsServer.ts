// Server-side validation for POST /api/events. Everything from the client is untrusted: only allowlisted event types,
// bounded sizes, and sanitized property shapes reach the database. The user id comes from the session token, never the body.
export const USER_EVENT_TYPES = ["feed_impression", "login", "job_click", "filter_change", "search"] as const;
export type UserEventType = (typeof USER_EVENT_TYPES)[number];

export const MAX_EVENTS_PER_REQUEST = 25;
export const MAX_EVENTS_BODY_BYTES = 32 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCES = new Set(["recommended", "search"]);

export interface CleanEvent { event_type: UserEventType; path: string | null; session_id: string | null; properties: Record<string, unknown>; client_ts: string | null }

const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : null);

function cleanFilters(v: unknown): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  let n = 0;
  for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
    if (n >= 30) break;
    if (!/^[A-Za-z0-9_.-]{1,40}$/.test(k)) continue;
    if (typeof val === "string") { out[k] = val.slice(0, 200); n++; }
    else if (typeof val === "number" || typeof val === "boolean") { out[k] = String(val); n++; }
    else if (Array.isArray(val)) { out[k] = val.filter((x) => typeof x === "string" || typeof x === "number").slice(0, 20).map((x) => String(x).slice(0, 100)); n++; }
  }
  return out;
}

export function cleanEvent(raw: unknown): CleanEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const e = raw as Record<string, unknown>;
  if (!USER_EVENT_TYPES.includes(e.type as UserEventType)) return null;
  const type = e.type as UserEventType;
  const p = (e.properties && typeof e.properties === "object" && !Array.isArray(e.properties) ? e.properties : {}) as Record<string, unknown>;
  const path = str(e.path, 200);
  if (path !== null && !path.startsWith("/")) return null;
  let properties: Record<string, unknown> = {};
  if (type === "feed_impression") {
    const ids = Array.isArray(p.jobIds) ? p.jobIds.filter((x): x is string => typeof x === "string" && UUID.test(x)).slice(0, 100) : [];
    properties = {
      source: SOURCES.has(String(p.source)) ? p.source : "unknown",
      page: Number.isInteger(p.page) ? Math.max(1, Math.min(1000, p.page as number)) : null,
      pageSize: Number.isInteger(p.pageSize) ? Math.max(1, Math.min(200, p.pageSize as number)) : null,
      shownCount: ids.length, totalCount: Number.isInteger(p.totalCount) ? Math.max(0, p.totalCount as number) : null,
      jobIds: ids, filters: cleanFilters(p.filters),
    };
  } else if (type === "job_click") {
    const jobId = typeof p.jobId === "string" && UUID.test(p.jobId) ? p.jobId : null;
    if (!jobId) return null;
    properties = { jobId, target: str(p.target, 40) };
  } else if (type === "login") {
    properties = { signInAt: str(p.signInAt, 40), provider: str(p.provider, 40) };
  } else if (type === "filter_change") {
    properties = { filters: cleanFilters(p.filters) };
  } else if (type === "search") {
    const q = str(p.query, 200);
    if (!q || !q.trim()) return null;
    properties = { query: q.trim() };
  }
  const ts = typeof e.clientTs === "string" && !Number.isNaN(Date.parse(e.clientTs)) ? new Date(e.clientTs).toISOString() : null;
  return { event_type: type, path, session_id: str(e.sessionId, 64), properties, client_ts: ts };
}

export function cleanBatch(body: unknown): CleanEvent[] {
  const list = body && typeof body === "object" && Array.isArray((body as any).events) ? ((body as any).events as unknown[]) : [];
  return list.slice(0, MAX_EVENTS_PER_REQUEST).map(cleanEvent).filter((x): x is CleanEvent => x !== null);
}

/** Writes cleaned events for one verified user. user_id comes from the caller's verified session only, never from the body. */
export async function insertUserEvents(admin: any, userId: string, events: CleanEvent[]): Promise<{ code?: string; message?: string } | null> {
  const rows = events.map((e) => ({ ...e, user_id: userId }));
  const { error } = await admin.from("user_events").insert(rows);
  return error ?? null;
}
