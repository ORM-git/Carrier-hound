/**
 * Admin runtime overrides for platform switches (Admin panel, founder PDF "kill switches" item).
 *
 * The registered flags in src/lib/flags/flags.ts are environment variables, so changing one means editing the host
 * environment and redeploying. This adds a narrow runtime write path for the switches an operator may need in a
 * hurry: an admin sets a row in public.admin_flag_overrides and the code below applies it within 30 seconds.
 *
 * Rules, all fail-open:
 *  - Only flags on RUNTIME_FLAGS are honoured. A row for any other name is ignored, so this can never quietly
 *    override a build-time or unreviewed flag.
 *  - The environment value is a one-way ceiling. Environment true is a hard kill that no row can cancel. With
 *    environment false, a row may pause and unpause; deleting the row returns to the environment value (off).
 *  - ANY problem reading the table (not applied, network, timeout, bad row) means no override at all. The switch
 *    then behaves exactly as its environment value says, which is today's behavior.
 *  - Reads are cached for 30s per server instance as plain data (no promises held), with an 800ms ceiling, so a
 *    slow database never slows a job request.
 */
import { createClient } from "@supabase/supabase-js";
import { isFlagEnabled } from "@/lib/flags/flags";

export interface RuntimeFlagDefinition {
  flag: string;
  label: string;
  /** "kill" switches are on when the platform should stop doing something. */
  kind: "kill" | "enable";
  description: string;
}

export const RUNTIME_FLAGS: readonly RuntimeFlagDefinition[] = [
  { flag: "PLATFORM_JOBS_API_PAUSED", label: "Public jobs API paused", kind: "kill",
    description: "Job search and the recommended feed answer 503 with a maintenance message. Signed-in and guest alike. OFF = normal service." },
  { flag: "PLATFORM_SIGNUPS_PAUSED", label: "New signups paused", kind: "kill",
    description: "/api/auth/signup refuses new accounts with 503. Existing accounts can still sign in. OFF = signups open." },
  { flag: "PLATFORM_ONBOARDING_PAUSED", label: "Onboarding paused", kind: "kill",
    description: "/api/onboarding refuses submissions with 503, so a half-finished onboarding can be retried later. OFF = onboarding open." },
  { flag: "PLATFORM_INGEST_PAUSED", label: "Ingestion paused", kind: "kill",
    description: "The scheduled ingest run exits at the start without fetching anything. A run already in progress is not stopped. OFF = ingest runs." },
  { flag: "PUBLIC_EDGE_CACHE_DISABLED", label: "Public edge cache off", kind: "kill",
    description: "Skips the shared edge cache for the public ticker and anonymous stats, so every call recomputes. OFF = cache in use." },
];

export const RUNTIME_FLAG_NAMES: readonly string[] = RUNTIME_FLAGS.map((f) => f.flag);

export const FLAG_OVERRIDES_CACHE_MS = 30_000;
export const FLAG_OVERRIDES_READ_TIMEOUT_MS = 800;
export const FLAG_OVERRIDES_REASON_MAX = 300;

let cache: { at: number; value: Map<string, boolean> } | null = null;

export function _resetFlagOverridesCache(): void {
  cache = null;
}

export function isRuntimeFlag(flag: string): boolean {
  return RUNTIME_FLAG_NAMES.includes(flag);
}

export function getRuntimeFlag(flag: string): RuntimeFlagDefinition | undefined {
  return RUNTIME_FLAGS.find((f) => f.flag === flag);
}

/** A switch is on/off only. Anything else for a flag outside the allowlist is not acceptable. */
export function validateOverride(flag: string, raw: unknown): boolean | undefined {
  if (!isRuntimeFlag(flag)) return undefined;
  return typeof raw === "boolean" ? raw : undefined;
}

export function cleanReason(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const t = raw.replace(/\s+/g, " ").trim();
  return t.length > 0 && t.length <= FLAG_OVERRIDES_REASON_MAX ? t : undefined;
}

/**
 * The client used when a call site does not pass one. Tests inject their own (VITEST keeps this offline).
 * No service key means no client, which reads as "no override".
 */
function defaultClient(): any {
  try {
    if (process.env.VITEST) return null;
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) return null;
    return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  } catch {
    return null;
  }
}

/** Reads the override rows. Never throws; any failure yields an empty map (environment values apply). Cached 30s. */
export async function loadFlagOverrides(client?: any, now: number = Date.now()): Promise<Map<string, boolean>> {
  if (cache && now - cache.at < FLAG_OVERRIDES_CACHE_MS && now >= cache.at) return cache.value;
  const value = new Map<string, boolean>();
  try {
    const db = client === undefined ? defaultClient() : client;
    if (db && typeof db.from === "function") {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const res: any = await Promise.race([
        db.from("admin_flag_overrides").select("flag,enabled"),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: "timeout" } }), FLAG_OVERRIDES_READ_TIMEOUT_MS); }),
      ]);
      if (timer !== undefined) clearTimeout(timer);
      const rows = res && !res.error && Array.isArray(res.data) ? res.data : [];
      for (const r of rows) {
        const flag = String(r?.flag ?? "");
        const on = validateOverride(flag, r?.enabled);
        if (on !== undefined) value.set(flag, on);
      }
    }
  } catch {
    value.clear();
  }
  cache = { at: now, value };
  return value;
}

/**
 * Environment is a one-way ceiling: env true wins outright, so no row can cancel an environment kill switch. With env
 * false an allowlisted flag follows its row (pause or unpause), and no row means the environment value (off).
 */
export function resolveFlag(flag: string, envOn: boolean, overrides: Map<string, boolean>): boolean {
  if (envOn) return true;
  if (!isRuntimeFlag(flag)) return false;
  return overrides.get(flag) === true;
}

function envFlagValue(flag: string): boolean {
  try {
    return isFlagEnabled(flag);
  } catch {
    return false;
  }
}

/**
 * The one call a switch site needs: the flag's effective value (environment, then an admin override if there is one).
 * Never throws; a failure means the environment value, which is the pre-existing behavior.
 */
export async function runtimeFlagOn(
  flag: string,
  opts: { client?: any; envOn?: boolean; now?: number } = {},
): Promise<boolean> {
  const envOn = opts.envOn === undefined ? envFlagValue(flag) : opts.envOn;
  if (!isRuntimeFlag(flag)) return envOn;
  try {
    const overrides = await loadFlagOverrides(opts.client, opts.now);
    return resolveFlag(flag, envOn, overrides);
  } catch {
    return envOn;
  }
}
