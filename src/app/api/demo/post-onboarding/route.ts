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
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { createLogger } from "@/lib/observability/logger";
import { DEMO_DUMMY_FINISHED_KEY, DEMO_TOUR_STARTED_KEY } from "@/lib/demo/demoWindow";
import { demoScoreModeFor } from "@/lib/demo/demoScoreMode";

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
    // Owner, 16 Dec 2026: one account runs the tour twice - a dummy one before payment and the real one after the
    // resume - so the stamp has to say which tour finished. The server decides which, from the account's own resume,
    // exactly as the mint does: a client that posted a body claiming "real" could otherwise mark itself done with the
    // real tour it never had. Two keys, each written once and never cleared.
    const scoreMode = await demoScoreModeFor(admin, user.id);
    const finishedKey = scoreMode === "dummy" ? DEMO_DUMMY_FINISHED_KEY : "post_onboarding_demo_at";
    if (typeof metadata[finishedKey] === "string" && metadata[finishedKey]) {
      return json({ recorded: true, alreadyDone: true, tour: scoreMode }, 200);
    }
    const now = new Date().toISOString();
    const { error } = await admin.auth.admin.updateUserById(user.id, {
      // Merged, never replaced: this is the account's whole metadata object, not a column.
      // The tour's start is cleared in this same write: one clearer, and it clears as it records the finish, so no
      // window can outlive the stamp that says the reader is done.
      user_metadata: { ...metadata, [finishedKey]: now, [DEMO_TOUR_STARTED_KEY]: null },
    });
    if (error) {
      log.warn("post-onboarding demo: write failed", { error: error.message });
      return json({ recorded: false, reason: "write_failed" }, 200);
    }
    return json({ recorded: true, alreadyDone: false, tour: scoreMode }, 200);
  } catch (err: any) {
    log.warn("post-onboarding demo: threw", { error: err?.message });
    return json({ recorded: false, reason: "error" }, 200);
  }
}
