import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { healthBody, probeWithTimeout } from "@/lib/health/probe";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

export const runtime = "edge";

const NO_CACHE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

/**
 * One cheap read against the jobs table. `limit(1)` on the primary key is the cheapest question that can only be
 * answered by the database being there; a count would scan and a bigger select would be its own outage.
 */
/**
 * A timed-out read is still a live request. Sharing one probe per isolate bounds what an outage can strand to one read
 * per isolate instead of one per poll, which is what turns "fine at monitor cadence" into "not fine under hard polling".
 */
let inFlight: Promise<boolean> | null = null;

async function dbAnswers(): Promise<boolean> {
  if (!inFlight) {
    inFlight = probeOnce().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

async function probeOnce(): Promise<boolean> {
  const url = readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") || readRuntimeEnv("SUPABASE_URL");
  const key =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") ||
    readRuntimeEnv("SUPABASE_ANON_KEY") ||
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");
  if (!url || !key) return false;
  const client = createClient(url, key, { auth: { persistSession: false } });
  return probeWithTimeout(() => client.from("jobs").select("id").limit(1));
}

/**
 * 200 in both states, deliberately: an uptime monitor stays simple and flips on `status`, and a 503 here would make the
 * endpoint itself the outage. The body carries the dependency state so a reader can tell "the app is up, the database is
 * not" from "the app is up".
 */
export async function GET() {
  const body = healthBody(await dbAnswers());
  return new NextResponse(JSON.stringify(body), { status: 200, headers: NO_CACHE_HEADERS });
}

/** HEAD stays a plain liveness answer: it carries no body, so it must not pay for a database read. */
export async function HEAD() {
  return new NextResponse(null, { status: 200, headers: NO_CACHE_HEADERS });
}
