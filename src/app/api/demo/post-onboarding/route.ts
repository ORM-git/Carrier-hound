/**
 * POST /api/demo/post-onboarding - record that this account has finished the post-onboarding demo.
 *
 * Why the server writes it (main's decision, 15 Dec): the feed's one-open-card state must not be something the browser
 * can ask for. A query parameter would let anyone type the unmask into the URL. This route is the only writer, it
 * needs a session, and it sets the timestamp ONCE - a second call is a no-op that reports `alreadyDone`.
 *
 * The marker is durable and never cleared: once a reader has had their one open card, the state is theirs to keep.
 */

import { NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { createLogger } from "@/lib/observability/logger";

export const runtime = "edge";

const log = createLogger({ context: { route: "/api/demo/post-onboarding" } });
const NO_STORE = { "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

async function userIdFrom(request: Request, admin: any): Promise<string | null> {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  try {
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user?.id) return null;
    return data.user.id as string;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const admin = getSupabaseAdminClient();
  if (!admin) return json({ error: "unavailable" }, 503);

  const userId = await userIdFrom(request, admin);
  if (!userId) return json({ error: "unauthorized" }, 401);

  try {
    const { data: existing, error: readError } = await admin
      .from("user_preferences")
      .select("post_onboarding_demo_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (readError && readError.code !== "PGRST116") {
      log.warn("post-onboarding demo: read failed", { error: readError.message });
      return json({ recorded: false, reason: "read_failed" }, 200);
    }
    if (existing?.post_onboarding_demo_at) return json({ recorded: true, alreadyDone: true }, 200);

    const now = new Date().toISOString();
    const write = existing
      ? await admin.from("user_preferences").update({ post_onboarding_demo_at: now }).eq("user_id", userId).is("post_onboarding_demo_at", null)
      : await admin.from("user_preferences").insert({ user_id: userId, post_onboarding_demo_at: now });
    if (write?.error) {
      log.warn("post-onboarding demo: write failed", { error: write.error.message });
      return json({ recorded: false, reason: "write_failed" }, 200);
    }
    return json({ recorded: true, alreadyDone: false }, 200);
  } catch (err: any) {
    log.warn("post-onboarding demo: threw", { error: err?.message });
    return json({ recorded: false, reason: "error" }, 200);
  }
}
