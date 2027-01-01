import { NextResponse } from "next/server";
import { emptyEnv } from "@/lib/api/envCheck";
import { createClient } from "@supabase/supabase-js";
import { getPlanQuota } from "@/lib/billing/quota";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";

import { createLogger } from "@/lib/observability/logger";
import { readRuntimeEnv } from "@/lib/env/runtimeEnv";

const baseLog = createLogger({ context: { route: "/api/me/quota" } });

export const runtime = "edge";

function getSupabaseAdmin() {
  const supabaseUrl =
    readRuntimeEnv("NEXT_PUBLIC_SUPABASE_URL") ||
    readRuntimeEnv("SUPABASE_URL") ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    readRuntimeEnv("SUPABASE_SERVICE_ROLE_KEY") || readRuntimeEnv("SUPABASE_SERVICE_KEY");

  if (!supabaseUrl || !serviceKey) {
    throw new Error(emptyEnv(["SUPABASE_SERVICE_ROLE_KEY"], "API /me/quota")?.error ?? "Missing Supabase service role configuration");
  }

  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

export async function GET(req: Request) {
  const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
  try {
    const authHeader =
      req.headers.get("authorization") || req.headers.get("Authorization");

    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { error: "Missing or invalid authorization token" },
        { status: 401 }
      );
    }

    const token = authHeader.replace("Bearer ", "").trim();
    if (!token) {
      return NextResponse.json(
        { error: "Missing or invalid authorization token" },
        { status: 401 }
      );
    }

    const supabaseAdmin = getSupabaseAdmin();
    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return NextResponse.json(
        { error: "Invalid user session token" },
        { status: 401 }
      );
    }


    const quota = await getPlanQuota(user.id);

    return NextResponse.json(quota, {
      status: 200,
      headers: {
        "Cache-Control": "private, no-cache, no-store, must-revalidate",
      },
    });
  } catch (err: any) {
    log.error("request error", { error: err?.message || String(err) });
    reportRequestErrorToSentry(req, err);
    return NextResponse.json(
      { error: "Failed to retrieve quota status" },
      { status: 500 }
    );
  }
}
