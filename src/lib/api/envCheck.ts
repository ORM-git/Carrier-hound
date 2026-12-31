

import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "api/envCheck" } });
/**
 * Shared utility for verifying required server environment variables.
 * Consistent error responses and logging naming the missing variable (never values).
 *
 * Empty is not absent (31 Dec 2026). An env write can leave a secret present with an empty value, and "missing" then
 * sends the reader to look for a key that is there. This file is the one place that tells the two apart.
 */

export type MissingEnvError = { error: string; missingVariable: string; emptyVariable?: undefined };
export type EmptyEnvError = { error: string; code: "ENV_EMPTY"; emptyVariable: string; missingVariable?: undefined };
export type EnvState = "ok" | "empty" | "absent";

/** The other names the code accepts for the same value. */
const ALSO_READ_AS: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "SUPABASE_URL",
  SUPABASE_SERVICE_ROLE_KEY: "SUPABASE_SERVICE_KEY",
  NEXT_PUBLIC_RAZORPAY_KEY_ID: "RAZORPAY_KEY_ID",
};

/** What the admin check lists. The mail keys are the ones the site sends mail with (src/lib/early-access/gmail.ts). */
export const REQUIRED_SECRETS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
  "NEXT_PUBLIC_RAZORPAY_KEY_ID",
  "RAZORPAY_KEY_SECRET",
  "RAZORPAY_WEBHOOK_SECRET",
  "UNSUBSCRIBE_SECRET",
  "COMPANY_GROUP_ID_SECRET",
  "CRON_SECRET",
  "APPS_SCRIPT_MAIL_URL",
  "APPS_SCRIPT_MAIL_SECRET",
  "EARLY_ACCESS_NOTIFY_EMAIL",
] as const;

/** Whether one name holds a value, in the places getRuntimeEnv() reads. The value never leaves this function. */
export function envState(name: string, envOverrides?: Record<string, any>): EnvState {
  const g = globalThis as any;
  const sources: (() => unknown)[] = [
    () => envOverrides?.[name],
    () => (typeof process !== "undefined" ? process.env?.[name] : undefined),
    () => g[Symbol.for("__cloudflare-request-context__")]?.env?.[name],
    () => g[Symbol.for("__cloudflare-env__")]?.[name],
    () => g[name],
  ];
  let state: EnvState = "absent";
  for (const read of sources) {
    try {
      const value = read();
      if (typeof value !== "string") continue;
      if (value.trim()) return "ok";
      state = "empty";
    } catch {}
  }
  return state;
}

/** The names that hold no value, split by why. Names only: no value, prefix, length or hash. */
export function listSecretStates(envOverrides?: Record<string, any>) {
  const out: Record<EnvState, string[]> = { empty: [], absent: [], ok: [] };
  for (const name of REQUIRED_SECRETS) {
    let state = envState(name, envOverrides);
    // Absent under the first name is fine when the second one holds the value. Empty is always listed.
    if (state === "absent" && ALSO_READ_AS[name]) state = envState(ALSO_READ_AS[name], envOverrides);
    out[state].push(name);
  }
  return out;
}

/**
 * For a caller that found no value: the error for the first of these names that is set but blank, or null when none is
 * and the caller keeps its own words for an absent one. Spread it over the caller's own body.
 */
export function emptyEnv(names: string[], context: string, envOverrides?: Record<string, any>): EmptyEnvError | null {
  for (const name of names) {
    const both = [name, ALSO_READ_AS[name]].filter(Boolean);
    const states = both.map((n) => envState(n, envOverrides));
    if (states.includes("ok")) continue;
    const blank = both[states.indexOf("empty")];
    if (blank) return describeEmpty(blank, context);
  }
  return null;
}

function describeEmpty(name: string, context: string): EmptyEnvError {
  const error = `Environment variable is present but empty: ${name}`;
  log.error(`[${context}] ${error}`);
  return { error, code: "ENV_EMPTY", emptyVariable: name };
}

/**
 * Validates that all required variables are present and non-empty.
 * Returns null if all are present, or a structured error naming the first one that is absent or empty.
 */
export function checkRequiredEnv(
  requiredMap: Record<string, string | undefined>,
  context: string,
  envOverrides?: Record<string, any>
): MissingEnvError | EmptyEnvError | null {
  for (const [name, val] of Object.entries(requiredMap)) {
    if (!val || !val.trim()) {
      const empty = emptyEnv([name], context, envOverrides) ?? (val === undefined ? null : describeEmpty(name, context));
      if (empty) return empty;
      log.error(`[${context}] Missing required environment variable: ${name}`);
      return {
        error: `Missing required environment variable: ${name}`,
        missingVariable: name,
      };
    }
  }
  return null;
}
