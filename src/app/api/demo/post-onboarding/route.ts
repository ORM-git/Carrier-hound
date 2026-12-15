/**
 * POST /api/demo/post-onboarding - record that this account has finished the post-onboarding demo.
 *
 * Why the server writes it (main's decision, 15 Dec): the feed's one-open-card state must not be something the browser
 * can ask for. A query parameter would let anyone type the unmask into the URL. This route is the only writer, it
 * needs a session, and it sets the timestamp ONCE - a second call is a no-op that reports `alreadyDone`.
 *
 * The marker is durable and never cleared: once a reader has had their one open card, the state is theirs to keep.
 * It lives in this account's auth user_metadata, not in a new column: the owner's rule is that schema changes are his,
 * one at a time, with a pre-check - so a single timestamp goes where the schema already has a home for it, and the feed
 * reads it off the auth call it already makes.
 */

import { NextResponse } from "next/server";
import { DEMO_STARTED_KEY } from "@/lib/demo/demoWindow";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { createLogger } from "@/lib/observability/logger";

export const runtime = "edge";

const log = createLogger({ context: { route: "/api/demo/post-onboarding" } });
const NO_STORE = { "cache-control": "no-store" };

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE });
}

async function userFrom(request: Request, admin: any): Promise<any | null> {
  const header = request.headers.get("authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!token) return null;
  try {
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user?.id) return null;
    return data.user;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const admin = getSupabaseAdminClient();
  if (!admin) return json({ error: "unavailable" }, 503);

  const user = await userFrom(request, admin);
  if (!user?.id) return json({ error: "unauthorized" }, 401);

  try {
    const metadata = (user.user_metadata as Record<string, any>) || {};
    // Written once and never cleared: a second call reports the existing timestamp instead of moving it.
    if (typeof metadata.post_onboarding_demo_at === "string" && metadata.post_onboarding_demo_at) {
      return json({ recorded: true, alreadyDone: true }, 200);
    }
    const now = new Date().toISOString();
    // The tour is over: the finished record replaces the "in progress" stamp in the same write, so the feed cannot see
    // both. Clearing it is what drops the window back to one open card.
    const nextMetadata: Record<string, any> = { ...metadata, post_onboarding_demo_at: now };
    delete nextMetadata[DEMO_STARTED_KEY];
    const { error } = await admin.auth.admin.updateUserById(user.id, {
      // Merged, never replaced: this is the account's whole metadata object, not a column.
      user_metadata: nextMetadata,
    });
    if (error) {
      log.warn("post-onboarding demo: write failed", { error: error.message });
      return json({ recorded: false, reason: "write_failed" }, 200);
    }
    return json({ recorded: true, alreadyDone: false }, 200);
  } catch (err: any) {
    log.warn("post-onboarding demo: threw", { error: err?.message });
    return json({ recorded: false, reason: "error" }, 200);
  }
}
