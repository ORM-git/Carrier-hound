// Admin-editable runtime controls for AI (kill switch, daily token cap, concurrency).
// Rules (owner-approved): the environment value is the fallback on ANY database problem; the table not existing changes nothing;
// the kill switch can only ADD a disable (env true always wins); limits are min(env, table) so the table can only tighten; values are cached 30s per isolate as plain data (no promises held).
export const RUNTIME_CONTROL_KEYS = ["ai_disabled", "ai_daily_token_cap", "ai_max_concurrency"] as const;
export type RuntimeControlKey = (typeof RUNTIME_CONTROL_KEYS)[number];
export type RuntimeControls = Partial<Record<RuntimeControlKey, boolean | number>>;

export const CONTROLS_CACHE_MS = 30_000;
export const CONTROLS_READ_TIMEOUT_MS = 800;
export const TOKEN_CAP_MAX = 1_000_000_000;
export const CONCURRENCY_MAX = 1_000;

let cache: { at: number; value: RuntimeControls } | null = null;

export function _resetRuntimeControlsCache(): void {
  cache = null;
}

/** Returns the validated control value, or undefined when it is not acceptable for that key. */
export function validateControl(key: string, raw: unknown): boolean | number | undefined {
  if (key === "ai_disabled") return typeof raw === "boolean" ? raw : undefined;
  if (key === "ai_daily_token_cap" || key === "ai_max_concurrency") {
    const max = key === "ai_daily_token_cap" ? TOKEN_CAP_MAX : CONCURRENCY_MAX;
    return typeof raw === "number" && Number.isInteger(raw) && raw > 0 && raw <= max ? raw : undefined;
  }
  return undefined;
}

/** Reads the table. Never throws; any failure (missing table, network, bad rows) yields {}. Cached 30s. */
export async function loadRuntimeControls(client: any, now: number = Date.now()): Promise<RuntimeControls> {
  if (cache && now - cache.at < CONTROLS_CACHE_MS && now >= cache.at) return cache.value;
  let value: RuntimeControls = {};
  try {
    if (client && typeof client.from === "function") {
      // Bounded wait: a slow read must never slow an AI request. On timeout the env values apply.
      let readTimer: ReturnType<typeof setTimeout> | undefined;
      const res: any = await Promise.race([
        client.from("admin_runtime_controls").select("key,value"),
        new Promise((resolve) => { readTimer = setTimeout(() => resolve({ data: null, error: { message: "timeout" } }), CONTROLS_READ_TIMEOUT_MS); }),
      ]);
      if (readTimer !== undefined) clearTimeout(readTimer);
      const rows = res && !res.error && Array.isArray(res.data) ? res.data : [];
      for (const r of rows) {
        const v = validateControl(String(r?.key), r?.value);
        if (v !== undefined) (value as Record<string, boolean | number>)[String(r.key)] = v;
      }
    }
  } catch {
    value = {};
  }
  cache = { at: now, value };
  return value;
}

export function effectiveDisabled(envDisabled: boolean, c: RuntimeControls): boolean {
  return envDisabled || c.ai_disabled === true;
}

/** The table can only tighten a limit: the effective value is min(env, table). */
export function effectiveNumber(envValue: number, c: RuntimeControls, key: "ai_daily_token_cap" | "ai_max_concurrency"): number {
  const v = c[key];
  return typeof v === "number" ? Math.min(envValue, v) : envValue;
}
